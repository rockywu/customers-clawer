pub mod preview;
pub(super) mod browse;
pub(super) mod inbox;
use super::{
    platform_accounts,
    session::{self, Account, Connected},
    Draft, DraftStore, Platform,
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
    preview: Option<Arc<Mutex<preview::Frame>>>,
    browse: Option<browse::Candidate>,
    account_lease: Option<Value>,
    cancelled: bool,
    stopping: bool,
    workflow: bool,
}
#[derive(Default)]
pub struct Workers(Arc<Mutex<HashMap<i64, Active>>>, pub(super) inbox::Listeners);
pub(super) fn scalar<T: rusqlite::types::FromSql>(
    db: &Connection, sql: &str, params: impl rusqlite::Params,
) -> rusqlite::Result<T> {
    db.query_row(sql, params, |row| row.get(0))
}

fn counts(db: &Connection, id: i64) -> Result<(i64, bool), String> {
    let saved = scalar(db, "SELECT count(*) FROM leads WHERE job=?", [id])
        .map_err(|_| STORAGE)?;
    let verified = scalar(db, "SELECT verified FROM jobs WHERE id=?", [id])
        .map_err(|_| STORAGE)?;
    Ok((saved, verified))
}

const LOST_STAGE: &str = "任务续期未获确认，已停止";

