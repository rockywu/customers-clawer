use super::{
    session::{self, Account, Connected},
    Channel, Draft, DraftStore, Platform,
};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::Write,
    path::PathBuf,
    process::{ChildStdin, Command, Stdio},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tauri::{Manager, State};

struct Active {
    platform: Platform,
    profile: String,
    input: ChildStdin,
    account_lease: Option<Value>,
    cancelled: bool,
}
#[derive(Default)]
pub struct Workers(Arc<Mutex<HashMap<i64, Active>>>);
fn counts(db: &Connection, id: i64) -> Result<(i64, bool), String> {
    let saved = db
        .query_row("SELECT count(*) FROM leads WHERE job=?", [id], |row| {
            row.get(0)
        })
        .map_err(|_| STORAGE)?;
    let verified = db
        .query_row("SELECT verified FROM jobs WHERE id=?", [id], |row| {
            row.get(0)
        })
        .map_err(|_| STORAGE)?;
    Ok((saved, verified))
}
impl Workers {
    pub fn idle(&self) -> bool {
        self.0.lock().is_ok_and(|active| active.is_empty())
    }
    pub fn interrupt(&self) {
        if let Ok(mut active) = self.0.lock() {
            for run in active.values_mut() {
                let _ = run.input.write_all(b"stop\n");
            }
        }
    }
    pub fn heartbeat(&self, current: &Connected) {
        if let Ok(mut active) = self.0.lock() {
            let db = open(&current.store);
            for (id, run) in active.iter_mut() {
                if run.cancelled {
                    continue;
                }
                let sent = Instant::now();
                let result = if let Some(lease) = &run.account_lease {
                    session::send(&current.pipe, lease.clone())
                } else {
                    db.as_ref().map_err(|_| STORAGE.to_owned())
                    .and_then(|db| counts(db,*id))
                    .and_then(|(saved,verified)|session::send(&current.pipe,json!({"op":"progress","job":id.to_string(),"platform":run.platform,"saved":saved,"verified":verified})))
                }
                    .and_then(|reply| write_lease(&mut run.input, &reply, sent));
                if result.is_err() {
                    let _ = run.input.write_all(b"lease-lost\n");
                }
            }
        }
    }
}

fn lease_left(reply: &Value, sent: Instant) -> Result<u64, String> {
    let reported = reply["leaseMs"]
        .as_u64()
        .filter(|ms| *ms <= 90_000)
        .ok_or("脚本租约无效。")?;
    let remaining = reported.saturating_sub(sent.elapsed().as_millis() as u64);
    if remaining < 300 {
        return Err("脚本租约已到期，请重新开始。".into());
    }
    Ok(remaining)
}
fn write_lease(input: &mut ChildStdin, reply: &Value, sent: Instant) -> Result<(), String> {
    let ms = lease_left(reply, sent)?;
    writeln!(input, "{{\"op\":\"lease\",\"leaseMs\":{ms}}}").map_err(|_| "任务进程已退出。".into())
}

const STORAGE: &str = "无法读写本地获客记录，请检查磁盘空间和目录权限。";
const BUSY: &str = "该平台已有任务或授权正在运行。";
const LOCK: &str = "执行状态异常，请重启软件。";

