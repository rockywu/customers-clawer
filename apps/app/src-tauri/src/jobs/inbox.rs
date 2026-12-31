mod process;
pub(crate) mod conversations;

use super::{open, runner, scalar, Workers, LOCK, STORAGE};
use crate::{
    platform_accounts,
    session::{Account, Connected},
};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, HashMap},
    sync::{Arc, Condvar, Mutex, MutexGuard},
    thread,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager, State};

const ACCOUNT: &str = "仅支持已核验、未移除且已同步的抖音账号。";

pub(crate) fn migrate(db: &Connection) -> Result<(), String> {
    let tx = rusqlite::Transaction::new_unchecked(db, rusqlite::TransactionBehavior::Immediate).map_err(|_| STORAGE)?;
    tx.execute_batch(include_str!("../../../runner/inbox-schema.sql")).map_err(|_| STORAGE)?;
    super::add_columns(&tx, "inbox_conversations", &[
        ("wait_server_id", "TEXT"), ("wait_expires_at", "INTEGER"), ("resumed_at", "INTEGER NOT NULL DEFAULT 0"),
    ]).map_err(|_| STORAGE)?;
    super::add_columns(&tx, "inbox_drafts", &[
        ("request_digest", "TEXT"), ("settings_version", "INTEGER"), ("keyword_version", "TEXT"),
        ("retry_at", "INTEGER NOT NULL DEFAULT 0"), ("expires_at", "INTEGER"),
    ]).map_err(|_| STORAGE)?;
    tx.commit().map_err(|_| STORAGE.into())
}
pub(crate) const HANDOFF_TIMEOUT: &str =
    "监听未在限时内退出并释放 Chrome 资料目录，未启动新的浏览器。请稍后重试。";
pub(crate) const STOP_WAIT: Duration = Duration::from_secs(18);

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Settings {
    mode: String,
    audience: String,
    requirements: String,
    human_words: Vec<String>,
    quiet_start: String,
    quiet_end: String,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            mode: "off".into(),
            audience: "leads".into(),
            requirements: String::new(),
            human_words: ["电话", "微信", "投诉", "退款", "人工"]
                .map(str::to_owned)
                .to_vec(),
            quiet_start: "22:00".into(),
            quiet_end: "08:00".into(),
        }
    }
}

impl Settings {
    fn validated(mut self) -> Result<Self, String> {
        self.requirements = self.requirements.trim().to_owned();
        for word in &mut self.human_words {
            *word = word.trim().to_owned();
        }
        if !matches!(self.mode.as_str(), "off" | "draft")
            || !matches!(self.audience.as_str(), "leads" | "all")
        {
            return Err("请选择关闭或只写草稿，并选择有效的回复对象。".into());
        }
        if self.requirements.chars().count() > 1000
            || (self.mode == "draft" && self.requirements.is_empty())
        {
            return Err("开启草稿模式需要填写 1～1000 字的回复要求。".into());
        }
        if self.human_words.len() > 50
            || self
                .human_words
                .iter()
                .any(|word| !(1..=40).contains(&word.chars().count()))
        {
            return Err("转人工词最多 50 个，每个须为 1～40 字。".into());
        }
        for value in [&self.quiet_start, &self.quiet_end] {
            if value.len() != 5
                || value.as_bytes()[2] != b':'
                || !value
                    .bytes()
                    .enumerate()
                    .all(|(index, byte)| index == 2 || byte.is_ascii_digit())
                || chrono::NaiveTime::parse_from_str(value, "%H:%M").is_err()
            {
                return Err("不回复时段须使用 24 小时制 HH:MM。".into());
            }
        }
        Ok(self)
    }
}

fn hex(value: &str, length: usize) -> bool {
    value.len() == length
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

fn settings_account(db: &Connection, local: &str) -> Result<String, String> {
    if !hex(local, 32) {
        return Err(ACCOUNT.into());
    }
    let verified = scalar::<bool>(
        db,
        "SELECT EXISTS(SELECT 1 FROM platform_accounts
        WHERE id=? AND platform='douyin' AND removed=0 AND owner IS NOT NULL AND verified_at>0)",
        [local],
    )
    .map_err(|_| STORAGE)?;
    if !verified {
        return Err(ACCOUNT.into());
    }
    platform_accounts::read(db, local)?
        .map(|policy| policy.id)
        .filter(|id| hex(id, 32))
        .ok_or(ACCOUNT.into())
}

