use super::{
    jobs::{self, Workers},
    platform_accounts,
    session::{self, Account, Connected},
    Channel, Draft, DraftStore, Mode, Platform,
};
use chrono::{DateTime, Datelike, Duration, Local, NaiveDate, NaiveDateTime, NaiveTime, TimeZone, Utc};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use tauri::{AppHandle, Manager, State};

const STORE: &str = "无法读写本机工作区。";

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Settings {
    autostart: bool,
    tray: bool,
    autorun: bool,
    pub windows: u8,
    notify: bool,
    sleep_guard: bool,
}
impl Default for Settings {
    fn default() -> Self {
        Self {
            autostart: false,
            tray: false,
            autorun: false,
            windows: 2,
            notify: false,
            sleep_guard: false,
        }
    }
}
fn metadata<T: for<'a> Deserialize<'a>>(db: &Connection, key: &str) -> Result<Option<T>, String> {
    let raw: Option<String> = jobs::scalar(db, "SELECT value FROM workspace_meta WHERE key=?", [key])
        .optional()
        .map_err(|_| STORE)?;
    raw.map(|s| serde_json::from_str(&s).map_err(|_| STORE.into()))
        .transpose()
}
fn store_meta<T: Serialize>(db: &Connection, key: &str, value: &T) -> Result<(), String> {
    db.execute("INSERT INTO workspace_meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        params![key,serde_json::to_string(value).map_err(|_|STORE)?]).map_err(|_| STORE)?;
    Ok(())
}
pub(super) fn read_settings(db: &Connection) -> Result<Settings, String> {
    Ok(metadata(db, "settings")?.unwrap_or_default())
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Form {
    #[serde(flatten)]
    input: ScheduleForm,
    #[serde(default = "manual")]
    channel: Channel,
    #[serde(default = "default_per_video")]
    per_video: u8,
}
fn default_per_video() -> u8 {
    1
}
fn manual() -> Channel {
    Channel::Manual
}
impl Form {
    fn require_comment_range(&self) -> Result<(), String> {
        if self.input.mode != Mode::Live && self.input.comment_days.is_none() {
            return Err("请选择评论时间范围。".into());
        }
        Ok(())
    }
    fn draft(&self) -> Result<Draft, String> {
        let mut draft = Draft {
            platform: self.input.platform,
            mode: self.input.mode,
            source: self.input.source.clone(),
            search_terms: self.input.search_terms.clone(),
            comment_days: self.input.comment_days,
            comment_regions: self.input.comment_regions.clone(),
            keywords: self.input
                .words
                .split([',', '，', '\n'])
                .map(String::from)
                .collect(),
            target: self.input.target,
            channel: self.channel,
            per_video: self.per_video,
            ai: self.input.ai.clone(),
        };
        draft.normalize()?;
        if draft.source.is_empty() {
            return Err("请先确认搜索词。".into());
        }
        Ok(draft)
    }
    fn validate_accounts(&self, db: &Connection) -> Result<(), String> {
        let unique: HashSet<_> = self.input.accounts.iter().collect();
        if unique.is_empty() || unique.len() != self.input.accounts.len() || self.input.accounts.len() > 40 {
            return Err("请选择同一平台的执行账号。".into());
        }
        for id in unique {
            if !jobs::scalar::<bool>(db, "SELECT count(*)>0 FROM platform_accounts WHERE id=? AND platform=? AND removed=0 AND owner IS NOT NULL", params![id,self.input.platform.key()]).map_err(|_|STORE)? {
                return Err("执行账号已移除、平台不同或尚未核验。".into());
            }
        }
        Ok(())
    }
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Schedule {
    id: String,
    name: String,
    enabled: bool,
    #[serde(flatten)]
    form: ScheduleForm,
    rule: Rule,
    jitter: u16,
    missed: String,
    grace: u16,
    conflict: String,
    #[serde(default = "default_wait_minutes")]
    wait_minutes: u16,
    #[serde(default)]
    saved_at: i64,
}
#[derive(Clone, Serialize, Deserialize)]
struct ScheduleForm {
    platform: Platform,
    mode: Mode,
    source: String,
    #[serde(default, rename = "searchTerms", skip_serializing_if = "Vec::is_empty")]
    search_terms: Vec<String>,
    #[serde(
        default,
        rename = "commentDays",
        skip_serializing_if = "Option::is_none"
    )]
    comment_days: Option<u8>,
    #[serde(
        default,
        rename = "commentRegions",
        skip_serializing_if = "Vec::is_empty"
    )]
    comment_regions: Vec<String>,
    words: String,
    #[serde(default)]
    ai: Option<super::ai::Settings>,
    target: u16,
    accounts: Vec<String>,
}
fn default_wait_minutes() -> u16 {
    15
}

// Catch-up applies to a newly discovered slot. A previously admitted slot may
// keep waiting for capacity, but only until the selected busy timeout.
fn can_wait(conflict: &str, minutes: u16, late: i64) -> bool {
    conflict == "wait" && matches!(minutes, 15 | 30) && late < i64::from(minutes) * 60
}