impl Platform {
    pub(super) fn key(self) -> &'static str {
        match self {
            Self::Douyin => "douyin",
            Self::Kuaishou => "kuaishou",
        }
    }
}
pub(super) fn open(store: &DraftStore) -> Result<Connection, String> {
    fs::create_dir_all(&store.0).map_err(|_| STORAGE)?;
    let path = store.0.join("collection.sqlite");
    #[cfg(unix)]
    {
        use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
        let file = fs::OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .mode(0o600)
            .open(&path)
            .map_err(|_| STORAGE)?;
        let permissions = file.metadata().map_err(|_| STORAGE)?.permissions();
        if permissions.mode() & 0o077 != 0 {
            file.set_permissions(fs::Permissions::from_mode(0o600))
                .map_err(|_| STORAGE)?;
        }
    }
    let db = Connection::open(path).map_err(|_| STORAGE)?;
    db.busy_timeout(Duration::from_secs(3))
        .map_err(|_| STORAGE)?;
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS jobs(
      id INTEGER PRIMARY KEY, platform TEXT NOT NULL, config TEXT, owner TEXT, nickname TEXT,
      verified INTEGER NOT NULL DEFAULT 0, state TEXT NOT NULL DEFAULT 'running',
      stage TEXT NOT NULL DEFAULT '正在启动', reads INTEGER NOT NULL DEFAULT 0,
      created INTEGER NOT NULL DEFAULT (unixepoch()));
      CREATE TABLE IF NOT EXISTS leads(
      job INTEGER NOT NULL, subject TEXT NOT NULL, name TEXT NOT NULL, comment TEXT NOT NULL,
      profile TEXT NOT NULL, source TEXT NOT NULL, comment_id TEXT NOT NULL, published TEXT,
      PRIMARY KEY(job,subject));
      CREATE INDEX IF NOT EXISTS by_platform ON jobs(platform,id);
      CREATE TABLE IF NOT EXISTS workspace_meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS platform_accounts(id TEXT PRIMARY KEY, platform TEXT NOT NULL,
        owner TEXT, nickname TEXT, remark TEXT NOT NULL DEFAULT '', cap INTEGER NOT NULL DEFAULT 200,
        position INTEGER NOT NULL DEFAULT 0, verified_at INTEGER NOT NULL DEFAULT 0,
        removed INTEGER NOT NULL DEFAULT 0);
      CREATE UNIQUE INDEX IF NOT EXISTS verified_platform_owner ON platform_accounts(platform,owner)
        WHERE owner IS NOT NULL AND removed=0;
      CREATE TABLE IF NOT EXISTS schedules(id TEXT PRIMARY KEY, content TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS schedule_runs(
        schedule_id TEXT NOT NULL, account_id TEXT NOT NULL, planned_at INTEGER NOT NULL,
        state TEXT NOT NULL, reason TEXT NOT NULL, job INTEGER,
        PRIMARY KEY(schedule_id,account_id,planned_at)
      );",
    )
    .map_err(|_| STORAGE)?;
    super::archive::migrate(&db)?;
    let mut stmt = db.prepare("PRAGMA table_info(jobs)").map_err(|_| STORAGE)?;
    let columns = stmt
        .query_map([], |row| row.get::<_, String>(1))
        .map_err(|_| STORAGE)?
        .collect::<Result<HashSet<_>, _>>()
        .map_err(|_| STORAGE)?;
    drop(stmt);
    for (name, ddl) in [
        ("diagnostic", "ALTER TABLE jobs ADD COLUMN diagnostic TEXT"),
        (
            "log_uploaded",
            "ALTER TABLE jobs ADD COLUMN log_uploaded INTEGER NOT NULL DEFAULT 0",
        ),
        (
            "log_retry",
            "ALTER TABLE jobs ADD COLUMN log_retry INTEGER NOT NULL DEFAULT 0",
        ),
        ("account_id", "ALTER TABLE jobs ADD COLUMN account_id TEXT"),
        (
            "acquisition_id",
            "ALTER TABLE jobs ADD COLUMN acquisition_id TEXT",
        ),
        ("attempt_id", "ALTER TABLE jobs ADD COLUMN attempt_id TEXT"),
        (
            "script_version",
            "ALTER TABLE jobs ADD COLUMN script_version INTEGER",
        ),
        (
            "schedule_id",
            "ALTER TABLE jobs ADD COLUMN schedule_id TEXT",
        ),
        (
            "deleted_at",
            "ALTER TABLE jobs ADD COLUMN deleted_at INTEGER",
        ),
        (
            "delete_retry",
            "ALTER TABLE jobs ADD COLUMN delete_retry INTEGER",
        ),
    ] {
        if !columns.contains(name) {
            db.execute_batch(ddl).map_err(|_| STORAGE)?;
        }
    }
    db.execute_batch(
        "CREATE INDEX IF NOT EXISTS by_account ON jobs(account_id,id);
        CREATE INDEX IF NOT EXISTS pending_interruptions ON jobs(log_retry,id)
        WHERE log_uploaded=0 AND config IS NOT NULL AND
         (state IN ('failed','stopped') OR (state='done' AND json_extract(diagnostic,'$.rule') IS NOT NULL));",
    )
    .map_err(|_| STORAGE)?;
    for platform in [Platform::Douyin, Platform::Kuaishou] {
        let key = platform.key();
        let legacy = format!("legacy-{key}");
        db.execute("INSERT OR IGNORE INTO platform_accounts(id,platform,owner,nickname,verified_at)
            SELECT ?1,platform,owner,nickname,created FROM jobs
            WHERE platform=?2 AND account_id IS NULL AND owner IS NOT NULL AND verified=1 ORDER BY id DESC LIMIT 1",
            params![legacy,key]).map_err(|_| STORAGE)?;
        let exists: bool = db
            .query_row(
                "SELECT count(*)>0 FROM platform_accounts WHERE id=?1",
                [&legacy],
                |r| r.get(0),
            )
            .map_err(|_| STORAGE)?;
        if exists {
            db.execute(
                "UPDATE jobs SET account_id=?1 WHERE platform=?2 AND account_id IS NULL",
                params![legacy, key],
            )
            .map_err(|_| STORAGE)?;
        }
    }
    Ok(db)
}