fn read_settings(db: &Connection, account: &str) -> Result<Settings, String> {
    let raw = scalar::<String>(
        db,
        "SELECT settings FROM inbox_settings WHERE account=?",
        [account],
    )
    .optional()
    .map_err(|_| STORAGE)?;
    raw.map(|text| serde_json::from_str(&text).map_err(|_| STORAGE.into()))
        .transpose()
        .map(Option::unwrap_or_default)
}

fn save_settings(
    db: &Connection,
    account: &str,
    settings: &Settings,
    now: i64,
) -> Result<bool, String> {
    let tx = db.unchecked_transaction().map_err(|_| STORAGE)?;
    let prior = tx
        .query_row(
            "SELECT settings,activated_at FROM inbox_settings WHERE account=?",
            [account],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?)),
        )
        .optional()
        .map_err(|_| STORAGE)?;
    let old = prior
        .as_ref()
        .map(|(raw, _)| serde_json::from_str::<Settings>(raw))
        .transpose()
        .map_err(|_| STORAGE)?;
    if old.as_ref() == Some(settings) {
        return Ok(false);
    }
    let started = settings.mode == "draft" && old.as_ref().is_none_or(|value| value.mode == "off");
    let activation = if prior.is_some_and(|(_, at)| at > 0) {
        "reopen"
    } else {
        "first"
    };
    let raw = serde_json::to_string(settings).map_err(|_| STORAGE)?;
    tx.execute("INSERT INTO inbox_settings(account,settings,activation,activated_at,status)
        VALUES(?1,?2,?3,?4,?5) ON CONFLICT(account) DO UPDATE SET
          settings=excluded.settings, version=version+1,
          activation=CASE WHEN ?6 THEN excluded.activation ELSE activation END,
          activated_at=CASE WHEN ?6 THEN excluded.activated_at ELSE activated_at END,
          last_active=CASE WHEN ?6 THEN 0 ELSE last_active END,
          status=CASE WHEN excluded.status='off' THEN 'off' WHEN verification_required=1 THEN 'verification_required'
            WHEN paused_revision IS NOT NULL THEN 'account_paused' ELSE excluded.status END",
        params![account, raw, activation, if started { now } else { 0 },
            if settings.mode == "off" { "off" } else { "waiting" }, started]).map_err(|_| STORAGE)?;
    tx.execute("UPDATE inbox_drafts SET state='obsolete',body=NULL,reason='settings_changed'
        WHERE account=? AND state<>'obsolete'", [account]).map_err(|_| STORAGE)?;
    tx.execute("UPDATE inbox_conversations SET version=version+1,
        wait_started_at=CASE WHEN ?2 THEN NULL ELSE wait_started_at END,
        wait_until=CASE WHEN ?2 THEN NULL ELSE wait_until END,
        wait_server_id=CASE WHEN ?2 THEN NULL ELSE wait_server_id END,
        wait_expires_at=CASE WHEN ?2 THEN NULL ELSE wait_expires_at END WHERE account=?1",
        params![account, started || settings.mode == "off"]).map_err(|_| STORAGE)?;
    tx.commit().map_err(|_| STORAGE)?;
    Ok(true)
}

#[tauri::command]
pub(crate) async fn inbox_settings_read(
    account: State<'_, Account>,
    session_id: String,
    id: String,
) -> Result<Settings, String> {
    account.access(&session_id, |current| {
        let db = open(&current.store)?;
        read_settings(&db, &settings_account(&db, &id)?)
    })
}

#[tauri::command]
pub(crate) async fn inbox_settings_save(
    app: AppHandle,
    session_id: String,
    id: String,
    settings: Settings,
) -> Result<Settings, String> {
    let settings = settings.validated()?;
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<Account>()
            .workspace(Some(&session_id), |current| {
                let db = open(&current.store)?;
                let server = settings_account(&db, &id)?;
                if save_settings(
                    &db,
                    &server,
                    &settings,
                    chrono::Utc::now().timestamp_millis(),
                )? {
                    app.state::<Workers>().1.invalidate(&id)?;
                }
                Ok(settings)
            })
    })
    .await
    .map_err(|_| LOCK)?
}