impl Schedule {
    fn form(&self) -> Form {
        Form {
            input: self.form.clone(),
            channel: Channel::Manual,
            per_video: 1,
        }
    }
}
#[derive(Serialize, Deserialize)]
struct Rule {
    #[serde(rename = "type")]
    kind: String,
    at: String,
    times: Vec<String>,
    weekdays: Vec<u8>,
    every: u16,
    from: String,
    to: String,
}
fn time(value: &str) -> Option<NaiveTime> {
    NaiveTime::parse_from_str(value, "%H:%M").ok()
}
impl Rule {
    fn valid(&self) -> bool {
        match self.kind.as_str() {
            "once" => NaiveDateTime::parse_from_str(&self.at, "%Y-%m-%dT%H:%M").is_ok(),
            "daily" | "weekly" => {
                !self.times.is_empty()
                    && self.times.len() <= 24
                    && self.times.iter().all(|v| time(v).is_some())
                    && (self.kind == "daily"
                        || (!self.weekdays.is_empty() && self.weekdays.iter().all(|n| *n < 7)))
            }
            "interval" => {
                [30, 60, 120, 180, 240].contains(&self.every)
                    && time(&self.from)
                        .zip(time(&self.to))
                        .is_some_and(|(from, to)| from <= to)
            }
            _ => false,
        }
    }
    fn times_on(&self, day: NaiveDate) -> Vec<i64> {
        let mut times = Vec::new();
        match self.kind.as_str() {
            "once" => {
                if let Ok(value) = NaiveDateTime::parse_from_str(&self.at, "%Y-%m-%dT%H:%M") {
                    if value.date() == day {
                        times.push(value.time());
                    }
                }
            }
            "weekly"
                if !self
                    .weekdays
                    .contains(&(day.weekday().num_days_from_sunday() as u8)) => {}
            "daily" | "weekly" => times.extend(self.times.iter().filter_map(|v| time(v))),
            "interval" => {
                if let Some((mut from, to)) = time(&self.from).zip(time(&self.to)) {
                    while from <= to && self.every >= 30 {
                        times.push(from);
                        let (next, overflow) =
                            from.overflowing_add_signed(Duration::minutes(self.every.into()));
                        if overflow != 0 {
                            break;
                        }
                        from = next;
                    }
                }
            }
            _ => {}
        }
        times
            .into_iter()
            .filter_map(|t| {
                Local
                    .from_local_datetime(&day.and_time(t))
                    .earliest()
                    .map(|t| t.timestamp())
            })
            .collect()
    }
}
fn read_schedules(db: &Connection) -> Result<Vec<Schedule>, String> {
    let mut stmt = db
        .prepare("SELECT content FROM schedules ORDER BY rowid")
        .map_err(|_| STORE)?;
    let rows = stmt
        .query_map([], |r| r.get::<_, String>(0))
        .map_err(|_| STORE)?;
    rows.map(|raw| {
        let mut schedule: Schedule =
            serde_json::from_str(&raw.map_err(|_| STORE)?).map_err(|_| STORE)?;
        // Never opt old schedules into paid AI calls. Require an explicit edit.
        schedule.enabled &= schedule.form.ai.is_some() && !schedule.form.source.trim().is_empty();
        Ok(schedule)
    })
    .collect()
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "snake_case", deny_unknown_fields)]
pub(super) enum Action {
    Add {
        platform: Platform,
    },
    Verify {
        id: String,
    },
    UpdateAccount {
        id: String,
        remark: String,
        cap: u16,
    },
    Remove {
        id: String,
    },
    Sort {
        ids: Vec<String>,
    },
    Start {
        form: Form,
    },
    Draft {
        form: Form,
    },
    Schedule {
        schedule: Schedule,
    },
    Toggle {
        id: String,
        enabled: bool,
    },
    DeleteSchedule {
        id: String,
    },
    RunSchedule {
        id: String,
    },
    ResolveMissed {
        id: String,
        account: String,
        at: i64,
        ignore: bool,
    },
    PickTarget {
        id: i64,
        account: String,
        token: String,
        applied: bool,
    },
    Browse {
        account: String,
        request: jobs::browse::Browse,
    },
    LocalReplies {
        rows: Vec<LocalReplyEdit>,
    },
    ConfirmDelivery {
        job: i64,
        subject: String,
    },
    ContinueAi {
        id: i64,
        event: String,
        retry: bool,
    },
    RestartTask {
        id: i64,
        confirmed: Option<String>,
    },
    DeleteTask {
        id: i64,
    },
    Settings {
        settings: Settings,
    },
}
#[tauri::command]
pub(super) async fn workspace_action(
    app: AppHandle,
    session_id: String,
    action: Action,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<Account>().workspace(Some(&session_id), |current| {
            perform(&app, current, &app.state::<Workers>(), action)
        })
    }).await.map_err(|_| STORE)?
}
fn perform(
    app: &AppHandle,
    current: &Connected,
    workers: &Workers,
    action: Action,
) -> Result<Value, String> {
    let mut db = jobs::open(&current.store)?;
    match action {
        Action::PickTarget { id, account, token, applied } => {
            jobs::browse::pick(workers, &account, id, &token, applied)?;
        }
        Action::Browse { account, request } => {
            let id = jobs::browse_account(app, current, workers, &account, request)?;
            return Ok(json!({"id":id}));
        }
        Action::LocalReplies { rows } => save_local_replies(&mut db, rows)?,
        Action::ConfirmDelivery { job, subject } => {
            confirm_delivery(&mut db, job, &subject)?;
        }
        Action::Add { platform } => {
            if platform == Platform::Xhs && !current.xhs_peer {
                return Err("当前生效脚本尚不支持小红书同行主页。".into());
            }
            let id = uuid::Uuid::new_v4().simple().to_string();
            let position: i64 = jobs::scalar(&db, "SELECT coalesce(max(position),0)+1 FROM platform_accounts", [])
                .map_err(|_| STORE)?;
            db.execute(
                "INSERT INTO platform_accounts(id,platform,position) VALUES(?,?,?)",
                params![id, platform.key(), position],
            )
            .map_err(|_| STORE)?;
            match jobs::launch_authorized(app, current, workers, &id, true, None, None) {
                Ok(_) => return Ok(json!({"id":id})),
                Err(error) => {
                    db.execute(
                        "DELETE FROM platform_accounts WHERE id=? AND owner IS NULL",
                        [id],
                    )
                    .map_err(|_| STORE)?;
                    return Err(error);
                }
            }
        }
        Action::Verify { id } => {
            jobs::launch_authorized(app, current, workers, &id, false, None, None)?;
        }
        Action::UpdateAccount { id, remark, cap } => {
            if remark.chars().count() > 80 || !(1..=10000).contains(&cap) {
                return Err("请检查账号备注和每日上限。".into());
            }
            db.execute(
                "UPDATE platform_accounts SET remark=?,cap=? WHERE id=? AND removed=0",
                params![remark.trim(), cap, id],
            )
            .map_err(|_| STORE)?;
        }
        Action::Remove { id } => {
            if jobs::is_active(workers, &id) {
                return Err("请先停止该账号的任务。".into());
            }
            workers.1.stop_one(&id)?;
            db.execute("UPDATE platform_accounts SET removed=1 WHERE id=?", [id])
                .map_err(|_| STORE)?;
        }
        Action::Sort { ids } => {
            let unique: HashSet<_> = ids.iter().collect();
            let tx = db.transaction().map_err(|_| STORE)?;
            let count: usize = jobs::scalar(&tx, "SELECT count(*) FROM platform_accounts WHERE removed=0", [])
                .map_err(|_| STORE)?;
            if ids.len() != count || count != unique.len() {
                return Err("账号列表已变化，请刷新后重试。".into());
            }
            for (i, id) in ids.iter().enumerate() {
                if tx
                    .execute(
                        "UPDATE platform_accounts SET position=? WHERE id=? AND removed=0",
                        params![i, id],
                    )
                    .map_err(|_| STORE)?
                    != 1
                {
                    return Err("账号列表已变化，请刷新后重试。".into());
                }
            }
            tx.commit().map_err(|_| STORE)?;
        }
        Action::Start { form } => {
            form.require_comment_range()?;
            form.validate_accounts(&db)?;
            return start_tasks(app, current, workers, &db, &form, None);
        }
        Action::ContinueAi { id, event, retry } => {
            decide_ai(&db, id, &event, retry)?;
        }
        Action::RestartTask { id, confirmed } => {
            return jobs::restart(app, current, workers, id, confirmed.as_deref());
        }
        Action::DeleteTask { id } => {
            let pending = jobs::delete_task(&db, workers, id)?;
            return Ok(json!({"pending":pending}));
        }
        Action::Draft { mut form } => {
            form.require_comment_range()?;
            if let Some(ai) = &mut form.input.ai {
                ai.send = false;
            }
            super::keywords::check_reply_rules(&db, &form.draft()?)?;
            store_meta(&db, "draft", &form)?;
        }
        Action::Settings { settings } => {
            if !(1..=4).contains(&settings.windows) {
                return Err("窗口上限必须为 1 到 4。".into());
            }
            let mut saved = read_settings(&db)?;
            saved.windows = settings.windows;
            if saved.autorun != settings.autorun && settings.autorun {
                store_meta(&db, "autorun_from", &Local::now().timestamp())?;
            }
            saved.autorun = settings.autorun;
            store_meta(&db, "settings", &saved)?;
        }
        Action::Schedule { mut schedule } => {
            let form = schedule.form();
            form.require_comment_range()?;
            form.draft()?;
            form.validate_accounts(&db)?;
            schedule.name = schedule.name.trim().to_owned();
            if schedule.name.is_empty()
                || schedule.name.chars().count() > 80
                || !schedule.rule.valid()
                || ![0, 5, 10, 20].contains(&schedule.jitter)
                || ![10, 15, 30, 60, 120].contains(&schedule.grace)
                || ![15, 30].contains(&schedule.wait_minutes)
                || !["skip", "catch_up"].contains(&schedule.missed.as_str())
                || !["wait", "skip"].contains(&schedule.conflict.as_str())
            {
                return Err("请检查定时规则。".into());
            }
            platform_accounts::require(current, &db, &form.input.accounts)?;
            if schedule.id == "new" {
                schedule.id = uuid::Uuid::new_v4().simple().to_string();
            } else if !jobs::scalar::<bool>(&db, "SELECT count(*)>0 FROM schedules WHERE id=?", [&schedule.id])
                .map_err(|_| STORE)?
            {
                return Err("规则已删除。".into());
            }
            schedule.saved_at = Local::now().timestamp();
            db.execute("INSERT INTO schedules(id,content) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET content=excluded.content",
                params![schedule.id,serde_json::to_string(&schedule).map_err(|_|STORE)?]).map_err(|_|STORE)?;
        }
        Action::Toggle { id, enabled } => {
            let mut schedule = read_schedules(&db)?
                .into_iter()
                .find(|s| s.id == id)
                .ok_or("规则已删除。")?;
            if enabled {
                schedule.form().draft()?;
            }
            schedule.enabled = enabled;
            schedule.saved_at = Local::now().timestamp();
            db.execute(
                "UPDATE schedules SET content=? WHERE id=?",
                params![serde_json::to_string(&schedule).map_err(|_| STORE)?, id],
            )
            .map_err(|_| STORE)?;
        }
        Action::DeleteSchedule { id } => {
            db.execute("DELETE FROM schedules WHERE id=?", [id])
                .map_err(|_| STORE)?;
        }
        Action::ResolveMissed { id, account, at, ignore } => {
            let now = Local::now().timestamp();
            let at = missed_slot(at, now)?;
            let draft = if ignore {
                None
            } else {
                let schedule = read_schedules(&db)?.into_iter()
                    .find(|s| s.id == id && s.enabled && s.saved_at <= at
                        && s.form.accounts.contains(&account))
                    .ok_or(SLOT_CHANGED)?;
                let mut form = schedule.form();
                form.input.accounts = vec![account.clone()];
                form.validate_accounts(&db)?;
                Some(form.draft()?)
            };
            // Claim only this account and slot. A crash after this point must
            // not make a possibly started job eligible for another dispatch.
            let (state, reason) = if ignore { ("ignored", "已手动忽略") } else { ("started", "正在补跑") };
            let changed = db.execute(
                "UPDATE schedule_runs SET state=?,reason=? WHERE schedule_id=? AND account_id=?
                 AND planned_at=? AND state='missed' AND job IS NULL",
                params![state,reason,id,account,at],
            ).map_err(|_| STORE)?;
            if changed != 1 {
                return Err(SLOT_CHANGED.into());
            }
            if let Some(draft) = draft {
                let job = match jobs::launch_authorized(app, current, workers, &account, false, Some(draft), Some(&id)) {
                    Ok(job) => job,
                    Err(error) => {
                        // A rejected launch has not handed a task to the runner.
                        db.execute("UPDATE schedule_runs SET state='missed',reason='补跑未启动，请检查账号和窗口上限'
                            WHERE schedule_id=? AND account_id=? AND planned_at=? AND state='started' AND job IS NULL",
                            params![id,account,at]).map_err(|_| STORE)?;
                        return Err(error);
                    }
                };
                if db.execute("UPDATE schedule_runs SET job=?,reason='手动补跑' WHERE schedule_id=? AND account_id=?
                    AND planned_at=? AND state='started' AND job IS NULL", params![job,id,account,at]) != Ok(1) {
                    return Err("补跑已启动，记录保存失败，请查看任务列表。".into());
                }
                return Ok(json!({"tasks":[job],"failures":[]}));
            }
        }
        Action::RunSchedule { id } => {
            let schedule = read_schedules(&db)?
                .into_iter()
                .find(|s| s.id == id)
                .ok_or("规则已删除。")?;
            return start_tasks(app, current, workers, &db, &schedule.form(), Some(&id));
        }
    }
    Ok(Value::Null)
}