// Keep job identity and source fields that the history and archive use.
// A delete receipt is queued in the same SQLite write as the local tombstone.
pub(super) fn delete_task(db: &Connection, workers: &Workers, id: i64) -> Result<bool, String> {
    let active = workers.0.lock().map_err(|_| LOCK)?;
    if active.contains_key(&id) {
        return Err("请等待任务进程退出后再删除。".into());
    }
    db.execute(
        "UPDATE jobs SET deleted_at=unixepoch(),
          delete_retry=CASE WHEN acquisition_id IS NOT NULL AND attempt_id IS NOT NULL THEN 0 END,
          config=json_object('platform',platform,'mode',json_extract(config,'$.mode'),
           'source',json_extract(config,'$.source'),'target',json_extract(config,'$.target'),
           'channel','manual','keywords',json('[]'),'perVideo',1)
         WHERE id=? AND config IS NOT NULL AND state IN ('failed','stopped') AND deleted_at IS NULL",
        [id],
    )
    .map_err(|_| STORAGE)?;
    db.query_row(
        "SELECT delete_retry IS NOT NULL FROM jobs WHERE id=? AND deleted_at IS NOT NULL",
        [id],
        |row| row.get(0),
    )
    .optional()
    .map_err(|_| STORAGE)?
    .ok_or_else(|| "只能删除已中断或停止的获客任务。".into())
}

pub(super) fn sync_deletion(current: &Connected) -> Result<(), String> {
    let db = open(&current.store)?;
    let row = db
        .query_row(
            "SELECT id,acquisition_id,attempt_id FROM jobs
             WHERE deleted_at IS NOT NULL AND delete_retry<=unixepoch()
             ORDER BY delete_retry,id LIMIT 1",
            [],
            |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                ))
            },
        )
        .optional()
        .map_err(|_| STORAGE)?;
    let Some((id, acquisition, attempt)) = row else {
        return Ok(());
    };
    db.execute(
        "UPDATE jobs SET delete_retry=unixepoch()+30 WHERE id=?",
        [id],
    )
    .map_err(|_| STORAGE)?;
    let ack = session::send(
        &current.pipe,
        json!({"op":"delete_acquisition","acquisitionId":acquisition,"attemptId":attempt}),
    )?;
    if ack["deleted"].as_bool() != Some(true) {
        return Err("任务删除回执无效。".into());
    }
    db.execute("UPDATE jobs SET delete_retry=NULL WHERE id=?", [id])
        .map_err(|_| STORAGE)?;
    Ok(())
}