pub(crate) fn snapshot(
    db: &Connection,
    local: &str,
    supported: bool,
    now: i64,
) -> Result<Value, String> {
    let empty = || json!({"status":"off","history":null,"unmatched":0,"manual":0,"gaps":0,"pendingDrafts":0});
    if !supported || !hex(local, 32) {
        return Ok(empty());
    }
    let Some(policy) = platform_accounts::read(db, local)? else {
        return Ok(empty());
    };
    let Some((status, history, unmatched)) = db
        .query_row(
            "SELECT status,history,unmatched FROM inbox_settings WHERE account=?",
            [&policy.id],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, Option<String>>(1)?,
                    row.get::<_, i64>(2)?,
                ))
            },
        )
        .optional()
        .map_err(|_| STORAGE)?
    else {
        return Ok(empty());
    };
    let (manual, gaps): (i64, i64) = db
        .query_row(
            "SELECT count(*) FILTER (WHERE manual=1 OR manual_reason IS NOT NULL OR other_until>?2),
        count(*) FILTER (WHERE gap=1) FROM inbox_conversations WHERE account=?1",
            params![policy.id, now],
            |row| row.try_into(),
        )
        .map_err(|_| STORAGE)?;
    let pending = conversations::pending_count(db, &policy.id, now)?;
    let status = Status::parse(&status).unwrap_or(Status::Interrupted).code();
    let history = history.filter(|value| {
        matches!(
            value.as_str(),
            "complete" | "partial" | "unavailable" | "failed"
        )
    });
    Ok(json!({"status":status,"history":history,"unmatched":unmatched,"manual":manual,"gaps":gaps,"pendingDrafts":pending}))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Status {
    Off,
    Waiting,
    Starting,
    Verified,
    Listening,
    Stopped,
    LeaseExpired,
    SettingsChanged,
    VerificationRequired,
    IdentityChanged,
    VerifyFailed,
    Interrupted,
    AccountPaused,
    InboxInUse,
    AuthorizationLost,
    NetworkInterrupted,
    CleanupFailed,
}

impl Status {
    fn code(self) -> &'static str {
        match self {
            Self::Off => "off",
            Self::Waiting => "waiting",
            Self::Starting => "starting",
            Self::Verified => "verified",
            Self::Listening => "listening",
            Self::Stopped => "stopped",
            Self::LeaseExpired => "lease_expired",
            Self::SettingsChanged => "settings_changed",
            Self::VerificationRequired => "verification_required",
            Self::IdentityChanged => "identity_changed",
            Self::VerifyFailed => "verify_failed",
            Self::Interrupted => "interrupted",
            Self::AccountPaused => "account_paused",
            Self::InboxInUse => "inbox_in_use",
            Self::AuthorizationLost => "authorization_lost",
            Self::NetworkInterrupted => "network_interrupted",
            Self::CleanupFailed => "cleanup_failed",
        }
    }

    fn parse(text: &str) -> Option<Self> {
        use Status::*;
        [
            Off,
            Waiting,
            Starting,
            Verified,
            Listening,
            Stopped,
            LeaseExpired,
            SettingsChanged,
            VerificationRequired,
            IdentityChanged,
            VerifyFailed,
            Interrupted,
            AccountPaused,
            InboxInUse,
            AuthorizationLost,
            NetworkInterrupted,
            CleanupFailed,
        ]
        .into_iter()
        .find(|status| status.code() == text)
    }

    fn requires_verification(self) -> bool {
        matches!(self, Self::VerificationRequired | Self::IdentityChanged)
    }

    fn control(self) -> &'static str {
        match self {
            Self::AccountPaused
            | Self::InboxInUse
            | Self::AuthorizationLost
            | Self::NetworkInterrupted => self.code(),
            _ => "stop",
        }
    }
}

#[derive(Default)]
struct Slot(Mutex<Option<Status>>);

impl Slot {
    fn request(&self, reason: Status) {
        if let Ok(mut state) = self.0.lock() {
            if state.is_none() || (*state == Some(Status::Stopped) && reason != Status::Stopped) {
                *state = Some(reason);
            }
        }
    }

    fn requested(&self) -> Option<Status> {
        self.0
            .lock()
            .map_or(Some(Status::Interrupted), |state| *state)
    }
}

struct Retry {
    version: i64,
    unrecorded_pause: Option<u64>,
    failures: u32,
    outcome: Status,
    after: Option<Instant>,
}

#[derive(Default)]
struct Book {
    running: BTreeMap<String, Arc<Slot>>,
    retry: HashMap<String, Retry>,
}

#[derive(Default)]
struct Registry {
    book: Mutex<Book>,
    changed: Condvar,
}