const SLOT_CHANGED: &str = "定时规则或运行记录已变化，请刷新后重试。";

fn missed_slot(at_ms: i64, now: i64) -> Result<i64, String> {
    let at = at_ms / 1000;
    if at_ms % 1000 != 0 || at <= 0 || at > now {
        return Err(SLOT_CHANGED.into());
    }
    Ok(at)
}

pub(super) fn capacity(db: &Connection, id: &str) -> Result<u16, String> {
    let (platform, owner, cap): (String, String, u16) = db.query_row(
        "SELECT platform,owner,cap FROM platform_accounts WHERE id=? AND removed=0 AND owner IS NOT NULL",
        [id], |row| row.try_into())
        .optional()
        .map_err(|_| STORE)?
        .ok_or("账号已移除或尚未核验。")?;
    let policy = platform_accounts::read(db, id)?.ok_or("尚未同步到该平台账号的策略。")?;
    let cap = cap.min(policy.limits.lead);
    if cap == 0 {
        return Err("该账号今日不允许采集线索。".into());
    }
    let saved = platform_accounts::today_saved(db, platform_accounts::beijing_day(Utc::now()))?;
    let left = i64::from(cap) - saved.get(&(platform, owner)).copied().unwrap_or(0);
    u16::try_from(left.max(0))
        .ok()
        .filter(|n| *n > 0)
        .ok_or("已达到该账号的每日线索上限。".into())
}
fn start_tasks(
    app: &AppHandle,
    current: &Connected,
    workers: &Workers,
    db: &Connection,
    form: &Form,
    schedule: Option<&str>,
) -> Result<Value, String> {
    let draft = form.draft()?;
    if draft.ai.as_ref().is_some_and(|ai| ai.send) {
        let day = platform_accounts::beijing_day(Utc::now());
        if metadata::<u32>(db, &format!("delivery-day:{day}"))?.unwrap_or(0) >= 50 {
            return Err("本机今日触达已达 50 条，请改用生成草稿。".into());
        }
    }
    // Legacy scripts dispatch their own queue as soon as a single search ends.
    if draft.search_terms.len() > 1 && draft.ai.as_ref().is_some_and(|ai| ai.send) {
        let route = session::send(
            &current.pipe,
            json!({"op":"workflow_version","platform":draft.platform,"mode":draft.mode}),
        )?;
        if route["supportsBatchDelivery"] != true {
            return Err("当前脚本不支持多词采集完成后统一发送。".into());
        }
    }
    let mut tasks = Vec::new();
    let mut failures = Vec::new();
    let manual_at = -Local::now().timestamp();
    for id in &form.input.accounts {
        let result = jobs::launch_authorized(
            app,
            current,
            workers,
            id,
            false,
            Some(draft.clone()),
            schedule,
        );
        match result {
            Ok(job) => {
                tasks.push(job);
                if let Some(schedule) = schedule {
                    if db.execute("INSERT OR REPLACE INTO schedule_runs(schedule_id,account_id,planned_at,state,reason,job) VALUES(?,?,?,'started','手动启动',?)",
                        params![schedule,id,manual_at,job]).is_err(){
                        failures.push("任务已启动，运行记录保存失败。".into());
                    }
                }
            }
            Err(error) => {
                if form.input.accounts.len() == 1 {
                    return Err(error);
                }
                failures.push(error);
            }
        }
    }
    Ok(json!({"tasks":tasks,"failures":failures}))
}

// After a long sleep, retain one expired occurrence for manual resolution.
// A week covers every recurring rule. A one-time plan may be much older.
fn recovery_times(rule: &Rule, now: DateTime<Local>, checked: i64) -> Vec<i64> {
    if checked >= now.timestamp() - 7200 {
        return Vec::new();
    }
    if rule.kind == "once" {
        return NaiveDateTime::parse_from_str(&rule.at, "%Y-%m-%dT%H:%M")
            .map(|at| rule.times_on(at.date()))
            .unwrap_or_default();
    }
    (0..=8)
        .filter_map(|offset| now.date_naive().checked_sub_signed(Duration::days(offset)))
        .flat_map(|day| rule.times_on(day))
        .collect()
}

fn due_at(schedule: &Schedule, account: &str, at: i64) -> i64 {
    use std::hash::{Hash, Hasher};
    let mut hash = std::collections::hash_map::DefaultHasher::new();
    (&schedule.id, account, at).hash(&mut hash);
    at + (hash.finish() % (u64::from(schedule.jitter) * 60 + 1)) as i64
}

// Only the authenticated desktop process evaluates and dispatches persisted schedule rules.
pub(crate) fn schedule_launch_failure(error: &str, waiting: bool) -> &'static str {
    if error == jobs::inbox::HANDOFF_TIMEOUT { "failed" }
    else if waiting && (error == "浏览器窗口已达到上限。" || error == jobs::BUSY) { "pending" }
    else { "skipped" }
}