// Only send facts bound to a real server claim. Do not forward task inputs,
// usernames, local paths, browser output or arbitrary exception messages.
fn fallback_code(stage: &str) -> &'static str {
    match stage {
        s if s.starts_with("平台要求验证") => "PLATFORM_VERIFICATION_REQUIRED",
        s if s.starts_with("采集组件意外退出") => "WORKER_EXIT",
        "上次运行中断，已保留本地结果" => "PREVIOUS_EXIT",
        "采集组件启动失败" => "START_FAILED",
        "无法传递本次任务脚本" => "PIPE_FAILED",
        "已停止" => "STOP",
        "服务端脚本授权已到期" => "SCRIPT_EXPIRED",
        "任务超时" => "TIMEOUT",
        "页面响应超时，请重试" => "PAGE_TIMEOUT",
        "可用线索不足" => "INSUFFICIENT",
        _ => "HISTORY_UNKNOWN",
    }
}

// At most one bounded request per heartbeat. A negative or lost response leaves
// the row pending and gives later failures a turn. The server deduplicates by attempt.
pub(super) fn upload_interruption(current: &Connected) -> Result<(), String> {
    let db = open(&current.store)?;
    let row = db
        .query_row(
            "SELECT id,acquisition_id,attempt_id,reads,stage,diagnostic,state FROM jobs
         WHERE log_uploaded=0 AND config IS NOT NULL AND
         (state IN ('failed','stopped') OR (state='done' AND json_extract(diagnostic,'$.rule') IS NOT NULL))
         AND acquisition_id IS NOT NULL AND attempt_id IS NOT NULL AND log_retry<=unixepoch()
         ORDER BY log_retry,id LIMIT 1",
            [],
            |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, i64>(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, Option<String>>(5)?,
                    r.get::<_, String>(6)?,
                ))
            },
        )
        .optional()
        .map_err(|_| STORAGE)?;
    let Some((id, acquisition, attempt, reads, stage, raw, state)) = row else {
        return Ok(());
    };
    db.execute("UPDATE jobs SET log_retry=unixepoch()+30 WHERE id=?", [id])
        .map_err(|_| STORAGE)?;
    let (saved, verified) = counts(&db, id)?;
    let mut diagnostic = json!({"attemptId":attempt,"reads":reads,"saved":saved,"verified":verified,
        "backfill":raw.is_none(),"code":fallback_code(&stage)});
    if let Some(raw) = raw {
        let trace: Value = serde_json::from_str(&raw).map_err(|_| STORAGE)?;
        for key in ["code", "steps", "source", "rule", "inspection", "line"] {
            if let Some(value) = trace.get(key) {
                diagnostic[key] = value.clone();
            }
        }
    }
    if state == "done" {
        diagnostic["code"] = json!("VERIFICATION_RECOVERED");
    }
    let ack = session::send(
        &current.pipe,
        json!({"op":"interruption","acquisitionId":acquisition,"diagnostic":diagnostic}),
    )?;
    if ack["attemptId"].as_str() != Some(attempt.as_str()) {
        return Err("中断日志回执不匹配".into());
    }
    db.execute(
        "UPDATE jobs SET log_uploaded=1,log_retry=0 WHERE id=? AND attempt_id=?",
        params![id, attempt],
    )
    .map_err(|_| STORAGE)?;
    Ok(())
}