#[derive(Clone, Default)]
pub(crate) struct Listeners(Arc<Registry>);

impl Listeners {
    fn book(&self) -> Result<MutexGuard<'_, Book>, String> {
        self.0.book.lock().map_err(|_| LOCK.into())
    }

    pub(crate) fn idle(&self) -> bool {
        self.book().is_ok_and(|book| book.running.is_empty())
    }

    fn register(&self, local: &str) -> Option<Arc<Slot>> {
        let mut book = self.book().ok()?;
        if book.running.contains_key(local) {
            return None;
        }
        let slot = Arc::new(Slot::default());
        book.running.insert(local.to_owned(), slot.clone());
        Some(slot)
    }

    fn complete(&self, local: &str) {
        if let Ok(mut book) = self.book() {
            book.running.remove(local);
            self.0.changed.notify_all();
        }
    }

    fn drain(
        &self,
        mut book: MutexGuard<'_, Book>,
        selected: Vec<String>,
        timeout: Duration,
    ) -> Result<(), String> {
        let start = Instant::now();
        for local in &selected {
            if let Some(slot) = book.running.get(local) {
                slot.request(Status::Stopped);
            }
        }
        while selected
            .iter()
            .any(|local| book.running.contains_key(local))
        {
            let left = timeout.saturating_sub(start.elapsed());
            if left.is_zero() {
                return Err(HANDOFF_TIMEOUT.into());
            }
            book = self.0.changed.wait_timeout(book, left).map_err(|_| LOCK)?.0;
        }
        Ok(())
    }

    pub(crate) fn handoff(
        &self,
        local: &str,
        foreground: usize,
        windows: usize,
        timeout: Duration,
    ) -> Result<(), String> {
        let book = self.book()?;
        let mut selected = Vec::new();
        if book.running.contains_key(local) {
            selected.push(local.to_owned());
        }
        let needed = (foreground + book.running.len() + 1).saturating_sub(windows + selected.len());
        let mut candidates: Vec<_> = book
            .running
            .iter()
            .filter(|(id, _)| id.as_str() != local)
            .collect();
        candidates.sort_by_key(|(_, slot)| slot.requested().is_none());
        selected.extend(
            candidates
                .into_iter()
                .take(needed)
                .map(|(id, _)| id.clone()),
        );
        self.drain(book, selected, timeout)
    }

    pub(crate) fn stop_one(&self, local: &str) -> Result<(), String> {
        self.drain(self.book()?, vec![local.to_owned()], STOP_WAIT)
    }

    pub(crate) fn stop_all(&self, timeout: Duration) -> Result<(), String> {
        let book = self.book()?;
        let selected = book.running.keys().cloned().collect();
        self.drain(book, selected, timeout)
    }

    pub(crate) fn invalidate(&self, local: &str) -> Result<(), String> {
        let mut book = self.book()?;
        if book.retry.get(local).is_some_and(|retry| {
            !retry.outcome.requires_verification() && retry.outcome != Status::AccountPaused
        }) {
            book.retry.remove(local);
        }
        if let Some(slot) = book.running.get(local) {
            slot.request(Status::SettingsChanged);
        }
        Ok(())
    }

    pub(crate) fn reset(&self, db: &Connection) -> Result<(), String> {
        self.book()?.retry.clear();
        db.execute("UPDATE inbox_settings SET status='interrupted' WHERE status IN ('starting','listening')", [])
            .map_err(|_| STORAGE)?;
        Ok(())
    }

    fn remember(&self, db: &Connection, target: &Target, outcome: Status, had_listened: bool) {
        let mut unrecorded_pause = None;
        if outcome.requires_verification() {
            if flag_verification(db, &target.server, true).is_err() {
                eprintln!("inbox: interrupted");
            }
        } else if outcome == Status::AccountPaused {
            let revision = platform_accounts::read(db, &target.local)
                .ok()
                .flatten()
                .filter(|policy| policy.id == target.server)
                .map_or(target.policy_revision, |policy| policy.revision);
            if !matches!(db.execute("UPDATE inbox_settings SET paused_revision=max(coalesce(paused_revision,0),?) WHERE account=?",
                params![revision,target.server]), Ok(1)) {
                unrecorded_pause = Some(revision);
                eprintln!("inbox: interrupted");
            }
        }
        if set_status(db, target, outcome).is_err() {
            eprintln!("inbox: interrupted");
        }
        if let Ok(mut book) = self.book() {
            let previous = book.retry.get(&target.local).filter(|retry| {
                !had_listened && retry.version == target.version && retry.outcome == outcome
            });
            let failures = previous.map_or(0, |retry| retry.failures.saturating_add(1));
            book.retry.insert(
                target.local.clone(),
                Retry {
                    version: target.version,
                    unrecorded_pause,
                    failures,
                    outcome,
                    after: retry_delay(outcome, failures).map(|delay| Instant::now() + delay),
                },
            );
        }
    }
}