pub(super) fn dispatch(
    app: &AppHandle,
    current: &Connected,
    workers: &Workers,
    db: &Connection,
) -> Result<(), String> {
    if !read_settings(db)?.autorun {
        return Ok(());
    }
    let now = Local::now();
    let clock = now.timestamp();
    let after = metadata::<i64>(db, "autorun_from")?.unwrap_or(clock);
    let checked = metadata::<i64>(db, "autorun_checked")?.unwrap_or(after).max(after);
    if clock - checked >= 3600 {
        // Include the maximum 20-minute jitter before expiring a pending slot.
        db.execute("UPDATE schedule_runs SET state='missed',reason='已超过计划时间'
            WHERE state='pending' AND job IS NULL AND planned_at < ?", [clock - 8400])
            .map_err(|_| STORE)?;
    }
    for schedule in read_schedules(db)?.into_iter().filter(|s| s.enabled) {
        let form = schedule.form();
        let recovered = recovery_times(&schedule.rule, now, checked);
        let mut occurrences = schedule.rule.times_on(now.date_naive());
        if let Some(prev) = now.date_naive().pred_opt() {
            occurrences.extend(schedule.rule.times_on(prev));
        }
        for id in &form.input.accounts {
            if let Some((at, _)) = recovered.iter().copied()
                .filter(|at| *at >= schedule.saved_at.max(after))
                .map(|at| (at, due_at(&schedule, id, at)))
                .filter(|(_, due)| *due > checked && *due < clock - 7200)
                .max_by_key(|(_, due)| *due)
            {
                db.execute("INSERT OR IGNORE INTO schedule_runs(schedule_id,account_id,planned_at,state,reason)
                    VALUES(?,?,?,'missed','离线期间已错过计划时间')",
                    params![schedule.id,id,at]).map_err(|_| STORE)?;
            }
            // Stable for this rule, device and wall-clock slot across restarts.
            let mut eligible: Vec<_> = occurrences
                .iter()
                .copied()
                .filter(|at| *at >= schedule.saved_at.max(after))
                .filter_map(|at| {
                    let due = due_at(&schedule, id, at);
                    (due <= clock && due >= clock - 7200).then_some((at, due))
                })
                .collect();
            eligible.sort_unstable_by_key(|(_, due)| *due);
            let latest = eligible.last().map(|(at, _)| *at);
            for (at, due) in eligible {
                if current.closing() {
                    return Ok(());
                }
                let late = clock - due;
                let within = late < 60
                    || (schedule.missed == "catch_up"
                        && Some(at) == latest
                        && late <= i64::from(schedule.grace) * 60);
                let state = if within { "pending" } else { "missed" };
                db.execute("INSERT OR IGNORE INTO schedule_runs(schedule_id,account_id,planned_at,state,reason) VALUES(?,?,?,?,?)",
                    params![schedule.id,id,at,state,if within{"等待执行"}else{"已错过计划时间"}]).map_err(|_|STORE)?;
                let pending=jobs::scalar::<bool>(db, "SELECT state='pending' FROM schedule_runs WHERE schedule_id=? AND account_id=? AND planned_at=?", params![schedule.id,id,at]).map_err(|_|STORE)?;
                if !pending {
                    continue;
                }
                let waiting = can_wait(&schedule.conflict, schedule.wait_minutes, late);
                // The waiting rule also applies to slots admitted during the first minute.
                // A missed slot is inserted as missed above, so only a previously
                // admitted slot can use the extended queue.
                if !within && !(waiting && Some(at) == latest) {
                    db.execute("UPDATE schedule_runs SET state='missed',reason='已超过计划时间' WHERE schedule_id=? AND account_id=? AND planned_at=?",
                        params![schedule.id,id,at]).map_err(|_|STORE)?;
                    continue;
                }
                if platform_accounts::read(db, id)?.is_some_and(|policy| policy.paused) {
                    db.execute("UPDATE schedule_runs SET state='skipped',reason=? WHERE schedule_id=? AND account_id=? AND planned_at=?",
                        params![platform_accounts::PAUSED,schedule.id,id,at]).map_err(|_|STORE)?;
                    continue;
                }
                if jobs::is_active(workers, id) && waiting {
                    continue;
                }
                let issue = latest_account_stage(db, id)?;
                let blocked = matches!(account_state(issue.as_ref(), 1), "captcha" | "relogin");
                if blocked || jobs::is_active(workers, id) {
                    db.execute("UPDATE schedule_runs SET state='skipped',reason=? WHERE schedule_id=? AND account_id=? AND planned_at=?",
                        params![if blocked{"平台账号需要处理"}else{"账号正忙"},schedule.id,id,at]).map_err(|_|STORE)?;
                    continue;
                }
                if db.execute("UPDATE schedule_runs SET state='started',reason='等待任务结果' WHERE schedule_id=? AND account_id=? AND planned_at=? AND state='pending' AND job IS NULL",
                    params![schedule.id,id,at]).map_err(|_|STORE)? != 1 {
                    continue;
                }
                let result = form.draft().and_then(|task| {
                    jobs::launch_authorized(
                        app,
                        current,
                        workers,
                        id,
                        false,
                        Some(task),
                        Some(&schedule.id),
                    )
                });
                match result {
                    Ok(job) => {
                        db.execute("UPDATE schedule_runs SET job=? WHERE schedule_id=? AND account_id=? AND planned_at=?",params![job,schedule.id,id,at]).map_err(|_|STORE)?;
                    }
                    Err(error) => {
                        db.execute("UPDATE schedule_runs SET state=?,reason=? WHERE schedule_id=? AND account_id=? AND planned_at=?",
                            params![schedule_launch_failure(&error, waiting),error,schedule.id,id,at]).map_err(|_|STORE)?;
                    }
                }
            }
        }
    }
    // One checkpoint per hour is enough. Rechecking a partial hour is safe
    // because the schedule/account/planned-time key is unique.
    if clock - checked >= 3600 || checked > clock {
        store_meta(db, "autorun_checked", &clock)?;
    }
    Ok(())
}

#[tauri::command]
pub(super) async fn snapshot(
    app: AppHandle,
    account: State<'_, Account>,
    session_id: String,
    workers: State<'_, Workers>,
) -> Result<Value, String> {
    account.access(&session_id, |current| {
        let mut data = read_snapshot(&current.store, &workers)?;
        data["xhsPeer"] = json!(current.xhs_peer);
        data["previewOpen"] = json!(app.get_webview_window("task-preview").is_some());
        Ok(data)
    })
}
// Bind each decision to one live wait in this software user's database.
fn decide_ai(db: &Connection, id: i64, event: &str, retry: bool) -> Result<(), String> {
    let changed = db
        .execute(
            "UPDATE jobs SET ai_wait=json_set(ai_wait,'$.decision',?1)
        WHERE id=?2 AND state='running' AND verified=1 AND worker_exited=0 AND deleted_at IS NULL
        AND json_extract(ai_wait,'$.event')=?3 AND json_extract(ai_wait,'$.decision') IS NULL
        AND (json_extract(ai_wait,'$.expiresAt') IS NULL OR json_extract(ai_wait,'$.expiresAt')>unixepoch('subsec')*1000)
        AND (?1='check' OR json_extract(ai_wait,'$.allowNew')=1)",
            params![if retry { "new" } else { "check" }, id, event],
        )
        .map_err(|_| STORE)?;
    if changed != 1 {
        return Err("该等待已结束或已处理，请刷新任务状态。".into());
    }
    Ok(())
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct LocalReplyEdit {
    job: i64,
    subject: String,
    revision: Option<String>,
    reply: Option<LocalReply>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct LocalReply {
    channel: Channel,
    text: String,
}

fn valid_local_reply(reply: &LocalReply, mode: Mode, forbidden: &[String]) -> bool {
    reply.channel != Channel::Manual
        && (mode != Mode::Live || reply.channel == Channel::PrivateMessage)
        && !reply.text.trim().is_empty()
        && reply.text.chars().count() <= 100
        && !reply.text.chars().any(char::is_control)
        && !super::keywords::reply_blocked(&reply.text, forbidden)
}

// This operation has no dispatcher. Only the original job may write a receipt.
fn save_local_replies(db: &mut Connection, rows: Vec<LocalReplyEdit>) -> Result<(), String> {
    let stale = "来源或草稿已变化，请刷新后重新选择。";
    if rows.is_empty() || rows.len() > 100 {
        return Err(stale.into());
    }
    let tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(|_| STORE)?;
    let mut jobs = HashMap::<i64, Draft>::new();
    let mut customers = HashSet::new();
    for row in rows {
        if let std::collections::hash_map::Entry::Vacant(slot) = jobs.entry(row.job) {
            let config: String = tx.query_row(
                "SELECT config FROM jobs WHERE id=? AND worker_exited=1 AND state IN ('done','failed','stopped')",
                [row.job], |r| r.get(0),
            ).optional().map_err(|_| STORE)?.ok_or(stale)?;
            slot.insert(serde_json::from_str(&config).map_err(|_| STORE)?);
        }
        let job = &jobs[&row.job];
        let value = if let Some(reply) = row.reply {
            if !customers.insert((job.platform, row.subject.clone())) {
                return Err("同一客户请只选择一条来源。".into());
            }
            let forbidden = job.ai.as_ref().map_or("", |ai| ai.forbidden.as_str());
            super::keywords::ensure_snapshot(&tx)?;
            let words = super::keywords::reply_words(&tx, job.platform, forbidden)?;
            if !valid_local_reply(&reply, job.mode, &words) {
                return Err("请检查回复长度、禁用词和触达方式。".into());
            }
            Some(json!({"text":reply.text.trim(),"channel":reply.channel,
                "revision":uuid::Uuid::new_v4().simple().to_string(),"at":Local::now().timestamp_millis()}).to_string())
        } else {
            if row.revision.is_none() {
                return Err(stale.into());
            }
            None
        };
        // Compare the revision under the same lock as the entire selection.
        let changed = tx
            .execute(
                "UPDATE leads SET local_reply=? WHERE job=? AND subject=? AND workflow_pending=0
             AND json_extract(local_reply,'$.revision') IS ?
             AND coalesce(json_extract(detail,'$.delivery'),'') IN ('','draft')
             AND json_extract(detail,'$.receipt') IS NULL",
                params![value, row.job, row.subject, row.revision],
            )
            .map_err(|_| STORE)?;
        if changed != 1 {
            return Err(stale.into());
        }
    }
    tx.commit().map_err(|_| STORE.into())
}

// A human check is local evidence only. Leave the archived row, the platform
// receipt and the cross-task delivery reservation unchanged.
fn confirmation_key(job: i64, subject: &str) -> String {
    format!("delivery-confirmed:{job}:{subject}")
}

fn confirm_delivery(db: &mut Connection, job: i64, subject: &str) -> Result<(), String> {
    let tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(|_| STORE)?;
    let stale = "发送记录已变化或任务尚未退出，请刷新后核对。";
    let Some((platform, owner)) = tx
        .query_row(
            "SELECT platform,owner FROM jobs WHERE id=? AND owner IS NOT NULL AND worker_exited=1
         AND state IN ('done','stopped','failed')",
            [job],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
        )
        .optional()
        .map_err(|_| STORE)?
    else {
        return Err(stale.into());
    };
    let reserved: bool = jobs::scalar(&tx, "SELECT count(*)=1 FROM deliveries WHERE platform=? AND owner=? AND subject=? AND job=?", params![platform,owner,subject,job]).map_err(|_|STORE)?;
    let unknown: bool = jobs::scalar(&tx, "SELECT count(*)=1 FROM leads WHERE job=? AND subject=? AND json_extract(detail,'$.delivery')='unknown'
         AND json_extract(detail,'$.receipt') IS NULL AND length(json_extract(detail,'$.draft'))>0", params![job,subject]).map_err(|_|STORE)?;
    if !reserved || !unknown {
        return Err(stale.into());
    }
    tx.execute(
        "INSERT INTO workspace_meta(key,value) VALUES(?,?) ON CONFLICT(key) DO NOTHING",
        params![
            confirmation_key(job, subject),
            Local::now().timestamp_millis().to_string()
        ],
    )
    .map_err(|_| STORE)?;
    tx.commit().map_err(|_| STORE.into())
}

// Older runners could stop between filtering and publishing a page count.
// These mutually exclusive buckets are a lower bound, not extra reads.
fn observed_reads(reported: i64, stats: &Value) -> i64 {
    let filtered = ["expired", "unknown", "analyzed", "outsideRegion", "unknownRegion"]
        .iter()
        .filter_map(|key| stats[*key].as_i64())
        .fold(0_i64, i64::saturating_add);
    reported.max(filtered)
}

pub(super) fn latest_account_stage(db: &Connection, account: &str) -> Result<Option<(String, String)>, String> {
    db.query_row("SELECT state,stage FROM jobs WHERE account_id=? ORDER BY id DESC LIMIT 1",
        [account], |row| row.try_into()).optional().map_err(|_| STORE.into())
}

pub(super) fn account_state(latest: Option<&(String, String)>, verified: i64) -> &'static str {
    match latest {
        Some((state, _)) if matches!(state.as_str(), "running" | "stopping") => "running",
        Some((_, stage)) if stage.starts_with("平台要求验证") => "captcha",
        Some((_, stage)) if stage.starts_with("登录已失效")
            || stage.starts_with("登录账号或会话") || stage.starts_with("未能核验") => "relogin",
        _ if verified == 0 => "unverified",
        _ => "ok",
    }
}

fn read_snapshot(store: &DraftStore, workers: &Workers) -> Result<Value, String> {
    let db = jobs::open(store)?;
    jobs::reconcile_closed(&db, store, workers)?;
    let now = Local::now();
    let mut status_by_job = HashMap::new();
    let mut counts_by_job = HashMap::<i64, i64>::new();
    let day = platform_accounts::beijing_day(now.with_timezone(&Utc));
    let today_by_account = platform_accounts::today_saved(&db, day)?;
    let mut tasks = Vec::new();
    let mut leads = Vec::new();
    let mut jobs_by_id = HashMap::new();
    let mut latest = HashMap::new();
    let mut login_stages = HashMap::new();
    let mut last_run = HashMap::new();
    let mut stmt=db.prepare("SELECT id,account_id,config,state,stage,reads,created,script_version,schedule_id,acquisition_id,
        deleted_at IS NOT NULL,delete_retry IS NOT NULL,workflow_revision,worker_exited,workflow_node,json_extract(diagnostic,'$.code'),
        CASE WHEN state='running' AND worker_exited=0 AND json_extract(ai_wait,'$.decision') IS NULL THEN ai_wait END,skipped,skip_reason,
        requested_target,auto_search,json_extract(diagnostic,'$.aiSkipped'),json_extract(diagnostic,'$.aiSplits'),json_array_length(video_ids),json_extract(diagnostic,'$.commentStats'),comment_days,comment_regions,search_progress,exit_sync,exit_clean
        FROM jobs WHERE account_id IS NOT NULL ORDER BY id DESC").map_err(|_|STORE)?;
    let mut rows = stmt.query([]).map_err(|_| STORE)?;
    while let Some(r) = rows.next().map_err(|_| STORE)? {
        let id: i64 = r.get(0).map_err(|_| STORE)?;
        let account: String = r.get(1).map_err(|_| STORE)?;
        let config: Option<String> = r.get(2).map_err(|_| STORE)?;
        let raw_state: String = r.get(3).map_err(|_| STORE)?;
        let stage: String = r.get(4).map_err(|_| STORE)?;
        let stats = r.get::<_, Option<String>>(24).map_err(|_| STORE)?
            .map(|s| serde_json::from_str::<Value>(&s)).transpose().map_err(|_| STORE)?
            .unwrap_or(Value::Null);
        let reads = observed_reads(r.get(5).map_err(|_| STORE)?, &stats);
        let created: i64 = r.get(6).map_err(|_| STORE)?;
        let version: Option<i64> = r.get(7).map_err(|_| STORE)?;
        let schedule: Option<String> = r.get(8).map_err(|_| STORE)?;
        let acquisition: Option<String> = r.get(9).map_err(|_| STORE)?;
        let deleted: bool = r.get(10).map_err(|_| STORE)?;
        let pending: bool = r.get(11).map_err(|_| STORE)?;
        let workflow: Option<String> = r.get(12).map_err(|_| STORE)?;
        let exited: bool = r.get(13).map_err(|_| STORE)?;
        let node: Option<String> = r.get(14).map_err(|_| STORE)?;
        let error_code: Option<String> = r.get(15).map_err(|_| STORE)?;
        let wait: Option<String> = r.get(16).map_err(|_| STORE)?;
        let wait: Option<Value> = wait
            .map(|v| serde_json::from_str(&v))
            .transpose()
            .map_err(|_| STORE)?;
        let exit_sync:Option<String>=r.get(28).map_err(|_|STORE)?;
        let exit_clean:Option<bool>=r.get(29).map_err(|_|STORE)?;
        let can_resume=matches!(exit_sync.as_deref(),None|Some("interrupted"));
        let state = if raw_state == "stopping" {
            "running"
        } else {
            raw_state.as_str()
        };
        if config.is_none() && !latest.contains_key(&account) {
            login_stages.insert(account.clone(), stage.clone());
        }
        latest
            .entry(account.clone())
            .or_insert((state.to_owned(), stage.clone()));
        let history_stage = if pending {
            "本机已删除，服务端待同步"
        } else if deleted {
            "已删除本次执行"
        } else {
            &stage
        };
        // Keep the stored state for restart and exit checks. Only the displayed outcome differs.
        let outcome = if state == "failed" && error_code.as_deref() == Some("INSUFFICIENT") {
            "insufficient"
        } else {
            state
        };
        status_by_job.insert(id, (outcome.to_owned(), history_stage.to_owned()));
        if let Some(raw) = config {
            let draft: Draft = serde_json::from_str(&raw).map_err(|_| STORE)?;
            let index = if deleted {
                None
            } else {
                let index = tasks.len();
                tasks.push(json!({"id":id,"account":account,"mode":draft.mode,"source":draft.source,"searchTerms":draft.search_terms,"commentDays":r.get::<_,Option<u8>>(25).map_err(|_|STORE)?,
                    "commentRegions":jobs::read_regions(r.get(26).map_err(|_|STORE)?)?,
                    "config":{"ai":draft.ai,"keywords":draft.keywords,"channel":draft.channel,"perVideo":draft.per_video,
                        "requestedTarget":r.get::<_,Option<u16>>(19).map_err(|_|STORE)?,
                        "autoSearch":r.get::<_,Option<bool>>(20).map_err(|_|STORE)?},
                    "target":draft.target,"saved":0,"reads":reads,"state":outcome,"stage":stage,"exitSync":exit_sync,"exitClean":exit_clean,"workerExited":exited,"created":created*1000,
                    "schedule":schedule,"scriptVersion":version,"acquisitionId":acquisition,
                    "aiSkipped":r.get::<_,Option<i64>>(21).map_err(|_|STORE)?.unwrap_or_default(),
                    "commentStats":stats,
                    "searchProgress":r.get::<_,Option<String>>(27).map_err(|_|STORE)?
                        .map(|s| serde_json::from_str::<Value>(&s)).transpose().map_err(|_|STORE)?,
                    "videos":r.get::<_,Option<i64>>(23).map_err(|_|STORE)?,
                    "aiSplits":r.get::<_,Option<i64>>(22).map_err(|_|STORE)?.unwrap_or_default(),
                    "skipped":r.get::<_,i64>(17).map_err(|_|STORE)?,"skipReason":r.get::<_,Option<String>>(18).map_err(|_|STORE)?,"aiWait":wait,"workflowVersion":workflow,"workflowNode":node,"diagnosticCode":error_code,"resumable":workflow.as_deref().is_some_and(|v| !v.starts_with("local:")) && draft.ai.as_ref().is_some_and(|ai|!ai.send) && exited && can_resume && schedule.is_none() && matches!(state,"failed"|"stopped")}));
                Some(index)
            };
            jobs_by_id.insert(
                id,
                (
                    account,
                    created,
                    index,
                    draft.mode,
                    draft.source,
                    draft.platform,
                    exited && matches!(state, "done" | "stopped" | "failed"),
                    draft.ai.map(|ai| super::keywords::own_reply_words(&ai.forbidden).collect::<Vec<_>>()).unwrap_or_default(),
                ),
            );
        }
    }
    let confirmations = db
        .prepare("SELECT key, value FROM workspace_meta WHERE key GLOB 'delivery-confirmed:*'")
        .map_err(|_| STORE)?
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
        .map_err(|_| STORE)?
        .collect::<Result<HashMap<_, _>, _>>()
        .map_err(|_| STORE)?;
    let mut stmt = db
        .prepare("SELECT rowid,job,name,comment,profile,source,comment_id,published,detail,archive,subject,local_reply,workflow_pending,json_extract(local_path,'$.parent'),json_extract(local_path,'$.root') FROM leads ORDER BY rowid DESC")
        .map_err(|_| STORE)?;
    let mut rows = stmt.query([]).map_err(|_| STORE)?;
    let mut reply_words = HashMap::new();
    while let Some(r) = rows.next().map_err(|_| STORE)? {
        let job: i64 = r.get(1).map_err(|_| STORE)?;
        let Some((account, created, index, mode, source, platform, finished, own_words)) =
            jobs_by_id.get(&job)
        else {
            continue;
        };
        let saved = counts_by_job.entry(job).or_default();
        *saved += 1;
        if let Some(index) = index {
            tasks[*index]["saved"] = json!(saved);
        }
        let detail: Option<Value> = r
            .get::<_, Option<String>>(8)
            .map_err(|_| STORE)?
            .map(|v| serde_json::from_str(&v))
            .transpose()
            .map_err(|_| STORE)?;
        let observed = detail
            .as_ref()
            .and_then(|v| v["observed"].as_i64())
            .unwrap_or(created * 1000);
        let archive = r.get::<_, i64>(9).map_err(|_| STORE)?;
        let subject: String = r.get(10).map_err(|_| STORE)?;
        let unknown = detail.as_ref().is_some_and(|v| v["delivery"] == "unknown");
        let confirmed = if unknown {
            confirmations
                .get(&confirmation_key(job, &subject))
                .map(|v| v.parse::<i64>())
                .transpose()
                .map_err(|_| STORE)?
        } else {
            None
        };
        let mut reply: Option<Value> = r
            .get::<_, Option<String>>(11)
            .map_err(|_| STORE)?
            .map(|s| serde_json::from_str(&s))
            .transpose()
            .map_err(|_| STORE)?;
        if let Some(local) = reply.as_mut() {
            if let std::collections::hash_map::Entry::Vacant(slot) = reply_words.entry(*platform) {
                slot.insert(super::keywords::reply_words(&db, *platform, "")?);
            }
            if local["text"].as_str().is_some_and(|text| super::keywords::reply_blocked(text, own_words)
                || super::keywords::reply_blocked(text, &reply_words[platform])) {
                local["text"] = json!("");
                local["blocked"] = json!(true);
            }
        }
        let editable = *finished
            && !r.get::<_, bool>(12).map_err(|_| STORE)?
            && detail.as_ref().is_none_or(|d| {
                d["receipt"].is_null() && (d["delivery"].is_null() || d["delivery"] == "draft")
            });
        leads.push(json!({"localReply":reply,"canEditReply":editable,
          "parentCommentId":r.get::<_,Option<String>>(13).map_err(|_|STORE)?,
          "rootCommentId":r.get::<_,Option<String>>(14).map_err(|_|STORE)?,
          "subject":subject,"platform":platform,"confirmedAt":confirmed,
          "canConfirm":unknown && *finished && confirmed.is_none(),"id":r.get::<_,i64>(0).map_err(|_|STORE)?,"name":r.get::<_,String>(2).map_err(|_|STORE)?,
          "comment":r.get::<_,String>(3).map_err(|_|STORE)?,"profile":r.get::<_,String>(4).map_err(|_|STORE)?,
          "source":r.get::<_,String>(5).map_err(|_|STORE)?,"commentId":r.get::<_,String>(6).map_err(|_|STORE)?,
          "published":r.get::<_,Option<String>>(7).map_err(|_|STORE)?,"detail":detail,
          "archive":match archive{-1=>"saved",-2=>"local",_=>"pending"},
          "entry":detail.as_ref().and_then(|v| v["searchTerm"].as_str()).unwrap_or(source),"mode":mode,
          "account":account,"task":job,"at":observed}));
    }
    let mut stmt=db.prepare("SELECT id,platform,nickname,remark,cap,verified_at,removed,owner FROM platform_accounts ORDER BY position,rowid").map_err(|_|STORE)?;
    let mut rows = stmt.query([]).map_err(|_| STORE)?;
    let mut accounts = Vec::new();
    while let Some(r) = rows.next().map_err(|_| STORE)? {
        let (id, platform, name, remark, cap, verified, removed, owner):
            (String, String, Option<String>, String, u16, i64, bool, Option<String>) = r.try_into().map_err(|_| STORE)?;
        let today = owner.and_then(|owner| today_by_account.get(&(platform.clone(), owner)).copied()).unwrap_or(0);
        let state = account_state(latest.get(&id), verified);
        let policy = platform_accounts::read(&db, &id)?.map(|policy| -> Result<Value, String> {
            Ok(json!({"paused":policy.paused,"reason":policy.reason,"limits":policy.limits,
                "used":platform_accounts::usage(&db, day, today, Some(&policy.id))?}))
        }).transpose()?;
        let idx = accounts.len();
        accounts.push(json!({"id":id,"platform":platform,"name":name.unwrap_or_else(|| match platform.as_str() {"douyin"=>"待核验抖音账号".into(),"xhs"=>"待核验小红书账号".into(),_=>"待核验快手账号".into()}),
            "browse":jobs::browse::current(workers, &id)?,"loginStage":login_stages.get(&id),"remark":remark,"handle":"","state":state,"verified":verified*1000,"today":today,"cap":cap,"color":idx%7,"removed":removed,"policy":policy,
            "inbox":jobs::inbox::snapshot(&db, &id, platform=="douyin" && !removed && verified>0, now.timestamp_millis())?}));
    }
    let mut stmt=db.prepare("SELECT schedule_id,account_id,planned_at,state,reason,job FROM schedule_runs ORDER BY abs(planned_at) DESC LIMIT 300").map_err(|_|STORE)?;
    let mut rows = stmt.query([]).map_err(|_| STORE)?;
    let mut runs = Vec::new();
    while let Some(r) = rows.next().map_err(|_| STORE)? {
        let (schedule, account, planned, mut state, mut reason, job):
            (String, String, i64, String, String, Option<i64>) = r.try_into().map_err(|_| STORE)?;
        let at = planned.abs();
        let mut saved = 0;
        if let Some(job) = job {
            saved = counts_by_job.get(&job).copied().unwrap_or_default();
            if let Some((actual, stage)) = status_by_job.get(&job) {
                state = match actual.as_str() {
                    "running" => "started",
                    "done" | "insufficient" | "stopped" => actual.as_str(),
                    _ => "failed",
                }
                .into();
                reason = stage.clone();
            }
        } else if state == "started" && at < now.timestamp() - 60 {
            state = "failed".into();
            reason = "启动中断，请检查任务列表".into();
        }
        if matches!(state.as_str(), "done" | "insufficient" | "stopped" | "failed") {
            last_run
                .entry(schedule.clone())
                .or_insert(json!({"at":at*1000,"result":state,"saved":saved,"reason":reason}));
        }
        runs.push(json!({"schedule":schedule,"account":account,"at":at*1000,"state":state,"reason":reason}));
    }
    let schedules = read_schedules(&db)?
        .into_iter()
        .map(|item| {
            let mut view = json!(&item);
            view["last"] = last_run.remove(&item.id).unwrap_or(Value::Null);
            view
        })
        .collect::<Vec<_>>();
    let settings = read_settings(&db)?;
    let day = (now.with_timezone(&chrono::Utc) + Duration::hours(8)).date_naive();
    let used = metadata::<u32>(&db, &format!("delivery-day:{day}"))?.unwrap_or(0);
    let draft = metadata::<Form>(&db, "draft")?;
    Ok(
        json!({"deliveryUsed":used,"accounts":accounts,"tasks":tasks,"leads":leads,"schedules":schedules,"runs":runs,"settings":settings,"draft":draft,
            "keywordLibrary":super::keywords::view(&db)?}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a3_review_dispatch_does_not_consult_listener_verification() {
        let source = include_str!("workspace.rs")
            .split("pub(super) fn dispatch(")
            .nth(1)
            .unwrap();
        let dispatch = source.split("\n}").next().unwrap();
        assert!(!dispatch.contains("inbox::verification_blocked"));
    }
    #[test]
    fn inbox_snapshot_only_exposes_state_and_counts() {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().simple().to_string());
        let store = DraftStore(root.clone());
        let result = std::panic::catch_unwind(|| {
            let db = jobs::open(&store).unwrap();
            let local = "a".repeat(32);
            let server = "b".repeat(32);
            db.execute("INSERT INTO platform_accounts(id,platform,owner,verified_at) VALUES(?,'douyin','11',1)", [&local]).unwrap();
            db.execute("INSERT INTO platform_account_policies VALUES(?,?,0,'',200,50,50,50,100,1)", params![local, server]).unwrap();
            db.execute("INSERT INTO inbox_settings(account,settings,activation,activated_at,status,history,unmatched)
                VALUES(?, '{\"mode\":\"draft\"}', 'first',1,'listening','partial',3)", [&server]).unwrap();
            db.execute("INSERT INTO inbox_conversations(account,conversation,peer,sec_uid,gap,manual,other_until,wait_started_at,wait_until,manual_reason)
                VALUES(?, 'private-conversation', 'private-peer', 'private-sec', 1, 1, NULL, 1, 2, 'keyword'),
                      (?, 'other-conversation', 'other-peer', 'other-sec', 0, 0, 9999999999999, NULL, NULL, NULL)", params![server,server]).unwrap();
            db.execute("INSERT INTO inbox_messages VALUES(?, 'private-conversation', 'private-message', 'in', 'text', 2, 'private-body', 'manual')", [&server]).unwrap();
            db.execute("INSERT INTO inbox_drafts(account,conversation,last_server_id,version,state,body,model_request_id,reason,created_at)
                VALUES(?, 'private-conversation', 'private-message', 1, 'obsolete', NULL, 'private-request', 'other_reply', 2)", [&server]).unwrap();
            db.execute("INSERT INTO inbox_drafts(account,conversation,last_server_id,version,state,body,created_at,expires_at)
                VALUES(?, 'other-conversation', 'private-message', 2, 'pending', 'private-draft', 2, 9999999999999)", [&server]).unwrap();
            let snapshot = read_snapshot(&store, &Workers::default()).unwrap();
            assert_eq!(snapshot["accounts"][0]["inbox"], json!({"status":"listening","history":"partial","unmatched":3,"manual":2,"gaps":1,"pendingDrafts":1}));
            assert_eq!(snapshot["tasks"], json!([]));
            assert!(!snapshot.to_string().contains("private-"));
        });
        std::fs::remove_dir_all(root).unwrap();
        result.unwrap();
    }

    #[test]
    fn capacity_uses_the_stricter_account_limit_including_zero() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch("CREATE TABLE platform_accounts(id TEXT, platform TEXT, cap INTEGER, removed INTEGER, owner TEXT);
            CREATE TABLE jobs(id INTEGER, account_id TEXT, platform TEXT, owner TEXT, created INTEGER);
            CREATE TABLE leads(job INTEGER, detail TEXT);
            CREATE TABLE platform_account_policies(account_id TEXT PRIMARY KEY, server_id TEXT, paused INTEGER, reason TEXT,
                lead INTEGER, comment INTEGER, message INTEGER, interval_min INTEGER, interval_max INTEGER, revision INTEGER);
            INSERT INTO platform_accounts VALUES('local','douyin',12,0,'owner');
            INSERT INTO platform_account_policies VALUES('local','server',0,'',5,50,50,50,100,1);
            INSERT INTO jobs VALUES(1,'local','douyin','owner',unixepoch());
            INSERT INTO leads VALUES(1,NULL);").unwrap();
        assert_eq!(capacity(&db, "local"), Ok(4));
        db.execute("UPDATE platform_accounts SET cap=2", []).unwrap();
        assert_eq!(capacity(&db, "local"), Ok(1));
        db.execute("UPDATE platform_account_policies SET lead=0", []).unwrap();
        assert_eq!(capacity(&db, "local"), Err("该账号今日不允许采集线索。".into()));
    }

    #[test]
    fn profile_roundtrips_through_form_schedule_and_task() {
        let profile = json!({"industry":"装修","version":1,"description":"设计需求","minimum":70,"clarity":40});
        let raw = json!({"platform":"douyin","mode":"keyword","source":"装修","searchTerms":["装修","宁波装修"],"words":"",
            "target":3,"commentDays":3,"commentRegions":["上海","浙江"],"accounts":["a"],"ai":{"target":"装修意向","profile":profile}});
        let form: Form = serde_json::from_value(raw.clone()).unwrap();
        let mut unexpected = raw.clone();
        unexpected["unexpected"] = json!(true);
        assert!(serde_json::from_value::<Form>(unexpected).is_err());
        let schedule: ScheduleForm = serde_json::from_value(raw).unwrap();
        for value in [
            serde_json::to_value(&form).unwrap(),
            serde_json::to_value(&schedule).unwrap(),
            serde_json::to_value(form.draft().unwrap()).unwrap(),
        ] {
            assert_eq!(value["searchTerms"], json!(["装修", "宁波装修"]));
            assert_eq!(value["commentDays"], 3);
            assert_eq!(value["commentRegions"], json!(["上海", "浙江"]));
            assert_eq!(value["ai"]["profile"], profile);
            assert_eq!(value["ai"]["send"], false);
        }
    }

    #[test]
    fn local_replies_check_channel_length_and_forbidden_phrases() {
        let mut reply = LocalReply {
            channel: Channel::PrivateMessage,
            text: "请问需要什么帮助".into(),
        };
        assert!(valid_local_reply(&reply, Mode::Live, &[]));
        reply.channel = Channel::CommentReply;
        assert!(!valid_local_reply(&reply, Mode::Live, &[]));
        assert!(valid_local_reply(&reply, Mode::Peer, &[]));
        assert!(!valid_local_reply(&reply, Mode::Peer, &["优惠".into(), "帮助".into()]));
        reply.text = "Special   OFFER".into();
        assert!(!valid_local_reply(&reply, Mode::Peer, &["special offer".into()]));
        for value in [" ".to_string(), "一".repeat(101), "多\n行".into()] {
            reply.text = value;
            assert!(!valid_local_reply(&reply, Mode::Keyword, &[]));
        }
    }

    #[test]
    fn local_replies_merge_current_platform_words_with_task_words_before_writing() {
        let mut db = Connection::open_in_memory().unwrap();
        super::super::keywords::migrate(&db).unwrap();
        db.execute_batch("CREATE TABLE workspace_meta(key TEXT PRIMARY KEY,value TEXT NOT NULL);
            INSERT INTO workspace_meta VALUES('keyword-digest','test');
            CREATE TABLE jobs(id INTEGER, config TEXT, worker_exited INTEGER, state TEXT);
            CREATE TABLE leads(job INTEGER, subject TEXT, local_reply TEXT, detail TEXT, workflow_pending INTEGER);
            INSERT INTO leads VALUES(1,'s',NULL,'{}',0);
            INSERT INTO keyword_entries VALUES('forbidden','douyin','online offer'),('forbidden','xhs','fine reply');").unwrap();
        let config = json!({"platform":"douyin","mode":"keyword","source":"课程","keywords":[],
            "target":1,"channel":"comment_reply","perVideo":1,"ai":{"forbidden":"private offer"}});
        db.execute("INSERT INTO jobs VALUES(1,?,1,'stopped')",[config.to_string()]).unwrap();
        let edit = |text: &str| vec![LocalReplyEdit { job:1, subject:"s".into(), revision:None,
            reply:Some(LocalReply {channel:Channel::CommentReply,text:text.into()}) }];
        assert!(save_local_replies(&mut db, edit("PRIVATE   OFFER")).is_err());
        assert!(save_local_replies(&mut db, edit("ONLINE   OFFER")).is_err());
        assert!(jobs::scalar::<bool>(&db, "SELECT local_reply IS NULL FROM leads", []).unwrap());
        save_local_replies(&mut db, edit("Fine   Reply")).unwrap();
        let saved: String = jobs::scalar(&db, "SELECT json_extract(local_reply,'$.text') FROM leads", []).unwrap();
        assert_eq!(saved,"Fine   Reply");
    }

    #[test]
    fn xhs_is_peer_only_and_cannot_send() {
        let mut form: Form = serde_json::from_value(json!({"platform":"xhs","mode":"peer",
            "source":"https://www.xiaohongshu.com/user/profile/abc","words":"","target":1,
            "accounts":["a"],"channel":"comment_reply","ai":{"target":"咨询课程","send":false}}))
        .unwrap();
        assert!(form.draft().is_ok());
        form.input.ai.as_mut().unwrap().send = true;
        assert!(form.draft().is_err());
        form.input.ai.as_mut().unwrap().send = false;
        form.input.source.push_str("?xsec_source=test");
        assert!(form.draft().is_err());
        form.input.mode = Mode::Keyword;
        assert!(form.draft().is_err());
    }

    #[test]
    fn per_video_limit_roundtrips_for_manual_starts_only() {
        for (platform, mode, source) in [
            ("douyin", "peer", "https://www.douyin.com/user/a"),
            ("kuaishou", "keyword", "咨询"),
            ("kuaishou", "peer", "https://www.kuaishou.com/profile/a"),
        ] {
            let mut form: Form = serde_json::from_value(json!({"platform":platform,"mode":mode,
                "source":source,"words":"","target":1,"accounts":["a"],"channel":"comment_reply",
                "ai":{"target":"咨询课程","send":true},"perVideo":3}))
            .unwrap();
            assert_eq!(form.draft().unwrap().per_video, 3);
            form.per_video = 51;
            assert!(form.draft().is_err());
            form.channel = Channel::Manual;
            assert!(form.draft().is_err());
            form.input.ai.as_mut().unwrap().send = false;
            assert_eq!(form.draft().unwrap().per_video, 1);
        }
    }

    #[test]
    fn keyword_form_requires_confirmed_distinct_terms() {
        let mut form: Form = serde_json::from_value(json!({
            "platform":"kuaishou","mode":"keyword","source":"","words":"",
            "target":3,"accounts":["a"],"ai":{"target":"找装修客户"}
        }))
        .unwrap();
        assert!(form.draft().is_err());
        form.input.source = "杭州装修".into();
        assert!(form.draft().is_ok()); // stored single-term rule
        assert!(form.require_comment_range().is_err());
        for days in 0..=8 {
            form.input.comment_days = Some(days);
            assert_eq!(form.draft().is_ok(), matches!(days, 1 | 3 | 7));
        }
        form.input.comment_days = Some(7);
        form.input.comment_regions = vec!["上海".into()];
        assert!(form.draft().is_err()); // Kuaishou
        form.input.platform = Platform::Douyin;
        assert!(form.draft().is_ok());
        form.input.comment_regions.push("上海".into());
        assert!(form.draft().is_err());
        form.input.comment_regions = vec!["浦东".into()];
        assert!(form.draft().is_err());
        form.input.comment_regions.clear();
        for terms in [
            vec!["宁波装修"],
            vec!["杭州装修", ""],
            vec!["杭州装修", "杭州装修"],
            vec!["杭州装修", "a", "b", "c", "d", "e"],
        ] {
            form.input.search_terms = terms.into_iter().map(String::from).collect();
            assert!(form.draft().is_err());
        }
        form.input.search_terms = vec!["杭州装修".into(), "宁波装修".into()];
        assert!(form.draft().is_ok());
    }

    #[test]
    fn ai_decision_is_live_scoped_and_single_use() {
        let store =
            DraftStore(std::env::temp_dir().join(uuid::Uuid::new_v4().simple().to_string()));
        let db = jobs::open(&store).unwrap();
        db.execute(
            "INSERT INTO jobs(id,platform,verified,ai_wait) VALUES(1,'douyin',1,?)",
            [json!({"event":"one","allowNew":false}).to_string()],
        )
        .unwrap();
        db.execute(
            "UPDATE jobs SET ai_wait=json_set(ai_wait,'$.expiresAt',1)",
            [],
        )
        .unwrap();
        assert!(decide_ai(&db, 1, "one", false).is_err());
        db.execute(
            "UPDATE jobs SET ai_wait=json_set(ai_wait,'$.expiresAt',unixepoch()*1000+60000)",
            [],
        )
        .unwrap();
        assert!(decide_ai(&db, 2, "one", false).is_err());
        assert!(decide_ai(&db, 1, "old", false).is_err());
        assert!(decide_ai(&db, 1, "one", true).is_err());
        decide_ai(&db, 1, "one", false).unwrap();
        assert!(decide_ai(&db, 1, "one", false).is_err());
        db.execute(
            "UPDATE jobs SET state='stopping',ai_wait=?",
            [json!({"event":"two","allowNew":true}).to_string()],
        )
        .unwrap();
        assert!(decide_ai(&db, 1, "two", true).is_err());
        drop(db);
        std::fs::remove_dir_all(store.0).unwrap();
    }

    #[test]
    fn deleted_task_keeps_leads_pending_archive_and_schedule_history() {
        let store =
            DraftStore(std::env::temp_dir().join(uuid::Uuid::new_v4().simple().to_string()));
        let db = jobs::open(&store).unwrap();
        let workers = Workers::default();
        let config = json!({
            "platform":"douyin","mode":"keyword","source":"课程","target":3,
            "channel":"manual","keywords":["私有筛选词"],"perVideo":4,"ai":{"target":"私有客户描述"}
        });
        db.execute(
            "INSERT INTO jobs(id,platform,config,account_id,state,schedule_id,acquisition_id,attempt_id)
             VALUES(1,'douyin',?,'legacy-douyin','failed','schedule','acquisition','attempt'),
                   (2,'douyin',?,'legacy-douyin','done',NULL,NULL,NULL),
                   (3,'douyin',?,'legacy-douyin','running',NULL,NULL,NULL)",
            params![config.to_string(), config.to_string(), config.to_string()],
        ).unwrap();
        db.execute_batch(
            "INSERT INTO leads(job,subject,name,comment,profile,source,comment_id)
               VALUES(1,'customer','线索','想报名','https://www.douyin.com/user/customer','https://www.douyin.com/video/123','comment');
             INSERT INTO deliveries(platform,owner,subject,job) VALUES('douyin','owner','customer',1);
             INSERT INTO schedule_runs(schedule_id,account_id,planned_at,state,reason,job)
               VALUES('schedule','legacy-douyin',42,'started','',1);"
        ).unwrap();
        db.execute(
            "UPDATE jobs SET skipped=2,skip_reason='PLATFORM_COMMENT_UNCONFIRMED',
             requested_target=8,auto_search=1 WHERE id=2",
            [],
        )
        .unwrap();
        assert!(jobs::delete_task(&db, &workers, 2).is_err());
        assert!(jobs::delete_task(&db, &workers, 3).is_err());
        db.execute("DELETE FROM jobs WHERE id=3", []).unwrap();
        let snapshot = read_snapshot(&store, &workers).unwrap();
        let task = &snapshot["tasks"][0];
        assert_eq!(task["target"], 3);
        assert_eq!(task["source"], "课程");
        assert_eq!(task["config"]["requestedTarget"], 8);
        assert_eq!(task["config"]["autoSearch"], true);
        assert_eq!(task["config"]["ai"]["target"], "私有客户描述");
        assert_eq!(task["config"]["keywords"], json!(["私有筛选词"]));
        assert_eq!(task["config"]["perVideo"], 4);
        assert!(snapshot["tasks"][1]["config"]["autoSearch"].is_null());
        assert!(snapshot["tasks"][1]["config"]["requestedTarget"].is_null());
        assert_eq!(snapshot["tasks"][0]["skipped"], 2);
        assert_eq!(
            snapshot["tasks"][0]["skipReason"],
            "PLATFORM_COMMENT_UNCONFIRMED"
        );
        assert!(jobs::delete_task(&db, &workers, 1).unwrap());
        assert!(jobs::delete_task(&db, &workers, 1).unwrap());
        let retained: String = db
            .query_row("SELECT config FROM jobs WHERE id=1", [], |r| r.get(0))
            .unwrap();
        let retained: Draft = serde_json::from_str(&retained).unwrap();
        assert!(retained.ai.is_none() && retained.keywords.is_empty());
        assert_eq!(
            db.query_row("SELECT count(*) FROM deliveries WHERE job=1", [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            1
        );
        // Remove the unrelated synthetic jobs before reading the snapshot.
        db.execute("DELETE FROM jobs WHERE id>1", []).unwrap();
        drop(db);
        let view = read_snapshot(&store, &workers).unwrap();
        assert_eq!(view["tasks"], json!([]));
        assert_eq!(view["leads"][0]["entry"], "课程");
        assert_eq!(view["leads"][0]["comment"], "想报名");
        assert_eq!(
            view["leads"][0]["source"],
            "https://www.douyin.com/video/123"
        );
        assert_eq!(view["leads"][0]["archive"], "pending");
        assert_eq!(view["runs"][0]["reason"], "本机已删除，服务端待同步");
        std::fs::remove_dir_all(store.0).unwrap();
    }

    #[test]
    fn stopped_task_counts_include_the_last_filtered_page() {
        // Local task 77 stopped between filtering and its progress event.
        let stats = json!({"expired":662,"unknown":0,"analyzed":0,"outsideRegion":1,"unknownRegion":0});
        assert_eq!(observed_reads(653, &stats), 663);
        assert_eq!(observed_reads(700, &stats), 700);
        assert_eq!(observed_reads(653, &Value::Null), 653);
    }

    #[test]
    fn offline_recovery_distinguishes_old_once_from_regular_checks() {
        let mut rule = Rule {
            kind: "once".into(),
            at: "2026-11-01T10:00".into(),
            times: vec!["09:00".into()],
            weekdays: vec![1],
            every: 60,
            from: String::new(),
            to: String::new(),
        };
        let now = Local.with_ymd_and_hms(2026, 12, 22, 12, 0, 0).earliest().unwrap();
        let old = now.timestamp() - 60 * 86400;
        assert!(recovery_times(&rule, now, now.timestamp() - 7200).is_empty());
        let once = Local.with_ymd_and_hms(2026, 11, 1, 10, 0, 0).earliest().unwrap();
        assert_eq!(recovery_times(&rule, now, old), vec![once.timestamp()]);
        rule.kind = "weekly".into();
        let monday = Local.with_ymd_and_hms(2026, 12, 21, 9, 0, 0).earliest().unwrap();
        assert_eq!(recovery_times(&rule, now, old).into_iter().max(), Some(monday.timestamp()));
    }

    #[test]
    fn missed_slot_only_accepts_elapsed_plan_seconds() {
        assert_eq!(missed_slot(15_000, 16), Ok(15));
        for at in [0, -15_000, 15_001, 17_000, i64::MAX] {
            assert!(missed_slot(at, 16).is_err());
        }
    }

    #[test]
    fn bounded_schedule_wait_is_opt_in() {
        assert_eq!(default_wait_minutes(), 15);
        assert!(can_wait("wait", 15, 899));
        assert!(!can_wait("wait", 15, 900));
        assert!(can_wait("wait", 30, 1799));
        assert!(!can_wait("wait", 30, 1800));
        assert!(!can_wait("skip", 30, 0));
        assert!(!can_wait("wait", 120, 0));
    }

    #[test]
    fn weekly_and_interval_rules_use_local_calendar_and_do_not_cross_midnight() {
        let monday = NaiveDate::from_ymd_opt(2026, 12, 21).unwrap();
        let mut rule = Rule {
            kind: "weekly".into(),
            at: String::new(),
            times: vec!["09:00".into(), "14:30".into()],
            weekdays: vec![1],
            every: 120,
            from: "19:00".into(),
            to: "23:00".into(),
        };
        assert!(rule.valid());
        assert_eq!(rule.times_on(monday).len(), 2);
        assert!(rule.times_on(monday.succ_opt().unwrap()).is_empty());
        rule.kind = "interval".into();
        assert!(rule.valid());
        assert_eq!(rule.times_on(monday).len(), 3);
        rule.to = "03:00".into();
        assert!(!rule.valid());
        assert!(rule.times_on(monday).is_empty());
    }
}