fn exclusive(store: &DraftStore, profile: &str) -> Result<fs::File, String> {
    let file = fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(store.0.join(format!("{profile}.lock")))
        .map_err(|_| STORAGE)?;
    file.try_lock().map_err(|_| BUSY)?;
    Ok(file)
}
fn reconcile(db: &Connection, account: &str) -> Result<(), String> {
    db.execute(
        "UPDATE jobs SET state='failed', stage='上次运行中断，已保留本地结果'
        WHERE account_id=? AND state IN ('running','stopping')",
        [account],
    )
    .map_err(|_| STORAGE)?;
    Ok(())
}
pub(super) fn reconcile_closed(
    db: &Connection,
    store: &DraftStore,
    workers: &Workers,
) -> Result<(), String> {
    let active = workers.0.lock().map_err(|_| LOCK)?;
    let mut stmt=db.prepare("SELECT DISTINCT account_id,platform FROM jobs WHERE state IN ('running','stopping') AND account_id IS NOT NULL").map_err(|_| STORAGE)?;
    let ids = stmt
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
        .map_err(|_| STORAGE)?;
    for row in ids {
        let (id, platform) = row.map_err(|_| STORAGE)?;
        if !active.values().any(|run| run.profile == id) {
            if let Ok(_file) = exclusive(
                store,
                id.strip_prefix("legacy-")
                    .filter(|key| *key == platform)
                    .unwrap_or(&id),
            ) {
                reconcile(db, &id)?;
            }
        }
    }
    Ok(())
}
pub fn runner(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .resource_dir()
        .map_err(|_| "无法定位应用资源")?
        .join("runner");
    if cfg!(debug_assertions) && !dir.join("worker.js").is_file() {
        return Ok(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../runner/dist"));
    }
    Ok(dir)
}
fn config(platform: Platform, draft: Option<Draft>) -> Result<Option<String>, String> {
    let Some(mut draft) = draft else {
        return Ok(None);
    };
    if draft.platform != platform || (draft.channel != Channel::Manual && draft.ai.is_none()) {
        return Err("请检查平台，生成回复需要启用 AI 筛选。".into());
    }
    draft.normalize()?;
    Ok(Some(
        serde_json::to_string(&draft).map_err(|_| "任务参数无效")?,
    ))
}

fn worker_command(node: PathBuf) -> Command {
    let mut command = Command::new(node);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    // V8 coverage can write the entire data: URL of a loaded script to disk.
    command
        .env_remove("NODE_OPTIONS")
        .env_remove("NODE_PATH")
        .env_remove("NODE_V8_COVERAGE")
        .env_remove("NODE_COMPILE_CACHE")
        .env("NODE_DISABLE_COMPILE_CACHE", "1")
        .env_remove("MINIMAX_API_KEY");
    command
}

pub(super) fn launch_authorized(
    app: &tauri::AppHandle,
    current: &Connected,
    workers: &Workers,
    account_id: &str,
    adding: bool,
    draft: Option<Draft>,
    schedule_id: Option<&str>,
) -> Result<i64, String> {
    let store = &current.store;
    let db = open(store)?;
    let (platform, owner): (String, Option<String>) = db
        .query_row(
            "SELECT platform,owner FROM platform_accounts WHERE id=? AND removed=0",
            [account_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(|_| STORAGE)?
        .ok_or("找不到该平台账号。")?;
    if account_id != format!("legacy-{platform}")
        && !(account_id.len() == 32 && account_id.bytes().all(|c| c.is_ascii_hexdigit()))
    {
        return Err(STORAGE.into());
    }
    let platform = match platform.as_str() {
        "douyin" => Platform::Douyin,
        "kuaishou" => Platform::Kuaishou,
        _ => return Err(STORAGE.into()),
    };
    if adding && (owner.is_some() || draft.is_some()) {
        return Err("账号状态已变化，请刷新后重试。".into());
    }
    let config = config(platform, draft)?;
    if config.is_some() && owner.is_none() {
        return Err("请先核验平台账号。".into());
    }
    let dir = runner(app)?;
    let mut active = workers.0.lock().map_err(|_| LOCK)?;
    if active.values().any(|run| run.profile == account_id) {
        return Err(BUSY.into());
    }
    let windows = super::workspace::read_settings(&db)?.windows as usize;
    if active.len() >= windows {
        return Err("浏览器窗口已达到上限。".into());
    }
    let lock_name = if account_id == format!("legacy-{}", platform.key()) {
        platform.key()
    } else {
        account_id
    };
    let guard = exclusive(store, lock_name)?;
    reconcile(&db, account_id)?;
    db.execute(
        "INSERT INTO jobs(platform,config,owner,account_id,schedule_id) VALUES(?,?,?,?,?)",
        params![platform.key(), config, owner, account_id, schedule_id],
    )
    .map_err(|_| STORAGE)?;
    let id = db.last_insert_rowid();
    let transport = current.pipe.clone();
    let collecting = config.is_some();
    let mut semantic = false;
    let operation = if let Some(raw) = &config {
        let draft: Draft = serde_json::from_str(raw).map_err(|_| STORAGE)?;
        semantic = draft.ai.is_some();
        json!({"op":"claim","job":id.to_string(),"platform":platform,"mode":draft.mode,"target":draft.target,"filter":if semantic{"semantic"}else if draft.keywords.is_empty(){"none"}else{"local_any"}})
    } else {
        json!({"op":"platform_login","platform":platform,"mode":if adding{"add"}else{"verify"}})
    };
    let sent = Instant::now();
    let grant = session::send(&transport, operation).and_then(|reply| {
        let deadline = lease_left(&reply, sent)?;
        let version = reply["scriptVersion"]
            .as_i64()
            .filter(|v| *v > 0)
            .ok_or("脚本版本无效。")?;
        if semantic && version < 4 {
            return Err("AI 筛选需要 v4 或更新的脚本。".into());
        }
        if !reply["scripts"].is_object() {
            return Err("服务端未下发本次任务脚本。".into());
        }
        db.execute(
            "UPDATE jobs SET acquisition_id=?,attempt_id=?,script_version=? WHERE id=?",
            params![
                reply["acquisitionId"].as_str(),
                reply["attemptId"].as_str(),
                version,
                id
            ],
        )
        .map_err(|_| STORAGE)?;
        Ok((reply, Instant::now() + Duration::from_millis(deadline)))
    });
    let grant = match grant {
        Ok(grant) => grant,
        Err(error) => {
            if collecting {
                let _ = session::send(
                    &transport,
                    json!({"op":"finish","job":id.to_string(),"platform":platform,"state":"failed","clean":true}),
                );
            }
            db.execute(
                "UPDATE jobs SET state='failed',stage='领取服务端脚本失败' WHERE id=?",
                [id],
            )
            .map_err(|_| STORAGE)?;
            return Err(error);
        }
    };

    let child = worker_command(dir.join(if cfg!(windows) { "node.exe" } else { "node" }))
        .arg(dir.join("worker.js"))
        .arg(&store.0)
        .arg(id.to_string())
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn();
    let Ok(mut child) = child else {
        if collecting {
            let _ = session::send(
                &transport,
                json!({"op":"finish","job":id.to_string(),"platform":platform,"state":"failed","clean":true}),
            );
        }
        db.execute(
            "UPDATE jobs SET state='failed',stage='采集组件启动失败' WHERE id=?",
            [id],
        )
        .map_err(|_| STORAGE)?;
        return Err("无法启动采集组件，请检查安装包。".into());
    };
    let mut input = child.stdin.take().ok_or(LOCK)?;
    let account_lease = (!collecting).then(|| {
        json!({
            "op":"account_lease", "ticket":grant.0["ticket"], "sha256":grant.0["scripts"]["sha256"]
        })
    });
    {
        let (mut grant, deadline) = grant;
        let scripts = grant["scripts"].take();
        let frame = json!({"op":if collecting{"start"}else{"authorize"},"scriptVersion":grant["scriptVersion"],
            "scripts":scripts,"adding":adding,"leaseMs":deadline.saturating_duration_since(Instant::now()).as_millis() as u64});
        let mut payload = serde_json::to_vec(&frame).map_err(|_| LOCK)?;
        payload.push(b'\n');
        if payload.len() > 2 * 1024 * 1024 || input.write_all(&payload).is_err() {
            drop(input);
            let _ = child.wait();
            if collecting {
                let _ = session::send(
                    &transport,
                    json!({"op":"finish","job":id.to_string(),"platform":platform,"state":"failed","clean":true}),
                );
            }
            db.execute(
                "UPDATE jobs SET state='failed',stage='无法传递本次任务脚本' WHERE id=?",
                [id],
            )
            .map_err(|_| STORAGE)?;
            return Err("无法传递本次任务脚本。".into());
        }
    }
    active.insert(
        id,
        Active {
            platform,
            profile: account_id.to_owned(),
            input,
            account_lease,
            cancelled: false,
        },
    );
    let pool = workers.0.clone();
    std::thread::spawn(move || {
        let clean = child.wait().is_ok_and(|s| s.success());
        if let Ok(mut active) = pool.lock() {
            let result=db.execute("UPDATE jobs SET
              stage=CASE WHEN state='stopping' AND ?1 THEN '已停止' ELSE '采集组件意外退出，请重试' END,
              state=CASE WHEN state='stopping' AND ?1 THEN 'stopped' ELSE 'failed' END
              WHERE id=?2 AND state IN ('running','stopping')",params![clean,id]);
            if result.is_err() {
                eprintln!("job {id}: could not finalize status");
            }
            if collecting {
                let cancelled = active.get(&id).is_some_and(|a| a.cancelled);
                let state: Result<String, _> =
                    db.query_row("SELECT state FROM jobs WHERE id=?", [id], |r| r.get(0));
                let sent=counts(&db,id).and_then(|(saved,verified)|session::send(&transport,json!({"op":"finish","job":id.to_string(),"platform":platform,"clean":clean,"saved":saved,"verified":verified,"state":state.unwrap_or_default(),"cancel":cancelled})).map(|_|()));
                if sent.is_err() {
                    eprintln!("job {id}: remote completion not confirmed");
                }
            }
            drop(guard);
            active.remove(&id);
        }
    });
    Ok(id)
}

#[tauri::command]
pub async fn stop(
    account: State<'_, Account>,
    session_id: String,
    workers: State<'_, Workers>,
    id: i64,
) -> Result<(), String> {
    account.access(&session_id, |current| {
        let mut active = workers.0.lock().map_err(|_| LOCK)?;
        let run = active.get_mut(&id).ok_or("任务已结束")?;
        let db = open(&current.store)?;
        db.execute(
            "UPDATE jobs SET state='stopping',stage='正在停止' WHERE id=? AND state='running'",
            [id],
        )
        .map_err(|_| STORAGE)?;
        run.cancelled = true;
        run.input
            .write_all(b"stop\n")
            .map_err(|_| "正在核对停止结果".into())
    })
}

pub(super) fn is_active(workers: &Workers, account_id: &str) -> bool {
    workers
        .0
        .lock()
        .is_ok_and(|active| active.values().any(|run| run.profile == account_id))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Mode;

    #[test]
    fn worker_disables_inherited_node_disk_output() {
        use std::ffi::OsStr;
        let command = worker_command(PathBuf::from("node"));
        let env: HashMap<_, _> = command.get_envs().collect();
        assert_eq!(env.get(OsStr::new("NODE_V8_COVERAGE")), Some(&None));
        assert_eq!(env.get(OsStr::new("NODE_COMPILE_CACHE")), Some(&None));
        assert_eq!(
            env.get(OsStr::new("NODE_DISABLE_COMPILE_CACHE")),
            Some(&Some(OsStr::new("1")))
        );
    }

    #[test]
    fn launch_boundary_rejects_mismatched_platform_and_sending() {
        let draft = |channel| Draft {
            platform: Platform::Douyin,
            mode: Mode::Keyword,
            source: " 小户型装修 ".into(),
            keywords: vec![],
            target: 3,
            channel,
            per_video: 1,
            ai: None,
        };
        assert!(config(Platform::Kuaishou, Some(draft(Channel::Manual))).is_err());
        assert!(config(Platform::Douyin, Some(draft(Channel::PrivateMessage))).is_err());
        assert!(config(Platform::Douyin, Some(draft(Channel::CommentReply))).is_err());
        let raw = config(Platform::Douyin, Some(draft(Channel::Manual)))
            .unwrap()
            .unwrap();
        let actual: Draft = serde_json::from_str(&raw).unwrap();
        assert_eq!(actual.target, 3);
        assert_eq!(actual.source, "小户型装修");
    }
}