pub(super) fn confirm_renewal_stop(db: &Connection, account: &str, paused: bool) -> rusqlite::Result<()> {
    db.execute("UPDATE jobs SET renewal_stop=CASE WHEN ?2 THEN 2 ELSE 0 END,
        stage=CASE WHEN ?2 AND state='stopped' AND stage=?3 THEN ?4 ELSE stage END
        WHERE account_id=?1 AND renewal_stop=1", params![account,paused,LOST_STAGE,platform_accounts::PAUSED])?;
    Ok(())
}

fn record_renewal_stop(db: &Connection, id: i64, account: &str) -> Result<(), String> {
    let tx = db.unchecked_transaction().map_err(|_| STORAGE)?;
    tx.execute("UPDATE jobs SET renewal_stop=1 WHERE id=? AND renewal_stop=0
        AND (state='running' OR (state='stopped' AND stage=?))", params![id,LOST_STAGE]).map_err(|_| STORAGE)?;
    if platform_accounts::read(&tx, account)?.is_some_and(|policy| policy.paused) {
        confirm_renewal_stop(&tx, account, true).map_err(|_| STORAGE)?;
    }
    tx.commit().map_err(|_| STORAGE.into())
}

fn apply_renewal_stop_stage(db: &Connection, id: i64) -> rusqlite::Result<usize> {
    db.execute("UPDATE jobs SET stage=?1 WHERE id=?2 AND state='stopped' AND stage=?3 AND renewal_stop=2",
        params![platform_accounts::PAUSED,id,LOST_STAGE])
}
impl Workers {
    pub fn idle(&self) -> bool {
        self.0.lock().is_ok_and(|active| active.is_empty()) && self.1.idle()
    }
    pub fn interrupt(&self) {
        if let Ok(mut active) = self.0.lock() {
            for run in active.values_mut() {
                let _ = run.input.write_all(b"stop\n");
            }
        }
    }
    // Keep the existing worker deadline. Only a verified renewal can wake it.
    pub fn hold_for_network(&self) {
        if let Ok(mut active) = self.0.lock() {
            for run in active.values_mut().filter(|run| !run.stopping) {
                let _ = run.input.write_all(b"lease-wait\n");
            }
        }
    }
    pub fn heartbeat(&self, current: &Connected, db: Option<&Connection>) {
        if let Ok(mut active) = self.0.lock() {
            for (id, run) in active.iter_mut() {
                if run.stopping {
                    continue;
                }
                let sent = Instant::now();
                let result = if let Some(lease) = &run.account_lease {
                    session::send(&current.pipe, lease.clone())
                } else {
                    db.ok_or_else(|| STORAGE.to_owned())
                    .and_then(|db| counts(db,*id))
                    .and_then(|(saved,verified)|session::send(&current.pipe,json!({"op":"progress","job":id.to_string(),"platform":run.platform,"saved":saved,"verified":verified})))
                };
                if let Err(reason) = &result {
                    if reason == session::UNAVAILABLE || reason == STORAGE {
                        let command: &[u8] = if reason == STORAGE { b"storage-wait\n" } else { b"lease-wait\n" };
                        if run.input.write_all(command).is_ok() { continue; }
                    }
                }
                let stop_pending = result.as_ref().is_ok_and(|reply| reply["stopPending"].as_bool() == Some(true));
                if stop_pending || result.and_then(|reply| write_lease(&mut run.input, &reply, sent)).is_err() {
                    let _ = run.input.write_all(b"lease-lost\n");
                    run.stopping = true;
                    if stop_pending {
                        if let Some(db) = db {
                            let _ = record_renewal_stop(db, *id, &run.profile);
                        }
                    }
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
pub(super) const BUSY: &str = "该平台已有任务或授权正在运行。";
const LOCK: &str = "执行状态异常，请重启软件。";

impl Platform {
    pub(super) fn key(self) -> &'static str {
        match self {
            Self::Douyin => "douyin",
            Self::Kuaishou => "kuaishou",
            Self::Xhs => "xhs",
        }
    }
}
// Table and column definitions are fixed application constants, never task input.
pub(super) fn add_columns(
    db: &Connection,
    table: &'static str,
    columns: &[(&'static str, &'static str)],
) -> rusqlite::Result<()> {
    let existing = db.prepare(&format!("PRAGMA table_info({table})"))?
        .query_map([], |row| row.get::<_, String>(1))?
        .collect::<Result<HashSet<_>, _>>()?;
    for &(name, kind) in columns {
        if !existing.contains(name) {
            db.execute_batch(&format!("ALTER TABLE {table} ADD COLUMN {name} {kind}"))?;
        }
    }
    Ok(())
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
    super::keywords::migrate(&db)?;
    platform_accounts::migrate(&db)?;
    add_columns(&db, "jobs", &[
        ("diagnostic", "TEXT"),
        ("log_uploaded", "INTEGER NOT NULL DEFAULT 0"),
        ("log_retry", "INTEGER NOT NULL DEFAULT 0"),
        ("account_id", "TEXT"),
        ("acquisition_id", "TEXT"),
        ("attempt_id", "TEXT"),
        ("script_version", "INTEGER"),
        ("schedule_id", "TEXT"),
        ("deleted_at", "INTEGER"),
        ("delete_retry", "INTEGER"),
        ("workflow_sha", "TEXT"),
        ("workflow_revision", "TEXT"),
        ("worker_pid", "INTEGER"),
        ("exit_clean", "INTEGER"),
        ("exit_sync", "TEXT"),
        ("renewal_stop", "INTEGER NOT NULL DEFAULT 0"),
        ("verification_seen", "INTEGER NOT NULL DEFAULT 0"),
        ("keyword_stats_ack", "TEXT"),
        ("keyword_stats_final", "INTEGER NOT NULL DEFAULT 1"),
        ("keyword_stats_retry", "INTEGER NOT NULL DEFAULT 0"),
        ("exit_retry", "INTEGER NOT NULL DEFAULT 0"),
        ("root_job", "INTEGER"),
        ("claim_request", "TEXT"),
        ("claim_nonce", "TEXT"),
        ("worker_exited", "INTEGER NOT NULL DEFAULT 0"),
        ("workflow_steps", "INTEGER NOT NULL DEFAULT 0"),
        ("workflow_ms", "INTEGER NOT NULL DEFAULT 0"),
        ("skipped", "INTEGER NOT NULL DEFAULT 0"),
        ("skip_reason", "TEXT"),
        ("ai_wait", "TEXT"),
        ("comment_days", "INTEGER"),
        ("comment_regions", "TEXT"),
        ("video_ids", "TEXT"),
        ("search_progress", "TEXT"),
        ("search_cache", "TEXT"),
        ("requested_target", "INTEGER"),
        ("auto_search", "INTEGER"),
        ("workflow_node", "TEXT"),
    ]).map_err(|_| STORAGE)?;
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS workflow_ai(
           job INTEGER NOT NULL,fingerprint TEXT NOT NULL,request_id TEXT NOT NULL,result TEXT,
           PRIMARY KEY(job,fingerprint));
        CREATE INDEX IF NOT EXISTS by_account ON jobs(account_id,id);
        CREATE INDEX IF NOT EXISTS pending_interruptions ON jobs(log_retry,id)
        WHERE log_uploaded=0 AND config IS NOT NULL AND
         (state IN ('failed','stopped') OR (state='done' AND json_extract(diagnostic,'$.rule') IS NOT NULL));",
    )
    .map_err(|_| STORAGE)?;
    add_columns(&db, "workflow_ai", &[("probe", "TEXT")]).map_err(|_| STORAGE)?;
    for platform in [Platform::Douyin, Platform::Kuaishou] {
        let key = platform.key();
        let legacy = format!("legacy-{key}");
        let tx = db.unchecked_transaction().map_err(|_| STORAGE)?;
        let original = tx.query_row("SELECT owner,nickname,created FROM jobs
            WHERE platform=? AND account_id IS NULL AND owner IS NOT NULL AND verified=1 ORDER BY id DESC LIMIT 1",
            [key], |r| Ok((r.get::<_,String>(0)?,r.get::<_,Option<String>>(1)?,r.get::<_,i64>(2)?)))
            .optional().map_err(|_| STORAGE)?;
        if let Some((owner,nickname,created)) = original {
            tx.execute("INSERT OR IGNORE INTO platform_accounts(id,platform,owner,nickname,verified_at) VALUES(?,?,?,?,?)",
                params![legacy,key,owner,nickname,created]).map_err(|_| STORAGE)?;
        }
        let exists: bool = scalar(&tx, "SELECT count(*)>0 FROM platform_accounts WHERE id=?1", [&legacy])
            .map_err(|_| STORAGE)?;
        if exists {
            tx.execute(
                "UPDATE jobs SET account_id=?1 WHERE platform=?2 AND account_id IS NULL",
                params![legacy, key],
            )
            .map_err(|_| STORAGE)?;
        }
        tx.commit().map_err(|_| STORAGE)?;
    }
    db.execute_batch(include_str!("../../runner/inbox-schema.sql"))
        .map_err(|_| STORAGE)?;
    Ok(db)
}

// Keep job identity and source fields used by the history and archive.
fn tombstone(db: &Connection, id: i64, queue_sync: bool) -> Result<(), String> {
    let changed = db.execute(
        "UPDATE jobs SET deleted_at=unixepoch(),
          delete_retry=CASE WHEN ?2 AND acquisition_id IS NOT NULL AND attempt_id IS NOT NULL THEN 0 END,
          workflow_steps=0,workflow_ms=0,workflow_node=NULL,ai_wait=NULL,claim_nonce=NULL,claim_request=NULL,
          requested_target=NULL,auto_search=NULL,search_progress=NULL,search_cache=NULL,
          config=json_object('platform',platform,'mode',json_extract(config,'$.mode'),
           'source',json_extract(config,'$.source'),'target',json_extract(config,'$.target'),
           'channel','manual','keywords',json('[]'),'perVideo',1)
         WHERE id=?1 AND config IS NOT NULL AND state IN ('failed','stopped') AND deleted_at IS NULL
         AND coalesce(exit_sync,'')!='pending'",
        params![id, queue_sync],
    ).map_err(|_| STORAGE)?;
    if changed > 0 {
        db.execute("DELETE FROM workflow_ai WHERE job=?", [id])
            .map_err(|_| STORAGE)?;
        db.execute("UPDATE leads SET workflow_pending=0 WHERE job=?", [id])
            .map_err(|_| STORAGE)?;
    }
    Ok(())
}

// A delete receipt is queued in the same SQLite transaction as the local tombstone.
pub(super) fn delete_task(db: &Connection, workers: &Workers, id: i64) -> Result<bool, String> {
    let active = workers.0.lock().map_err(|_| LOCK)?;
    if active.contains_key(&id) {
        return Err("请等待任务进程退出后再删除。".into());
    }
    let tx = db.unchecked_transaction().map_err(|_| STORAGE)?;
    tombstone(&tx, id, true)?;
    let pending = scalar(&tx, "SELECT delete_retry IS NOT NULL FROM jobs WHERE id=? AND deleted_at IS NOT NULL", [id])
        .optional()
        .map_err(|_| STORAGE)?
        .ok_or("只能删除已中断或停止的获客任务。")?;
    tx.commit().map_err(|_| STORAGE)?;
    Ok(pending)
}

pub(super) fn sync_deletion(current: &Connected, db: &Connection) -> Result<(), String> {
    let row: Option<(i64, String, String)> = db
        .query_row(
            "SELECT id,acquisition_id,attempt_id FROM jobs
             WHERE deleted_at IS NOT NULL AND delete_retry<=unixepoch()
             ORDER BY delete_retry,id LIMIT 1",
            [],
            |row| row.try_into(),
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
        "服务端脚本授权已到期" | "任务授权已到期或剩余时间不足，已保留进度" => "SCRIPT_EXPIRED",
        "任务超时" | "任务剩余时间不足，已保留进度" => "TIMEOUT",
        "Chrome 窗口已关闭或连接已断开，已保留进度" => "CLOSED",
        "本机任务记录无法写入，已停止操作" => "STORAGE",
        LOST_STAGE => "LEASE_LOST",
        "页面响应超时，请重试" => "PAGE_TIMEOUT",
        "可用线索不足" => "INSUFFICIENT",
        _ => "HISTORY_UNKNOWN",
    }
}

// At most one bounded request per heartbeat. A negative or lost response leaves
// the row pending and gives later failures a turn. The server deduplicates by attempt.
pub(super) fn upload_interruption(current: &Connected, db: &Connection) -> Result<(), String> {
    let row: Option<(i64, String, String, i64, String, Option<String>, String)> = db
        .query_row(
            "SELECT id,acquisition_id,attempt_id,reads,stage,diagnostic,state FROM jobs
         WHERE log_uploaded=0 AND config IS NOT NULL AND
         (state IN ('failed','stopped') OR (state='done' AND json_extract(diagnostic,'$.rule') IS NOT NULL))
         AND acquisition_id IS NOT NULL AND attempt_id IS NOT NULL AND log_retry<=unixepoch()
         ORDER BY log_retry,id LIMIT 1",
            [],
            |row| row.try_into(),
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

fn exclusive(store: &DraftStore, platform: &str, account: &str) -> Result<fs::File, String> {
    let profile = account.strip_prefix("legacy-").filter(|v| *v == platform).unwrap_or(account);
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
// An interrupted local draft has no resumable online attempt. Keep the
// collected lead for archiving without inventing a draft or a delivery.
fn finish_local_draft(db: &Connection, id: i64) -> Result<(), String> {
    db.execute(
        "UPDATE leads SET workflow_pending=0 WHERE job=? AND workflow_pending=1",
        [id],
    )
    .map_err(|_| STORAGE)?;
    Ok(())
}

#[cfg(unix)]
fn process_gone(pid: u32) -> bool {
    pid > 0 && Command::new("/bin/ps").args(["-p",&pid.to_string(),"-o","pid="])
        .output().is_ok_and(|out| out.status.code()==Some(1) &&
            out.stdout.iter().all(u8::is_ascii_whitespace) && out.stderr.is_empty())
}

// macOS Chrome can leave a dangling <hostname>-<pid> link after a crash.
// Only Chrome may reclaim it. Never unlink the profile's singleton files.
#[cfg(target_os = "macos")]
fn stale_chrome_lock(lock: &std::path::Path) -> bool {
    let Ok(target) = fs::read_link(lock) else { return false };
    let Some((host, raw)) = target.to_str().and_then(|s| s.rsplit_once('-')) else { return false };
    let Ok(pid) = raw.parse::<u32>() else { return false };
    if host.is_empty() || raw != pid.to_string() || !(1..=99999).contains(&pid) {
        return false;
    }
    let Ok(local) = Command::new("/bin/hostname").output() else { return false };
    local.status.success() && local.stderr.is_empty()
        && local.stdout == format!("{host}\n").as_bytes()
        && process_gone(pid)
        && fs::read_link(lock).is_ok_and(|current| current == target)
}

// The account file lock belongs to the desktop process. After a crash the
// worker may outlive it. Do not release a profile while Chrome still owns it.
fn profile_released(store: &DraftStore, platform: &str, account: &str, pid: Option<u32>) -> bool {
    if !matches!(platform, "douyin" | "kuaishou" | "xhs") { return false; }
    let mut path = store.0.join("profiles").join(platform);
    if account != format!("legacy-{platform}") {
        if account.len()!=32 || !account.bytes().all(|c| c.is_ascii_hexdigit()) { return false; }
        path.push(account);
    }
    let lock = path.join("SingletonLock");
    match fs::symlink_metadata(&lock) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        #[cfg(target_os = "macos")]
        Ok(meta) if meta.is_symlink() && stale_chrome_lock(&lock) => {}
        _ => return false,
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        match fs::OpenOptions::new().read(true).write(true).share_mode(0).open(path.join("lockfile")) {
            Ok(_) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(_) => return false,
        }
    }
    let Some(pid) = pid else { return true; };
    #[cfg(unix)]
    {
        process_gone(pid)
    }
    #[cfg(not(unix))]
    {
        let _ = pid;
        // No portable proof after host loss. Never infer exit from a missing handle.
        false
    }
}

fn record_exit_receipt(db: &Connection, id: i64, attempt: &str, reply: &Value) -> Result<(),String> {
    let state=reply["exitState"].as_str().ok_or(STORAGE)?;
    if reply["attemptId"].as_str()!=Some(attempt) ||
        !matches!(state,"interrupted"|"cancelled"|"failed"|"completed") {
        return Err("停止回执与本次执行不符".into());
    }
    db.execute("UPDATE jobs SET exit_sync=?,exit_retry=0
        WHERE id=? AND attempt_id=? AND exit_sync='pending' AND worker_exited=1
        AND state IN ('done','failed','stopped') AND deleted_at IS NULL",
        params![state,id,attempt]).map_err(|_|STORAGE)?;
    Ok(())
}

// One bounded reconciliation per heartbeat. Old tasks without a recorded
// execution boundary are never bulk-marked as exited.
pub(super) fn sync_exit(current: &Connected, workers: &Workers, db: &Connection) -> Result<(), String> {
    reconcile_closed(db,&current.store,workers)?;
    let row: Option<(i64, String, String, String, String, Option<u32>, bool)> = db.query_row("SELECT id,account_id,platform,acquisition_id,attempt_id,worker_pid,worker_exited
        FROM jobs WHERE exit_sync='pending' AND exit_retry<=unixepoch()
        AND state IN ('done','failed','stopped') AND deleted_at IS NULL
        ORDER BY exit_retry,id LIMIT 1", [], |row| row.try_into())
        .optional().map_err(|_|STORAGE)?;
    let Some((id,account,platform,acquisition,attempt,pid,exited))=row else { return Ok(()) };
    let active=workers.0.lock().map_err(|_|LOCK)?;
    if active.contains_key(&id) { return Ok(()); }
    if db.execute("UPDATE jobs SET exit_retry=unixepoch()+15
        WHERE id=? AND attempt_id=? AND exit_sync='pending' AND exit_retry<=unixepoch()
        AND state IN ('done','failed','stopped') AND deleted_at IS NULL",params![id,attempt])
        .map_err(|_|STORAGE)?!=1 { return Ok(()); }
    let Ok(_guard) = exclusive(&current.store, &platform, &account) else { return Ok(()) };
    if (!exited && pid.is_none()) ||
        !profile_released(&current.store,&platform,&account,if exited {None} else {pid}) {
        return Ok(());
    }
    if !exited {
        db.execute("UPDATE jobs SET worker_exited=1,ai_wait=NULL
          WHERE id=? AND attempt_id=? AND exit_sync='pending' AND state IN ('done','failed','stopped')",
          params![id,attempt]).map_err(|_|STORAGE)?;
    }
    drop(active);
    let reply=session::send(&current.pipe,json!({"op":"reconcile_stop","acquisitionId":acquisition,"attemptId":attempt}))?;
    if !reply["exitState"].is_null() {
        record_exit_receipt(&db,id,&attempt,&reply)?;
    }
    Ok(())
}

fn reconcile(db: &Connection, account: &str) -> Result<(), String> {
    let mut local = db.prepare("SELECT id FROM jobs WHERE account_id=? AND state IN ('running','stopping') AND workflow_revision LIKE 'local:%'")
        .map_err(|_| STORAGE)?;
    for row in local
        .query_map([account], |r| r.get(0))
        .map_err(|_| STORAGE)?
    {
        finish_local_draft(db, row.map_err(|_| STORAGE)?)?;
    }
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
            if let Ok(_file) = exclusive(store, &platform, &id) {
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
pub(super) fn read_regions(data: Option<String>) -> Result<Vec<String>, String> {
    match data {
        Some(raw) => serde_json::from_str(&raw).map_err(|_| STORAGE.into()),
        None => Ok(Vec::new()),
    }
}

fn config(platform: Platform, draft: Option<Draft>) -> Result<Option<String>, String> {
    let Some(mut draft) = draft else {
        return Ok(None);
    };
    if draft.platform != platform {
        return Err("请检查任务平台与账号是否一致。".into());
    }
    draft.normalize()?;
    if draft.source.is_empty() {
        return Err("请先确认搜索词，再启动任务。".into());
    }
    // Older desktops strictly decode config. Store the range in its own job column.
    draft.comment_days = None;
    draft.comment_regions.clear();
    Ok(Some(
        serde_json::to_string(&draft).map_err(|_| "任务参数无效")?,
    ))
}

pub(super) fn worker_command(node: PathBuf) -> Command {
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
    launch(
        app,
        current,
        workers,
        account_id,
        adding,
        draft,
        schedule_id,
        None,
        None,
    )
}

struct Restart {
    id: i64,
    acquisition: String,
    attempt: String,
    sha: String,
    root: i64,
    replace: bool,
}

#[derive(Debug, PartialEq)]
enum RestartMode {
    Resume,
    ConfirmChange,
    Replace,
}

// A changed release always requires confirmation of that exact revision.
fn restart_mode(
    previous: &str,
    current: &str,
    confirmed: Option<&str>,
) -> Result<RestartMode, String> {
    if previous == current {
        if confirmed.is_some() {
            return Err("服务端已切回原脚本，请重新点击继续任务。".into());
        }
        Ok(RestartMode::Resume)
    } else if confirmed == Some(current) {
        Ok(RestartMode::Replace)
    } else {
        Ok(RestartMode::ConfirmChange)
    }
}

pub(super) fn restart(
    app: &tauri::AppHandle,
    current: &Connected,
    workers: &Workers,
    id: i64,
    confirmed: Option<&str>,
) -> Result<Value, String> {
    let db = open(&current.store)?;
    let (account, config, acquisition, attempt, previous, root, comment_days, comment_regions): (
        String,
        String,
        String,
        String,
        String,
        i64,
        Option<u8>,
        Option<String>,
    ) = db
        .query_row(
            "SELECT account_id,config,acquisition_id,attempt_id,workflow_sha,coalesce(root_job,id),comment_days,comment_regions
             FROM jobs WHERE id=? AND deleted_at IS NULL AND state IN ('failed','stopped')
             AND worker_exited=1 AND (exit_sync IS NULL OR exit_sync='interrupted') AND workflow_sha IS NOT NULL AND schedule_id IS NULL
             AND workflow_revision NOT LIKE 'local:%'",
            [id],
            |row| row.try_into(),
        )
        .optional()
        .map_err(|_| STORAGE)?
        .ok_or("该任务还不能继续，请先核对停止状态。")?;
    let mut draft: Draft = serde_json::from_str(&config).map_err(|_| STORAGE)?;
    draft.comment_days = comment_days;
    draft.comment_regions = read_regions(comment_regions)?;
    draft.normalize()?;
    if draft
        .ai
        .as_ref()
        .ok_or("请克隆旧任务并补充客户描述。")?
        .send
    {
        return Err("该任务包含自动发送，请先核对已发送记录和草稿。".into());
    }
    let metadata = session::send(
        &current.pipe,
        json!({"op":"workflow_version","platform":draft.platform,"mode":draft.mode}),
    )?;
    let sha = metadata["workflowSha"]
        .as_str()
        .filter(|sha| sha.len() == 64)
        .ok_or("当前没有可领取的 JSON 脚本。")?;
    let mode = restart_mode(&previous, sha, confirmed)?;
    if mode != RestartMode::Resume {
        let pending: bool = scalar(&db, "SELECT EXISTS(SELECT 1 FROM leads WHERE job=? AND workflow_pending=1)", [id]).map_err(|_|STORAGE)?;
        if pending {
            return Err("有未完成的原版草稿，不能换版丢弃。请先核对原任务。".into());
        }
        let (saved, _) = counts(&db, id)?;
        draft.target = draft.target.saturating_sub(saved as u16);
        if draft.target == 0 {
            return Err("已达到目标人数，脚本已变更，无法继续原版的未完成步骤。".into());
        }
        if mode == RestartMode::ConfirmChange {
            return Ok(json!({"replacement":sha, "remaining":draft.target}));
        }
    }
    let job = launch(
        app,
        current,
        workers,
        &account,
        false,
        Some(draft),
        None,
        Some(Restart {
            id,
            acquisition,
            attempt,
            sha: sha.into(),
            root,
            replace: mode == RestartMode::Replace,
        }),
        None,
    )?;
    Ok(json!({"tasks":[job],"failures":[]}))
}

// Local preparation uses the publisher CLI. The worker still authenticates the
// exact bytes before launching a browser. Release builds have no local loader.
#[cfg(debug_assertions)]
fn local_workflow(draft: Option<&Draft>, scheduled: bool) -> Result<Option<Value>, String> {
    let Some(task) = draft else { return Ok(None) };
    let all = std::env::args_os().any(|arg| arg == "--local-workflows");
    if !all
        && (scheduled
            || task.platform != Platform::Douyin
            || task.mode != super::Mode::Keyword
            || !std::env::args_os().any(|arg| arg == "--local-keyword"))
    {
        return Ok(None);
    }
    if task.ai.as_ref().is_some_and(|ai| ai.send) {
        return Err("本地 JSON 调试只支持采集和草稿，请关闭自动发送。".into());
    }
    let platform = task.platform.key();
    let mode = match task.mode {
        super::Mode::Keyword => "keyword",
        super::Mode::Peer => "peer",
        super::Mode::Live => "live",
    };
    let entry = format!("{platform}.{mode}");
    let (definition, signed, prepare) = if all {
        (
            format!("../../../docs/workflow/entries/{platform}/{mode}.json"),
            format!("target/debug/workflows/{entry}.signed.json"),
            "本地场景脚本缺失或已修改，请在 apps/app 运行 pnpm workflows:prepare。",
        )
    } else {
        (
            "../../../docs/workflow/examples/抖音关键词获客V2.json".into(),
            "target/debug/keyword.signed.json".into(),
            "本地关键词脚本缺失或已修改，请在 apps/app 运行 pnpm keyword:prepare。",
        )
    };
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let read = |path: &str, limit: u64| {
        use std::io::Read;
        let mut text = String::new();
        fs::File::open(root.join(path))
            .map_err(|_| prepare)?
            .take(limit + 1)
            .read_to_string(&mut text)
            .map_err(|_| prepare)?;
        if text.len() as u64 > limit {
            return Err(prepare);
        }
        Ok(text)
    };
    let source = read(&definition, 512 * 1024)?;
    let package: Value =
        serde_json::from_str(&read(&signed, 2 * 1024 * 1024)?).map_err(|_| prepare)?;
    if package["source"] != source
        || package["entry"] != entry
        || package["engine"] != 2
        || !package["revision"].is_string()
        || !package["sha256"].as_str().is_some_and(|s| s.len() == 64)
    {
        return Err(prepare.into());
    }
    Ok(Some(package))
}

pub(super) fn browse_account(
    app: &tauri::AppHandle, current: &Connected, workers: &Workers,
    account: &str, request: browse::Browse,
) -> Result<i64, String> {
    launch(app, current, workers, account, false, None, None, None, Some(request))
}

fn launch(
    app: &tauri::AppHandle,
    current: &Connected,
    workers: &Workers,
    account_id: &str,
    adding: bool,
    mut draft: Option<Draft>,
    schedule_id: Option<&str>,
    restart: Option<Restart>,
    browse: Option<browse::Browse>,
) -> Result<i64, String> {
    let store = &current.store;
    let db = open(store)?;
    let (platform, owner): (String, Option<String>) = db
        .query_row(
            "SELECT platform,owner FROM platform_accounts WHERE id=? AND removed=0",
            [account_id],
            |row| row.try_into(),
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
        "xhs" => Platform::Xhs,
        _ => return Err(STORAGE.into()),
    };
    if platform == Platform::Xhs && !current.xhs_peer {
        return Err("当前生效脚本尚不支持小红书同行主页。".into());
    }
    if adding && (owner.is_some() || draft.is_some()) {
        return Err("账号状态已变化，请刷新后重试。".into());
    }
    if browse.is_some() && (owner.is_none() || draft.is_some() || adding) {
        return Err("请先核验平台账号。".into());
    }
    let windows = super::workspace::read_settings(&db)?.windows as usize;
    let foreground = {
        let active = workers.0.lock().map_err(|_| LOCK)?;
        if active.values().any(|run| run.profile == account_id) { return Err(BUSY.into()); }
        active.len()
    };
    if foreground >= windows { return Err("浏览器窗口已达到上限。".into()); }
    workers.1.handoff(account_id, foreground, windows, inbox::STOP_WAIT)?;
    if current.closing() { return Err("软件会话正在退出。".into()); }
    let server_account = if owner.is_some() {
        let mut policies = platform_accounts::require(current, &db, &[account_id.to_owned()])?;
        Some(policies.remove(account_id).ok_or(platform_accounts::MISSING)?.id)
    } else {
        None
    };
    let destination = browse.as_ref().map(|b| b.destination(&db, platform, account_id)).transpose()?;
    // Preserve the requested target before applying the account's daily cap.
    let requested_target = draft.as_ref().map(|d| d.target);
    let auto_search = draft.as_ref().map(|_| false);
    if let Some(task) = &mut draft {
        if owner.is_none() {
            return Err("请先核验平台账号。".into());
        }
        if let Some(attempt) = &restart {
            let remaining = if attempt.replace {
                task.target
            } else {
                task.target.saturating_sub(counts(&db, attempt.id)?.0.try_into().map_err(|_| STORAGE)?)
            };
            if remaining > 0 && remaining > super::workspace::capacity(&db, account_id)? {
                return Err("该账号今日剩余线索额度不足以继续原任务。".into());
            }
        } else {
            task.target = task.target.min(super::workspace::capacity(&db, account_id)?);
        }
    }
    #[cfg(debug_assertions)]
    let local = if restart.is_none() {
        local_workflow(draft.as_ref(), schedule_id.is_some())?
    } else {
        None
    };
    #[cfg(debug_assertions)]
    let online_workflow = local.is_none();
    #[cfg(not(debug_assertions))]
    let online_workflow = true;
    let comment_days = draft.as_ref().and_then(|d| d.comment_days);
    let comment_regions = draft.as_ref().filter(|d| !d.comment_regions.is_empty())
        .map(|d| serde_json::to_string(&d.comment_regions))
        .transpose().map_err(|_| STORAGE)?;
    let config = config(platform, draft)?;
    if let Some(raw) = &config {
        let task: Draft = serde_json::from_str(raw).map_err(|_| STORAGE)?;
        super::keywords::require_for_task(&current.pipe, &db, &task)?;
        if restart.is_none() {
            super::keywords::check_reply_rules(&db, &task)?;
        }
    }
    let dir = runner(app)?;
    let mut active = workers.0.lock().map_err(|_| LOCK)?;
    if active.values().any(|run| run.profile == account_id) {
        return Err(BUSY.into());
    }
    if active.len() >= windows {
        return Err("浏览器窗口已达到上限。".into());
    }
    let guard = exclusive(store, platform.key(), account_id)?;
    reconcile(&db, account_id)?;
    let pending:bool=scalar(&db, "SELECT EXISTS(SELECT 1 FROM jobs WHERE account_id=? AND exit_sync='pending' AND deleted_at IS NULL)", [account_id]).map_err(|_|STORAGE)?;
    if pending || !profile_released(store,platform.key(),account_id,None) {
        return Err(BUSY.into());
    }
    let same = restart.as_ref().filter(|attempt| !attempt.replace);
    let nonce = uuid::Uuid::new_v4().simple().to_string();
    let id = if let Some(resume) = same {
        if db.execute(
            "UPDATE jobs SET state='running',ai_wait=NULL,stage='正在重新领取脚本',verification_seen=0,claim_nonce=coalesce(claim_nonce,?)
             WHERE id=? AND deleted_at IS NULL AND state IN ('failed','stopped') AND worker_exited=1 AND (exit_sync IS NULL OR exit_sync='interrupted') AND workflow_sha=? AND owner=?",
            params![nonce,resume.id,resume.sha,owner],
        ).map_err(|_| STORAGE)? != 1 { return Err("任务状态已变化，请刷新。".into()); }
        resume.id
    } else {
        db.execute(
            "INSERT INTO jobs(platform,config,owner,account_id,schedule_id,root_job,claim_request,claim_nonce,requested_target,auto_search,video_ids,comment_days,comment_regions)
             VALUES(?,?,?,?,?,?,?,?,?,?,'[]',?,?)",
            params![platform.key(),config,owner,account_id,schedule_id,restart.as_ref().map(|r|r.root),
                uuid::Uuid::new_v4().simple().to_string(),nonce,requested_target,auto_search,comment_days,comment_regions],
        ).map_err(|_| STORAGE)?;
        db.last_insert_rowid()
    };
    let transport = current.pipe.clone();
    let collecting = config.is_some();
    let operation = if let Some(raw) = &config {
        let draft: Draft = serde_json::from_str(raw).map_err(|_| STORAGE)?;
        let ai = draft.ai.as_ref().ok_or(STORAGE)?;
        let wire_ids: (String, String) = db
            .query_row(
                "SELECT claim_request,claim_nonce FROM jobs WHERE id=?",
                [id],
                |row| row.try_into(),
            )
            .map_err(|_| STORAGE)?;
        let mut request = json!({"op":"claim","job":id.to_string(),"platform":platform,"mode":draft.mode,
            "target":draft.target,"filter":"semantic","account":server_account,
            "allowKeywordWorkflow":online_workflow,
            "allowWorkflow":online_workflow && schedule_id.is_none() && !ai.send,
            "requestId":wire_ids.0,"nonce":wire_ids.1,"saved":0});
        if let Some(run) = &restart {
            request["workflowSha"] = json!(run.sha);
            if run.replace {
                request["replaces"] = json!(run.acquisition);
                request["attemptId"] = json!(run.attempt);
                request["previousSaved"] = json!(counts(&db, run.id)?.0);
            } else {
                request["acquisitionId"] = json!(run.acquisition);
                request["attemptId"] = json!(run.attempt);
                request["saved"] = json!(counts(&db, id)?.0);
            }
        }
        request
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
        if collecting && version < 4 {
            return Err("AI 筛选需要 v4 或更新的脚本。".into());
        }
        if !reply["scripts"].is_object() {
            return Err("服务端未下发本次任务脚本。".into());
        }
        // Local tasks keep the online acquisition lease, but never claim an
        // active JSON revision or resume an online attempt with a local graph.
        #[cfg(debug_assertions)]
        let reply = if let Some(package) = local {
            let mut local_reply = reply;
            local_reply["workflowRevision"] = json!(format!("local:{}", package["revision"].as_str().ok_or(STORAGE)?));
            local_reply["workflowSha"] = package["sha256"].clone();
            local_reply["scripts"] = package;
            local_reply
        } else {
            reply
        };
        let tx = db.unchecked_transaction().map_err(|_| STORAGE)?;
        tx.execute(
            "UPDATE jobs SET acquisition_id=?,attempt_id=?,script_version=?,workflow_sha=?,workflow_revision=?,
             worker_exited=0,worker_pid=NULL,exit_clean=NULL,exit_retry=0,renewal_stop=0,
             exit_sync=CASE WHEN config IS NOT NULL THEN 'pending' END,
             keyword_stats_ack=NULL,keyword_stats_final=0,keyword_stats_retry=0,
             claim_nonce=NULL,log_uploaded=0,log_retry=0 WHERE id=?",
            params![
                reply["acquisitionId"].as_str(),
                reply["attemptId"].as_str(),
                version,
                reply["workflowSha"].as_str(),
                reply["workflowRevision"].as_str(),
                id
            ],
        )
        .map_err(|_| STORAGE)?;
        if let Some(previous) = restart.as_ref().filter(|r| r.replace) {
            // Retain only unresolved billing probes, never reuse the old
            // workflow's decisions as output for a different script version.
            tx.execute("UPDATE workflow_ai SET job=?,fingerprint='previous:'||request_id WHERE job=? AND result IS NULL",
                params![id,previous.id]).map_err(|_|STORAGE)?;
            // Only the confirmed replacement of this account's original task
            // inherits completed video IDs. Never transfer AI output or pending work.
            let cache: Option<String> = scalar(&tx, "SELECT json_extract(search_cache,'$.videos') FROM jobs
                 WHERE id=? AND account_id=? AND owner=? AND platform=? AND deleted_at IS NULL", params![previous.id,account_id,owner,platform.key()]).map_err(|_| STORAGE)?;
            if let Some(cache) = cache {
                tx.execute("UPDATE jobs SET search_cache=json_object('videos',json(?),'inherited',1) WHERE id=?",
                    params![cache,id]).map_err(|_| STORAGE)?;
            }
            tombstone(&tx,previous.id,false)?;
        }
        tx.commit().map_err(|_| STORAGE)?;
        Ok((reply, Instant::now() + Duration::from_millis(deadline)))
    });
    let fail_start = |stage: &str, exited: Option<bool>, error: String| {
        // No executable task was delivered. Keep the previous exit flag on a failed claim.
        if collecting && session::send(&transport, json!({
            "op":"finish", "job":id.to_string(), "platform":platform, "state":"failed",
            "clean":exited.unwrap_or(true)
        })).is_err() {
            eprintln!("job {id}: start failure not confirmed by server");
        }
        db.execute("UPDATE jobs SET state='failed', stage=?, worker_exited=coalesce(?,worker_exited) WHERE id=?",
            params![stage, exited, id]).map_err(|_| STORAGE)?;
        Err(error)
    };
    let grant = match grant {
        Ok(grant) => grant,
        Err(error) if error == platform_accounts::PAUSED => return fail_start(platform_accounts::PAUSED, None, error),
        Err(error) => return fail_start("领取服务端脚本失败", None, error),
    };
    let attempt = grant.0["attemptId"].as_str().map(str::to_owned);
    let workflow = online_workflow && grant.0["workflowSha"].is_string();
    let local_draft = grant.0["workflowRevision"]
        .as_str()
        .is_some_and(|v| v.starts_with("local:"));
    if current.closing() { return fail_start("软件会话正在退出", Some(true), "软件会话正在退出。".into()); }
    let child = worker_command(dir.join(if cfg!(windows) { "node.exe" } else { "node" }))
        .arg(dir.join("worker.js"))
        .arg(&store.0)
        .arg(id.to_string())
        .stdin(Stdio::piped())
        .stdout(if collecting || destination.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stderr(Stdio::null())
        .spawn();
    let Ok(mut child) = child else {
        return fail_start("采集组件启动失败", Some(true), "无法启动采集组件，请检查安装包。".into());
    };
    let browse = if destination.is_some() { child.stdout.take().map(browse::receive) } else { None };
    let preview = child.stdout.take().map(preview::receive);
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
            "scripts":scripts,"adding":adding,"browse":destination,"leaseMs":deadline.saturating_duration_since(Instant::now()).as_millis() as u64});
        let mut payload = serde_json::to_vec(&frame).map_err(|_| LOCK)?;
        payload.push(b'\n');
        // A worker may not start its browser before its PID is durable.
        let identified = db.execute("UPDATE jobs SET worker_pid=? WHERE id=? AND state='running' AND attempt_id IS ?",
            params![child.id(),id,attempt]).ok()==Some(1);
        if !identified || payload.len() > 2 * 1024 * 1024 || input.write_all(&payload).is_err() {
            drop(input);
            let exited = child.wait().is_ok();
            return fail_start("无法传递本次任务脚本", Some(exited), "无法传递本次任务脚本。".into());
        }
    }
    active.insert(
        id,
        Active {
            platform,
            profile: account_id.to_owned(),
            input,
            preview,
            browse,
            account_lease,
            cancelled: false,
            stopping: false,
            workflow,
        },
    );
    let store = DraftStore(store.0.clone());
    let profile = account_id.to_owned();
    let pool = workers.0.clone();
    let listeners = workers.1.clone();
    let explicit_verify = !collecting && !adding && destination.is_none();
    std::thread::spawn(move || {
        let result = child.wait();
        let exited = result.is_ok();
        let clean = result.is_ok_and(|s| s.success());
        let released = exited && profile_released(&store,platform.key(),&profile,None);
        if platform == Platform::Douyin {
            if let Some(server) = server_account.as_deref() {
                if inbox::foreground_result(&db, &listeners, &profile, server, id, explicit_verify, released && clean).is_err() {
                    eprintln!("inbox: interrupted");
                }
            }
        }
        if let Ok(mut active) = pool.lock() {
            if local_draft && finish_local_draft(&db, id).is_err() {
                eprintln!("job {id}: could not release pending local drafts");
            }
            let result=db.execute("UPDATE jobs SET
              stage=CASE WHEN state='stopping' AND ?1 THEN '已停止' ELSE '采集组件意外退出，请重试' END,
              state=CASE WHEN state='stopping' AND ?1 THEN 'stopped' ELSE 'failed' END
              WHERE id=?2 AND attempt_id IS ?3 AND state IN ('running','stopping')",params![clean,id,attempt]);
            let recorded = db.execute(
                "UPDATE jobs SET ai_wait=NULL,worker_exited=?,exit_clean=? WHERE id=? AND attempt_id IS ?",
                params![exited, exited.then_some(clean), id, attempt],
            );
            if result.is_err() || !matches!(recorded,Ok(1)) || apply_renewal_stop_stage(&db,id).is_err() {
                eprintln!("job {id}: could not finalize status");
            }
            if collecting {
                super::keyword_stats::sync(&transport, &db, Some(id));
                let cancelled = active.get(&id).is_some_and(|a| a.cancelled);
                let state: Result<String, _> =
                    scalar(&db, "SELECT state FROM jobs WHERE id=?", [id]);
                let sent=counts(&db,id).and_then(|(saved,verified)| {
                    let reply=session::send(&transport,json!({"op":"finish","job":id.to_string(),"platform":platform,
                        "clean":released && clean,"saved":saved,"verified":verified,"state":state.map_err(|_|STORAGE)?,"cancel":cancelled}))?;
                    if !reply["exitState"].is_null() {
                        record_exit_receipt(&db,id,attempt.as_deref().ok_or(STORAGE)?,&reply)?;
                    }
                    Ok(())
                });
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
        run.stopping = true;
        run.cancelled = !run.workflow;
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

    #[test]
    fn paused_policy_before_renewal_loss_keeps_the_worker_stop_state() {
        let db = Connection::open_in_memory().unwrap();
        platform_accounts::migrate(&db).unwrap();
        db.execute_batch("CREATE TABLE jobs(id INTEGER PRIMARY KEY, account_id TEXT, state TEXT, stage TEXT, renewal_stop INTEGER);
            INSERT INTO platform_account_policies VALUES('local','server',1,'',200,50,50,50,100,2);
            INSERT INTO jobs VALUES(1,'local','running','正在读取评论',0);").unwrap();
        record_renewal_stop(&db, 1, "local").unwrap();
        db.execute("UPDATE jobs SET state='stopped',stage=? WHERE id=1", [LOST_STAGE]).unwrap();
        assert_eq!(apply_renewal_stop_stage(&db, 1).unwrap(), 1);
        let stage: String = scalar(&db, "SELECT stage FROM jobs WHERE id=1 AND state='stopped'", []).unwrap();
        assert_eq!(stage, platform_accounts::PAUSED);
    }
    use crate::Mode;

    #[cfg(unix)]
    #[test]
    fn exit_check_requires_worker_to_have_disappeared() {
        let store = DraftStore(std::env::temp_dir().join(uuid::Uuid::new_v4().to_string()));
        let mut child = Command::new("/bin/sleep").arg("2").spawn().unwrap();
        let pid = child.id();
        let busy = !profile_released(&store, "douyin", "legacy-douyin", Some(pid));
        let _ = child.kill();
        child.wait().unwrap();
        assert!(busy);
        assert!(profile_released(&store, "douyin", "legacy-douyin", Some(pid)));
        assert!(!profile_released(&store, "douyin", "legacy-kuaishou", None));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn exit_check_requires_dead_local_chrome_owner() {
        use std::os::unix::fs::symlink;
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        fs::create_dir(&root).unwrap();
        let lock = root.join("SingletonLock");
        let name = Command::new("/bin/hostname").output().unwrap();
        let host = std::str::from_utf8(&name.stdout).unwrap().trim_end();
        let child = Command::new("/usr/bin/true").spawn().unwrap();
        let pid = child.id();
        child.wait_with_output().unwrap();
        for (owner, stale) in [
            (format!("{host}-{}", std::process::id()), false),
            (format!("other-{host}-{pid}"), false),
            (format!("{host}-0"), false),
            (format!("{host}-unknown"), false),
            (format!("{host}-{pid}"), true),
        ] {
            symlink(&owner, &lock).unwrap();
            assert_eq!(stale_chrome_lock(&lock), stale);
            assert_eq!(fs::read_link(&lock).unwrap(), PathBuf::from(owner));
            fs::remove_file(&lock).unwrap();
        }
        fs::remove_dir(root).unwrap();
    }

    #[test]
    fn restart_requires_confirmation_for_the_current_release_only() {
        use RestartMode::*;
        assert_eq!(restart_mode("a", "a", None), Ok(Resume));
        assert_eq!(restart_mode("a", "b", None), Ok(ConfirmChange));
        assert_eq!(restart_mode("a", "b", Some("b")), Ok(Replace));
        assert_eq!(restart_mode("a", "c", Some("b")), Ok(ConfirmChange));
        assert!(restart_mode("a", "a", Some("b")).is_err());
    }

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
    fn launch_boundary_requires_ai_for_every_collection_channel() {
        use crate::Channel;
        let draft = |channel| Draft {
            platform: Platform::Douyin,
            mode: Mode::Keyword,
            source: " 小户型装修 ".into(),
            search_terms: vec![],
            comment_days: None,
            comment_regions: vec![],
            keywords: vec![],
            target: 3,
            channel,
            per_video: 1,
            ai: None,
        };
        assert!(config(Platform::Kuaishou, Some(draft(Channel::Manual))).is_err());
        assert!(config(Platform::Douyin, Some(draft(Channel::PrivateMessage))).is_err());
        assert!(config(Platform::Douyin, Some(draft(Channel::CommentReply))).is_err());
        assert!(config(Platform::Douyin, Some(draft(Channel::Manual))).is_err());
        assert!(config(Platform::Douyin, None).unwrap().is_none());
        let mut screened = draft(Channel::Manual);
        screened.ai = Some(crate::ai::Settings {
            target: "装修业主".into(),
            ..Default::default()
        });
        assert!(config(Platform::Kuaishou, Some(screened.clone())).is_err());
        let raw = config(Platform::Douyin, Some(screened)).unwrap().unwrap();
        let actual: Draft = serde_json::from_str(&raw).unwrap();
        assert_eq!(actual.target, 3);
        assert_eq!(actual.source, "小户型装修");
    }
}