pub(crate) fn confirm_enabled(db: &Connection, server: &str) -> Result<(), String> {
    if scalar::<bool>(db, "SELECT EXISTS(SELECT 1 FROM inbox_settings WHERE account=? AND paused_revision IS NOT NULL)", [server]).map_err(|_| STORAGE)? {
        db.execute("UPDATE inbox_settings SET paused_revision=NULL WHERE account=?", [server]).map_err(|_| STORAGE)?;
    }
    Ok(())
}

fn retry_delay(outcome: Status, failures: u32) -> Option<Duration> {
    Some(Duration::from_secs(match outcome {
        Status::InboxInUse => 90,
        Status::AuthorizationLost => 60,
        Status::AccountPaused | Status::VerificationRequired | Status::IdentityChanged => {
            return None
        }
        Status::LeaseExpired
        | Status::Interrupted
        | Status::NetworkInterrupted
        | Status::VerifyFailed
        | Status::CleanupFailed => (5_u64 << failures.min(5)).min(120),
        _ => 0,
    }))
}

fn eligible(verification: bool, paused: bool, revision: u64, paused_revision: Option<u64>) -> bool {
    !verification && !paused && paused_revision.is_none_or(|previous| revision > previous)
}

fn enforce_policy(
    db: &Connection,
    target: &Target,
    running: Option<&Slot>,
    blocked: bool,
    paused: bool,
    paused_revision: Option<u64>,
) -> Result<bool, String> {
    if eligible(blocked, paused, target.policy_revision, paused_revision) {
        return Ok(true);
    }
    let status = if blocked {
        Status::VerificationRequired
    } else {
        Status::AccountPaused
    };
    if let Some(slot) = running {
        slot.request(status);
    }
    set_status(db, target, status)?;
    Ok(false)
}

fn can_start(local: &str, foreground: &[String], listeners: usize, windows: usize) -> bool {
    foreground.len() + listeners < windows && !foreground.iter().any(|id| id == local)
}

fn flag_verification(db: &Connection, server: &str, blocked: bool) -> Result<(), String> {
    db.execute("UPDATE inbox_settings SET verification_required=?2,
        status=CASE WHEN json_extract(settings,'$.mode')='off' THEN 'off'
                    WHEN ?2 THEN 'verification_required'
                    WHEN status IN ('verification_required','identity_changed') THEN 'waiting' ELSE status END
        WHERE account=?1",
        params![server,blocked]).map_err(|_| STORAGE)?;
    Ok(())
}

pub(super) fn foreground_result(
    db: &Connection,
    listeners: &Listeners,
    local: &str,
    server: &str,
    job: i64,
    verify: bool,
    clean: bool,
) -> Result<(), String> {
    let (state, verified, challenge): (String, bool, bool) = db
        .query_row(
            "SELECT state,verified,
        stage LIKE '平台要求验证%' OR stage LIKE '登录已失效%' OR stage LIKE '页面验证状态未能确认%'
        OR stage LIKE '登录账号或会话%' OR verification_seen=1
        FROM jobs WHERE id=?",
            [job],
            |row| row.try_into(),
        )
        .map_err(|_| STORAGE)?;
    if verify && clean && state == "done" && verified {
        flag_verification(db, server, false)?;
        listeners.book()?.retry.remove(local);
    } else if state != "done" && challenge {
        flag_verification(db, server, true)?;
    }
    Ok(())
}

struct Target {
    local: String,
    server: String,
    version: i64,
    policy_revision: u64,
}

fn set_status(db: &Connection, target: &Target, status: Status) -> Result<(), String> {
    db.execute("UPDATE inbox_settings SET status=?1 WHERE account=?2 AND version=?3 AND status<>?1 AND json_extract(settings,'$.mode')='draft'",
        params![status.code(),target.server,target.version]).map_err(|_| STORAGE)?;
    Ok(())
}

