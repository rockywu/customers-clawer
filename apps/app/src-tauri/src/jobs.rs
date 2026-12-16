use super::{
    session::{self, Account, Connected},
    Channel, Draft, DraftStore, Platform,
};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use serde_json::json;
use std::{
    collections::HashMap,
    fs,
    io::Write,
    path::PathBuf,
    process::{ChildStdin, Command, Stdio},
    sync::{Arc, Mutex},
};
use tauri::{Manager, State};

struct Active {
    id: i64,
    input: ChildStdin,
    collecting: bool,
    cancelled: bool,
}
#[derive(Default)]
pub struct Workers(Arc<Mutex<HashMap<Platform, Active>>>);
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
            for (platform, run) in active.iter_mut() {
                if !run.collecting || run.cancelled {
                    continue;
                }
                let result=open(&current.store).and_then(|db|counts(&db,run.id))
                    .and_then(|(saved,verified)|session::send(&current.pipe,json!({"op":"progress","platform":platform,"saved":saved,"verified":verified})).map(|_|()));
                if result.is_err() {
                    let _ = run.input.write_all(b"stop\n");
                }
            }
        }
    }
}

const STORAGE: &str = "无法读写本地获客记录，请检查磁盘空间和目录权限。";
const BUSY: &str = "该平台已有任务或授权正在运行。";
const LOCK: &str = "执行状态异常，请重启软件。";

impl Platform {
    fn key(self) -> &'static str {
        match self {
            Self::Douyin => "douyin",
            Self::Kuaishou => "kuaishou",
        }
    }
}
fn open(store: &DraftStore) -> Result<Connection, String> {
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
      CREATE INDEX IF NOT EXISTS by_platform ON jobs(platform,id);",
    )
    .map_err(|_| STORAGE)?;
    Ok(db)
}
fn exclusive(store: &DraftStore, platform: Platform) -> Result<fs::File, String> {
    let file = fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(store.0.join(format!("{}.lock", platform.key())))
        .map_err(|_| STORAGE)?;
    file.try_lock().map_err(|_| BUSY)?;
    Ok(file)
}
fn reconcile(db: &Connection, platform: Platform) -> Result<(), String> {
    db.execute(
        "UPDATE jobs SET state='failed', stage='上次运行中断，已保留本地结果'
      WHERE platform=? AND state IN ('running','stopping')",
        [platform.key()],
    )
    .map_err(|_| STORAGE)?;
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
    if draft.platform != platform || !matches!(draft.channel, Channel::Manual) {
        return Err("只能用当前平台的手动触达方式启动采集。".into());
    }
    draft.normalize()?;
    Ok(Some(
        serde_json::to_string(&draft).map_err(|_| "任务参数无效")?,
    ))
}
#[tauri::command]
pub async fn launch(
    app: tauri::AppHandle,
    account: State<'_, Account>,
    session_id: String,
    workers: State<'_, Workers>,
    platform: Platform,
    draft: Option<Draft>,
) -> Result<i64, String> {
    account.access(&session_id, |current| {
        launch_authorized(&app, current, &workers, platform, draft)
    })
}
fn launch_authorized(
    app: &tauri::AppHandle,
    current: &Connected,
    workers: &Workers,
    platform: Platform,
    draft: Option<Draft>,
) -> Result<i64, String> {
    let store = &current.store;
    let config = config(platform, draft)?;
    let dir = runner(app)?;
    let mut active = workers.0.lock().map_err(|_| LOCK)?;
    if active.contains_key(&platform) {
        return Err(BUSY.into());
    }
    let db = open(store)?;
    let guard = exclusive(store, platform)?;
    reconcile(&db, platform)?;
    let owner: Option<String> = if config.is_some() {
        db.query_row(
            "SELECT owner FROM jobs WHERE platform=? AND verified=1 ORDER BY id DESC LIMIT 1",
            [platform.key()],
            |r| r.get(0),
        )
        .optional()
        .map_err(|_| STORAGE)?
    } else {
        None
    };
    db.execute(
        "INSERT INTO jobs(platform,config,owner) VALUES(?,?,?)",
        params![platform.key(), config, owner],
    )
    .map_err(|_| STORAGE)?;
    let id = db.last_insert_rowid();
    let transport = current.pipe.clone();
    let collecting = config.is_some();
    let operation = if let Some(raw) = &config {
        let draft: Draft = serde_json::from_str(raw).map_err(|_| STORAGE)?;
        json!({"op":"claim","platform":platform,"mode":draft.mode,"target":draft.target,"filter":if draft.keywords.is_empty(){"none"}else{"local_any"}})
    } else {
        json!({"op":"check"})
    };
    if let Err(err) = session::send(&transport, operation) {
        db.execute(
            "UPDATE jobs SET state='failed',stage='软件授权检查未通过' WHERE id=?",
            [id],
        )
        .map_err(|_| STORAGE)?;
        return Err(err);
    }

    let mut command = Command::new(dir.join(if cfg!(windows) { "node.exe" } else { "node" }));
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    let child = command
        .arg(dir.join("worker.js"))
        .arg(&store.0)
        .arg(id.to_string())
        .env_remove("NODE_OPTIONS")
        .env_remove("NODE_PATH")
        .env_remove("MINIMAX_API_KEY")
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn();
    let Ok(mut child) = child else {
        if collecting {
            let _ = session::send(
                &transport,
                json!({"op":"finish","platform":platform,"state":"failed","clean":true}),
            );
        }
        db.execute(
            "UPDATE jobs SET state='failed',stage='采集组件启动失败' WHERE id=?",
            [id],
        )
        .map_err(|_| STORAGE)?;
        return Err("无法启动采集组件，请检查安装包。".into());
    };
    active.insert(
        platform,
        Active {
            id,
            input: child.stdin.take().unwrap(),
            collecting,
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
                let cancelled = active.get(&platform).is_some_and(|a| a.cancelled);
                let state: Result<String, _> =
                    db.query_row("SELECT state FROM jobs WHERE id=?", [id], |r| r.get(0));
                let sent=counts(&db,id).and_then(|(saved,verified)|session::send(&transport,json!({"op":"finish","platform":platform,"clean":clean,"saved":saved,"verified":verified,"state":state.unwrap_or_default(),"cancel":cancelled})).map(|_|()));
                if sent.is_err() {
                    eprintln!("job {id}: remote completion not confirmed");
                }
            }
            drop(guard);
            active.remove(&platform);
        }
    });
    Ok(id)
}

