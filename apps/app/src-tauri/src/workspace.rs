use super::{
    jobs::{self, Workers},
    session::{self, Account, Connected},
    Channel, Draft, DraftStore, Mode, Platform,
};
use chrono::{DateTime, Datelike, Duration, Local, NaiveDate, NaiveDateTime, NaiveTime, TimeZone};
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
    let raw: Option<String> = db
        .query_row("SELECT value FROM workspace_meta WHERE key=?", [key], |r| {
            r.get(0)
        })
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
    platform: Platform,
    mode: Mode,
    source: String,
    #[serde(default, rename = "searchTerms", skip_serializing_if = "Vec::is_empty")]
    search_terms: Vec<String>,
    #[serde(default, rename = "commentDays", skip_serializing_if = "Option::is_none")]
    comment_days: Option<u8>,
    #[serde(default, rename = "commentRegions", skip_serializing_if = "Vec::is_empty")]
    comment_regions: Vec<String>,
    words: String,
    #[serde(default)]
    ai: Option<super::ai::Settings>,
    target: u16,
    accounts: Vec<String>,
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
        if self.mode != Mode::Live && self.comment_days.is_none() {
            return Err("请选择评论时间范围。".into());
        }
        Ok(())
    }
    fn draft(&self) -> Result<Draft, String> {
        let mut draft = Draft {
            platform: self.platform,
            mode: self.mode,
            source: self.source.clone(),
            search_terms: self.search_terms.clone(),
            comment_days: self.comment_days,
            comment_regions: self.comment_regions.clone(),
            keywords: self
                .words
                .split([',', '，', '\n'])
                .map(String::from)
                .collect(),
            target: self.target,
            channel: self.channel,
            per_video: if self.platform == Platform::Douyin && self.mode == Mode::Keyword {
                self.per_video
            } else {
                1
            },
            ai: self.ai.clone(),
        };
        draft.normalize()?;
        if draft.source.is_empty() {
            return Err("请先确认搜索词。".into());
        }
        Ok(draft)
    }
    fn validate_accounts(&self, db: &Connection) -> Result<(), String> {
        let unique: HashSet<_> = self.accounts.iter().collect();
        if unique.is_empty() || unique.len() != self.accounts.len() || self.accounts.len() > 40 {
            return Err("请选择同一平台的执行账号。".into());
        }
        for id in unique {
            if !db.query_row("SELECT count(*)>0 FROM platform_accounts WHERE id=? AND platform=? AND removed=0 AND owner IS NOT NULL",
                params![id,self.platform.key()],|r| r.get::<_,bool>(0)).map_err(|_|STORE)? {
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
    #[serde(default)]
    saved_at: i64,
}
#[derive(Serialize, Deserialize)]
struct ScheduleForm {
    platform: Platform,
    mode: Mode,
    source: String,
    #[serde(default, rename = "searchTerms", skip_serializing_if = "Vec::is_empty")]
    search_terms: Vec<String>,
    #[serde(default, rename = "commentDays", skip_serializing_if = "Option::is_none")]
    comment_days: Option<u8>,
    #[serde(default, rename = "commentRegions", skip_serializing_if = "Vec::is_empty")]
    comment_regions: Vec<String>,
    words: String,
    #[serde(default)]
    ai: Option<super::ai::Settings>,
    target: u16,
    accounts: Vec<String>,
}
impl Schedule {
    fn form(&self) -> Form {
        let f = &self.form;
        Form {
            platform: f.platform,
            mode: f.mode,
            source: f.source.clone(),
            search_terms: f.search_terms.clone(),
            comment_days: f.comment_days,
            comment_regions: f.comment_regions.clone(),
            words: f.words.clone(),
            ai: f.ai.clone(),
            target: f.target,
            accounts: f.accounts.clone(),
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
    account: State<'_, Account>,
    workers: State<'_, Workers>,
    session_id: String,
    action: Action,
) -> Result<Value, String> {
    account.access(&session_id, |current| {
        perform(&app, current, &workers, action)
    })
}
fn perform(
    app: &AppHandle,
    current: &Connected,
    workers: &Workers,
    action: Action,
) -> Result<Value, String> {
    let mut db = jobs::open(&current.store)?;
    match action {
        Action::Add { platform } => {
            let id = uuid::Uuid::new_v4().simple().to_string();
            let position: i64 = db
                .query_row(
                    "SELECT coalesce(max(position),0)+1 FROM platform_accounts",
                    [],
                    |r| r.get(0),
                )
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
            db.execute("UPDATE platform_accounts SET removed=1 WHERE id=?", [id])
                .map_err(|_| STORE)?;
        }
        Action::Sort { ids } => {
            let unique: HashSet<_> = ids.iter().collect();
            let tx = db.transaction().map_err(|_| STORE)?;
            let count: usize = tx
                .query_row(
                    "SELECT count(*) FROM platform_accounts WHERE removed=0",
                    [],
                    |r| r.get(0),
                )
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
            if let Some(ai) = &mut form.ai {
                ai.send = false;
            }
            form.draft()?;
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
            schedule.form().require_comment_range()?;
            schedule.form().draft()?;
            schedule.form().validate_accounts(&db)?;
            schedule.name = schedule.name.trim().to_owned();
            if schedule.name.is_empty()
                || schedule.name.chars().count() > 80
                || !schedule.rule.valid()
                || ![0, 5, 10, 20].contains(&schedule.jitter)
                || ![15, 30, 60, 120].contains(&schedule.grace)
                || !["skip", "catch_up"].contains(&schedule.missed.as_str())
                || !["wait", "skip"].contains(&schedule.conflict.as_str())
            {
                return Err("请检查定时规则。".into());
            }
            if schedule.id == "new" {
                schedule.id = uuid::Uuid::new_v4().simple().to_string();
            } else if !db
                .query_row(
                    "SELECT count(*)>0 FROM schedules WHERE id=?",
                    [&schedule.id],
                    |r| r.get::<_, bool>(0),
                )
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

fn today_start(now: DateTime<Local>) -> i64 {
    Local
        .from_local_datetime(&now.date_naive().and_time(NaiveTime::MIN))
        .earliest()
        .map(|t| t.timestamp())
        .unwrap_or(now.timestamp() - 86_400)
}
fn today_saved(db: &Connection, id: &str, now: DateTime<Local>) -> Result<i64, String> {
    let mut stmt = db
        .prepare("SELECT id FROM jobs WHERE account_id=? AND created>=?")
        .map_err(|_| STORE)?;
    let rows = stmt
        .query_map(params![id, today_start(now)], |r| r.get::<_, i64>(0))
        .map_err(|_| STORE)?;
    let mut saved = 0;
    for job in rows {
        saved += db
            .query_row(
                "SELECT count(*) FROM leads WHERE job=?",
                [job.map_err(|_| STORE)?],
                |r| r.get::<_, i64>(0),
            )
            .map_err(|_| STORE)?;
    }
    Ok(saved)
}
pub(super) fn capacity(db: &Connection, id: &str) -> Result<u16, String> {
    let cap = db
        .query_row(
            "SELECT cap FROM platform_accounts WHERE id=? AND removed=0 AND owner IS NOT NULL",
            [id],
            |r| r.get::<_, i64>(0),
        )
        .optional()
        .map_err(|_| STORE)?
        .ok_or("账号已移除或尚未核验。")?;
    let left = cap - today_saved(db, id, Local::now())?;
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
    for id in &form.accounts {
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
                // The UI matches known errors exactly. A nickname prefix masks
                // an account lock as an unknown launch outcome.
                if form.accounts.len() == 1 {
                    return Err(error);
                }
                let name: Option<String> = db
                    .query_row(
                        "SELECT nickname FROM platform_accounts WHERE id=?",
                        [id],
                        |r| r.get(0),
                    )
                    .optional()
                    .map_err(|_| STORE)?
                    .flatten();
                failures.push(format!(
                    "{}：{error}",
                    name.as_deref().unwrap_or("平台账号")
                ));
            }
        }
    }
    if tasks.is_empty() {
        return Err(failures.join("；"));
    }
    Ok(json!({"tasks":tasks,"failures":failures}))
}

// Only the authenticated desktop process evaluates and dispatches persisted schedule rules.
pub(super) fn dispatch(
    app: &AppHandle,
    current: &Connected,
    workers: &Workers,
) -> Result<(), String> {
    let db = jobs::open(&current.store)?;
    if !read_settings(&db)?.autorun {
        return Ok(());
    }
    let now = Local::now();
    let clock = now.timestamp();
    let after = metadata::<i64>(&db, "autorun_from")?.unwrap_or(clock);
    for schedule in read_schedules(&db)?.into_iter().filter(|s| s.enabled) {
        let form = schedule.form();
        let mut occurrences = schedule.rule.times_on(now.date_naive());
        if let Some(prev) = now.date_naive().pred_opt() {
            occurrences.extend(schedule.rule.times_on(prev));
        }
        for id in &form.accounts {
            // Stable for this rule, device and wall-clock slot across restarts.
            let mut eligible: Vec<_> = occurrences
                .iter()
                .copied()
                .filter(|at| *at >= schedule.saved_at.max(after))
                .filter_map(|at| {
                    use std::hash::{Hash, Hasher};
                    let mut hash = std::collections::hash_map::DefaultHasher::new();
                    (&schedule.id, id, at).hash(&mut hash);
                    let delay = (hash.finish() % (u64::from(schedule.jitter) * 60 + 1)) as i64;
                    let due = at + delay;
                    (due <= clock && due >= clock - 7200).then_some((at, due))
                })
                .collect();
            eligible.sort_unstable_by_key(|(_, due)| *due);
            let latest = eligible.last().map(|(at, _)| *at);
            for (at, due) in eligible {
                let late = clock - due;
                let within = late < 60
                    || (schedule.missed == "catch_up"
                        && Some(at) == latest
                        && late <= i64::from(schedule.grace) * 60);
                let state = if within { "pending" } else { "missed" };
                db.execute("INSERT OR IGNORE INTO schedule_runs(schedule_id,account_id,planned_at,state,reason) VALUES(?,?,?,?,?)",
                    params![schedule.id,id,at,state,if within{"等待执行"}else{"已错过计划时间"}]).map_err(|_|STORE)?;
                let pending=db.query_row("SELECT state='pending' FROM schedule_runs WHERE schedule_id=? AND account_id=? AND planned_at=?",
                    params![schedule.id,id,at],|r|r.get::<_,bool>(0)).map_err(|_|STORE)?;
                if !pending {
                    continue;
                }
                let waiting = schedule.conflict == "wait" && late < 900;
                if !within && !(waiting && Some(at)==latest) {
                    db.execute("UPDATE schedule_runs SET state='missed',reason='已超过计划时间' WHERE schedule_id=? AND account_id=? AND planned_at=?",
                        params![schedule.id,id,at]).map_err(|_|STORE)?;
                    continue;
                }
                if jobs::is_active(workers, id) && waiting {
                    continue;
                }
                let issue: Option<String> = db
                    .query_row(
                        "SELECT stage FROM jobs WHERE account_id=? ORDER BY id DESC LIMIT 1",
                        [id],
                        |r| r.get(0),
                    )
                    .optional()
                    .map_err(|_| STORE)?;
                let blocked = issue.as_ref().is_some_and(|stage| {
                    stage.starts_with("平台要求验证")
                        || stage.starts_with("登录已失效")
                        || stage.starts_with("登录账号或会话")
                });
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
                        let retry = (error == "浏览器窗口已达到上限。" || error == jobs::BUSY) && waiting;
                        db.execute("UPDATE schedule_runs SET state=?,reason=? WHERE schedule_id=? AND account_id=? AND planned_at=?",
                            params![if retry{"pending"}else{"skipped"},error,schedule.id,id,at]).map_err(|_|STORE)?;
                    }
                }
            }
        }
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
fn observed_reads(reported: i64, stats: &Value) -> i64 {
    let filtered = ["expired", "unknown", "analyzed", "outsideRegion", "unknownRegion"]
        .iter()
        .filter_map(|key| stats[*key].as_i64())
        .fold(0_i64, i64::saturating_add);
    reported.max(filtered)
}

fn read_snapshot(store: &DraftStore, workers: &Workers) -> Result<Value, String> {
    let db = jobs::open(store)?;
    jobs::reconcile_closed(&db, store, workers)?;
    let now = Local::now();
    let mut status_by_job = HashMap::new();
    let mut counts_by_job = HashMap::<i64, i64>::new();
    let mut today_by_account = HashMap::<String, i64>::new();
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
            jobs_by_id.insert(id, (account, created, index, draft.mode, draft.source));
        }
    }
    let mut stmt = db
        .prepare("SELECT rowid,job,name,comment,profile,source,comment_id,published,detail,archive FROM leads ORDER BY rowid DESC")
        .map_err(|_| STORE)?;
    let mut rows = stmt.query([]).map_err(|_| STORE)?;
    let today = today_start(now);
    while let Some(r) = rows.next().map_err(|_| STORE)? {
        let job: i64 = r.get(1).map_err(|_| STORE)?;
        let Some((account, created, index, mode, source)) = jobs_by_id.get(&job) else {
            continue;
        };
        let saved = counts_by_job.entry(job).or_default();
        *saved += 1;
        if let Some(index) = index {
            tasks[*index]["saved"] = json!(saved);
        }
        if *created >= today {
            *today_by_account.entry(account.clone()).or_default() += 1;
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
        leads.push(json!({"id":r.get::<_,i64>(0).map_err(|_|STORE)?,"name":r.get::<_,String>(2).map_err(|_|STORE)?,
          "comment":r.get::<_,String>(3).map_err(|_|STORE)?,"profile":r.get::<_,String>(4).map_err(|_|STORE)?,
          "source":r.get::<_,String>(5).map_err(|_|STORE)?,"commentId":r.get::<_,String>(6).map_err(|_|STORE)?,
          "published":r.get::<_,Option<String>>(7).map_err(|_|STORE)?,"detail":detail,
          "archive":match archive{-1=>"saved",-2=>"local",_=>"pending"},
          "entry":detail.as_ref().and_then(|v| v["searchTerm"].as_str()).unwrap_or(source),"mode":mode,
          "account":account,"task":job,"at":observed}));
    }
    let mut stmt=db.prepare("SELECT id,platform,nickname,remark,cap,verified_at,removed FROM platform_accounts ORDER BY position,rowid").map_err(|_|STORE)?;
    let mut rows = stmt.query([]).map_err(|_| STORE)?;
    let mut accounts = Vec::new();
    while let Some(r) = rows.next().map_err(|_| STORE)? {
        let id: String = r.get(0).map_err(|_| STORE)?;
        let platform: String = r.get(1).map_err(|_| STORE)?;
        let name: Option<String> = r.get(2).map_err(|_| STORE)?;
        let remark: String = r.get(3).map_err(|_| STORE)?;
        let cap: u16 = r.get(4).map_err(|_| STORE)?;
        let verified: i64 = r.get(5).map_err(|_| STORE)?;
        let removed: bool = r.get(6).map_err(|_| STORE)?;
        let today = today_by_account.get(&id).copied().unwrap_or(0);
        let state = match latest.get(&id) {
            Some((state, _)) if state == "running" => "running",
            Some((_, stage)) if stage.starts_with("平台要求验证") => "captcha",
            Some((_, stage))
                if stage.starts_with("登录已失效")
                    || stage.starts_with("登录账号或会话")
                    || stage.starts_with("未能核验") =>
            {
                "relogin"
            }
            _ if verified == 0 => "unverified",
            _ => "ok",
        };
        let idx = accounts.len();
        accounts.push(json!({"id":id,"platform":platform,"name":name.unwrap_or_else(|| if platform=="douyin"{"待核验抖音账号".into()}else{"待核验快手账号".into()}),
            "loginStage":login_stages.get(&id),"remark":remark,"handle":"","state":state,"verified":verified*1000,"today":today,"cap":cap,"color":idx%7,"removed":removed}));
    }
    let mut stmt=db.prepare("SELECT schedule_id,account_id,planned_at,state,reason,job FROM schedule_runs ORDER BY abs(planned_at) DESC LIMIT 300").map_err(|_|STORE)?;
    let mut rows = stmt.query([]).map_err(|_| STORE)?;
    let mut runs = Vec::new();
    while let Some(r) = rows.next().map_err(|_| STORE)? {
        let schedule: String = r.get(0).map_err(|_| STORE)?;
        let account: String = r.get(1).map_err(|_| STORE)?;
        let at = r.get::<_, i64>(2).map_err(|_| STORE)?.abs();
        let mut state: String = r.get(3).map_err(|_| STORE)?;
        let mut reason: String = r.get(4).map_err(|_| STORE)?;
        let job: Option<i64> = r.get(5).map_err(|_| STORE)?;
        let mut saved = 0;
        if let Some(job) = job {
            saved = counts_by_job.get(&job).copied().unwrap_or_default();
            if let Some((actual, stage)) = status_by_job.get(&job) {
                state = match actual.as_str() {
                    "running" => "started",
                    "done" => "done",
                    "insufficient" => "insufficient",
                    _ => "failed",
                }
                .into();
                reason = stage.clone();
            }
        } else if state == "started" && at < now.timestamp() - 60 {
            state = "failed".into();
            reason = "启动中断，请检查任务列表".into();
        }
        if matches!(state.as_str(), "done" | "insufficient" | "failed") {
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
    let draft = metadata::<Form>(&db, "draft")?;
    Ok(
        json!({"accounts":accounts,"tasks":tasks,"leads":leads,"schedules":schedules,"runs":runs,"settings":settings,"draft":draft}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stopped_task_counts_include_the_last_filtered_page() {
        // Local task 77 stopped between filtering and its progress event.
        let stats = json!({"expired":662,"unknown":0,"analyzed":0,"outsideRegion":1,"unknownRegion":0});
        assert_eq!(observed_reads(653, &stats), 663);
        assert_eq!(observed_reads(700, &stats), 700);
        assert_eq!(observed_reads(653, &Value::Null), 653);
    }

    #[test]
    fn profile_roundtrips_through_form_schedule_and_task() {
        let profile = json!({"industry":"装修","version":1,"description":"设计需求","minimum":70,"clarity":40});
        let raw = json!({"platform":"douyin","mode":"keyword","source":"装修","searchTerms":["装修","宁波装修"],"words":"",
            "target":3,"commentDays":3,"commentRegions":["上海","浙江"],"accounts":["a"],"ai":{"target":"装修意向","profile":profile}});
        let form: Form = serde_json::from_value(raw.clone()).unwrap();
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
    fn keyword_form_requires_confirmed_distinct_terms() {
        let mut form: Form = serde_json::from_value(json!({
            "platform":"kuaishou","mode":"keyword","source":"","words":"",
            "target":3,"accounts":["a"],"ai":{"target":"找装修客户"}
        }))
        .unwrap();
        assert!(form.draft().is_err());
        form.source = "杭州装修".into();
        assert!(form.draft().is_ok()); // stored single-term rule
        assert!(form.require_comment_range().is_err());
        for days in 0..=8 {
            form.comment_days = Some(days);
            assert_eq!(form.draft().is_ok(), matches!(days, 1 | 3 | 7));
        }
        form.comment_days = Some(7);
        form.comment_regions = vec!["上海".into()];
        assert!(form.draft().is_err()); // Kuaishou
        form.platform = Platform::Douyin;
        assert!(form.draft().is_ok());
        form.comment_regions.push("上海".into());
        assert!(form.draft().is_err());
        form.comment_regions = vec!["浦东".into()];
        assert!(form.draft().is_err());
        form.comment_regions.clear();
        for terms in [
            vec!["宁波装修"],
            vec!["杭州装修", ""],
            vec!["杭州装修", "杭州装修"],
            vec!["杭州装修", "a", "b", "c", "d", "e"],
        ] {
            form.search_terms = terms.into_iter().map(String::from).collect();
            assert!(form.draft().is_err());
        }
        form.search_terms = vec!["杭州装修".into(), "宁波装修".into()];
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
        db.execute("UPDATE jobs SET ai_wait=json_set(ai_wait,'$.expiresAt',1)", [])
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