pub(crate) fn reconcile(
    app: &AppHandle,
    current: &Connected,
    workers: &Workers,
    db: &Connection,
) -> Result<(), String> {
    let foreground = workers
        .0
        .lock()
        .map_err(|_| LOCK)?
        .values()
        .map(|run| run.profile.clone())
        .collect::<Vec<_>>();
    let windows = crate::workspace::read_settings(db)?.windows as usize;
    let mut records = db
        .prepare(
            "SELECT id FROM platform_accounts WHERE platform='douyin'
        AND removed=0 AND owner IS NOT NULL AND verified_at>0 ORDER BY position,id",
        )
        .map_err(|_| STORAGE)?;
    let mut rows = records
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(|_| STORAGE)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|_| STORAGE)?;
    let listeners = &workers.1;
    {
        let book = listeners.book()?;
        let excess = (foreground.len() + book.running.len()).saturating_sub(windows);
        for slot in book.running.values().rev().take(excess) {
            slot.request(Status::Stopped);
        }
        rows.sort_by_key(|id| {
            !book
                .retry
                .get(id)
                .is_some_and(|retry| retry.outcome == Status::Stopped)
        });
    }
    for local in rows {
        if !hex(&local, 32) {
            continue;
        }
        let Some(policy) = platform_accounts::read(db, &local)? else {
            continue;
        };
        let settings = db
            .query_row(
                "SELECT version,verification_required,paused_revision FROM inbox_settings
            WHERE account=? AND json_extract(settings,'$.mode')='draft'",
                [&policy.id],
                |row| {
                    Ok((
                        row.get::<_, i64>(0)?,
                        row.get::<_, bool>(1)?,
                        row.get::<_, Option<u64>>(2)?,
                    ))
                },
            )
            .optional()
            .map_err(|_| STORAGE)?;
        let Some((version, blocked, paused_revision)) = settings else {
            continue;
        };
        let target = Target {
            local,
            server: policy.id,
            version,
            policy_revision: policy.revision,
        };
        let (running, allowed, missed_block, paused_revision) = {
            let book = listeners.book()?;
            let retry = book.retry.get(&target.local);
            let missed_block = retry.is_some_and(|retry| retry.outcome.requires_verification());
            let paused_revision = paused_revision
                .into_iter()
                .chain(retry.and_then(|retry| retry.unrecorded_pause))
                .max();
            let retry_ready = retry.is_none_or(|retry| {
                retry.version != version
                    || retry.after.is_some_and(|after| Instant::now() >= after)
                    || (retry.outcome == Status::AccountPaused
                        && paused_revision.is_none_or(|revision| policy.revision > revision))
            });
            (
                book.running.get(&target.local).cloned(),
                retry_ready && can_start(&target.local, &foreground, book.running.len(), windows),
                missed_block,
                paused_revision,
            )
        };
        if missed_block && !blocked {
            flag_verification(db, &target.server, true)?;
        }
        if !enforce_policy(
            db,
            &target,
            running.as_deref(),
            blocked || missed_block,
            policy.paused,
            paused_revision,
        )? {
            continue;
        }
        if allowed && running.is_none() && !current.closing() {
            if paused_revision.is_some() {
                db.execute(
                    "UPDATE inbox_settings SET paused_revision=NULL WHERE account=?",
                    [&target.server],
                )
                .map_err(|_| STORAGE)?;
            }
            start(app, current, listeners, target)?;
        }
    }
    Ok(())
}

fn start(
    app: &AppHandle,
    current: &Connected,
    listeners: &Listeners,
    target: Target,
) -> Result<(), String> {
    let dir = runner(app)?;
    let db = open(&current.store)?;
    let Some(slot) = listeners.register(&target.local) else {
        return Ok(());
    };
    let manager = listeners.clone();
    let local = target.local.clone();
    let current = current.clone();
    let supervisor = thread::Builder::new()
        .name("inbox-supervisor".into())
        .spawn(move || {
            let mut listened = false;
            let outcome = process::supervise(&db, &current, &target, &slot, dir, &mut listened)
                .unwrap_or_else(|status| status);
            let _policy = (outcome == Status::AccountPaused).then(|| current.policy_sync.lock());
            manager.remember(&db, &target, outcome, listened);
            manager.complete(&target.local);
        });
    if supervisor.is_err() {
        listeners.complete(&local);
        return Err(LOCK.into());
    }
    Ok(())
}

#[cfg(test)]
mod tests;