#[tauri::command]
pub async fn stop(
    account: State<'_, Account>,
    session_id: String,
    workers: State<'_, Workers>,
    platform: Platform,
    id: i64,
) -> Result<(), String> {
    account.access(&session_id, |current| {
        let store = &current.store;
        let mut active = workers.0.lock().map_err(|_| LOCK)?;
        let run = active
            .get_mut(&platform)
            .filter(|r| r.id == id)
            .ok_or("任务已结束")?;
        let db = open(store)?;
        if db
            .execute(
                "UPDATE jobs SET state='stopping',stage='正在停止' WHERE id=? AND state='running'",
                [id],
            )
            .map_err(|_| STORAGE)?
            == 1
        {
            run.cancelled = true;
            run.input
                .write_all(b"stop\n")
                .map_err(|_| "正在核对停止结果")?;
        }
        Ok(())
    })
}

#[derive(Serialize)]
pub struct Snapshot {
    active: Option<i64>,
    nickname: Option<String>,
    jobs: Vec<Job>,
    selected: Option<i64>,
    leads: Vec<Lead>,
    total: i64,
}
#[derive(Serialize)]
struct Job {
    id: i64,
    source: Option<String>,
    target: Option<i64>,
    state: String,
    stage: String,
    reads: i64,
    created: i64,
    nickname: Option<String>,
}
#[derive(Serialize)]
struct Lead {
    name: String,
    comment: String,
    profile: String,
    source: String,
}

#[tauri::command]
pub async fn overview(
    account: State<'_, Account>,
    session_id: String,
    workers: State<'_, Workers>,
    platform: Platform,
    selected: Option<i64>,
    offset: i64,
) -> Result<Snapshot, String> {
    account.access(&session_id, |current| {
        let store = &current.store;
        let active = workers.0.lock().map_err(|_| LOCK)?;
        let current = active.get(&platform).map(|r| r.id);
        let db = open(store)?;
        if current.is_none() {
            if let Ok(_guard) = exclusive(store, platform) {
                reconcile(&db, platform)?;
            }
        }
        drop(active);
        read(&db, platform, current, selected, offset).map_err(|_| STORAGE.into())
    })
}
fn read(
    db: &Connection,
    platform: Platform,
    active: Option<i64>,
    selected: Option<i64>,
    offset: i64,
) -> rusqlite::Result<Snapshot> {
    let nickname = db
        .query_row(
            "SELECT nickname FROM jobs WHERE platform=? AND verified=1 ORDER BY id DESC LIMIT 1",
            [platform.key()],
            |r| r.get(0),
        )
        .optional()?;
    let mut stmt=db.prepare("SELECT id,json_extract(config,'$.source'),json_extract(config,'$.target'),state,stage,reads,created,nickname FROM jobs WHERE platform=? ORDER BY id DESC LIMIT 100")?;
    let jobs = stmt
        .query_map([platform.key()], |r| {
            Ok(Job {
                id: r.get(0)?,
                source: r.get(1)?,
                target: r.get(2)?,
                state: r.get(3)?,
                stage: r.get(4)?,
                reads: r.get(5)?,
                created: r.get(6)?,
                nickname: r.get(7)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    let selected = selected
        .filter(|id| jobs.iter().any(|j| j.id == *id))
        .or_else(|| jobs.first().map(|j| j.id));
    let total = db.query_row("SELECT count(*) FROM leads WHERE job=?", [selected], |r| {
        r.get(0)
    })?;
    let mut stmt=db.prepare("SELECT name,comment,profile,source FROM leads WHERE job=? ORDER BY rowid LIMIT 25 OFFSET ?")?;
    let leads = stmt
        .query_map(params![selected, offset.max(0)], |r| {
            Ok(Lead {
                name: r.get(0)?,
                comment: r.get(1)?,
                profile: r.get(2)?,
                source: r.get(3)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(Snapshot {
        active,
        nickname,
        jobs,
        selected,
        leads,
        total,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Mode;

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
