use super::{jobs, platform_accounts, DraftStore};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    io::{BufRead, BufReader, Write},
    process::{Child, ChildStdout, Command, Stdio},
    sync::{Arc, Mutex, MutexGuard},
    time::{Duration, Instant, SystemTime},
};
use tauri::{AppHandle, Manager, State};

const LINK: &str = "无法连接桌面授权组件，请检查设备配置。";
const LOCKED: &str = "软件会话已失效，请重新登录。";

pub struct Pipe {
    child: Child,
    output: BufReader<ChildStdout>,
}

impl Pipe {
    fn start(app: &AppHandle) -> Result<Self, String> {
        let path = jobs::runner(app)?.join(if cfg!(windows) {
            "desktop-session.exe"
        } else {
            "desktop-session"
        });
        let mut command = Command::new(path);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x08000000);
        }
        let mut child = command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| LINK)?;
        let output = BufReader::new(child.stdout.take().ok_or(LINK)?);
        Ok(Self { child, output })
    }
    fn call(&mut self, req: Value) -> Result<Value, String> {
        let input = self.child.stdin.as_mut().ok_or(LINK)?;
        serde_json::to_writer(&mut *input, &req).map_err(|_| LINK)?;
        input.write_all(b"\n").map_err(|_| LINK)?;
        let mut line = String::new();
        self.output.read_line(&mut line).map_err(|_| LINK)?;
        let reply: Value = serde_json::from_str(&line).map_err(|_| LINK)?;
        if let Some(reason) = reply["error"].as_str() {
            return Err(reason.into());
        }
        Ok(reply)
    }
}
impl Drop for Pipe {
    fn drop(&mut self) {
        drop(self.child.stdin.take());
        let _ = self.child.wait();
    }
}
pub type Transport = Arc<Mutex<Pipe>>;
pub fn send(pipe: &Transport, req: Value) -> Result<Value, String> {
    pipe.lock().map_err(|_| LINK)?.call(req)
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Identity {
    username: String,
    session_id: String,
    script_version: Option<i64>,
}
pub struct Connected {
    identity: Identity,
    pub xhs_peer: bool,
    pub store: DraftStore,
    pub pipe: Transport,
    last: Instant,
    wall: SystemTime,
    remaining: Duration,
    release_checked: Instant,
}
impl Connected {
    fn fresh(&self) -> bool {
        let max = self.remaining.min(Duration::from_secs(25));
        self.last.elapsed() < max && self.wall.elapsed().is_ok_and(|elapsed| elapsed < max)
    }
    fn check(&mut self) -> Result<(), String> {
        if !self.fresh() {
            return Err(LOCKED.into());
        }
        let start = Instant::now();
        let wall = SystemTime::now();
        let reply = send(&self.pipe, json!({"op":"check"}))?;
        self.remaining = remaining(&reply)?;
        self.last = start;
        self.wall = wall;
        if self.release_checked.elapsed() >= Duration::from_secs(30) {
            (self.identity.script_version, self.xhs_peer) = release_version(&self.pipe);
            self.release_checked = Instant::now();
        }
        if !self.fresh() {
            return Err(LOCKED.into());
        }
        Ok(())
    }
}
fn release_version(pipe: &Transport) -> (Option<i64>, bool) {
    match send(pipe, json!({"op":"release"})) {
        Ok(reply) => (reply["scriptVersion"].as_i64(), reply["xhsPeer"] == true),
        Err(_) => (None, false),
    }
}
fn remaining(reply: &Value) -> Result<Duration, String> {
    let seconds = reply["remaining"]
        .as_u64()
        .filter(|n| *n > 1 && *n <= 1800)
        .ok_or(LOCKED)?;
    Ok(Duration::from_secs(seconds - 1))
}
#[derive(Default)]
pub struct Account(Mutex<Option<Connected>>);
impl Account {
    fn lock(&self) -> Result<MutexGuard<'_, Option<Connected>>, String> {
        self.0.lock().map_err(|_| LOCKED.into())
    }
    pub fn access<T>(
        &self,
        session_id: &str,
        run: impl FnOnce(&Connected) -> Result<T, String>,
    ) -> Result<T, String> {
        let state = self.lock()?;
        let live = state
            .as_ref()
            .filter(|s| s.identity.session_id == session_id && s.fresh())
            .ok_or(LOCKED)?;
        run(live)
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Login {
    username: String,
    password: String,
    new_password: String,
}
fn connect(app: &AppHandle, input: Login) -> Result<Identity, String> {
    let account = app.state::<Account>();
    let mut state = account.lock()?;
    if state.is_some() || !app.state::<jobs::Workers>().idle() {
        return Err("请等待上一会话停止后重新登录。".into());
    }
    let mut pipe = Pipe::start(app)?;
    let start = Instant::now();
    let wall = SystemTime::now();
    let reply=pipe.call(json!({"op":"login","username":input.username,"password":input.password,"newPassword":input.new_password}))?;
    let user = reply["userId"]
        .as_str()
        .filter(|s| s.len() == 32 && s.bytes().all(|b| b.is_ascii_hexdigit()))
        .ok_or(LINK)?;
    let pipe = Arc::new(Mutex::new(pipe));
    let (script_version, xhs_peer) = release_version(&pipe);
    let identity = Identity {
        username: input.username,
        session_id: reply["sessionId"].as_str().ok_or(LINK)?.into(),
        script_version,
    };
    let root = app
        .path()
        .app_local_data_dir()
        .map_err(|_| LINK)?
        .join("users")
        .join(user);
    let current = Connected {
        xhs_peer,
        identity: identity.clone(),
        store: DraftStore(root),
        pipe,
        last: start,
        wall,
        remaining: remaining(&reply)?,
        release_checked: Instant::now(),
    };
    if jobs::open(&current.store).and_then(|db| {
        let policies = platform_accounts::sync_all(&current, &db);
        let _ = super::keywords::sync(&current.pipe, &db);
        policies
    }).is_err() {
        eprintln!("平台账号暂未同步，稍后重试。");
    }
    *state = Some(current);
    Ok(identity)
}
#[tauri::command]
pub async fn software_login(app: AppHandle, input: Login) -> Result<Identity, String> {
    tauri::async_runtime::spawn_blocking(move || connect(&app, input))
        .await
        .map_err(|_| LINK)?
}
#[tauri::command]
pub async fn software_session(account: State<'_, Account>) -> Result<Option<Identity>, String> {
    Ok(account
        .lock()?
        .as_ref()
        .filter(|s| s.fresh())
        .map(|s| s.identity.clone()))
}
fn disconnect(app: &AppHandle, connected: Connected) {
    jobs::preview::close(app);
    app.state::<jobs::Workers>().interrupt();
    if send(&connected.pipe, json!({"op":"logout"})).is_err() {
        eprintln!("Session ended locally; remote logout could not be confirmed.");
    }
}
#[tauri::command]
pub async fn software_logout(
    app: AppHandle,
    account: State<'_, Account>,
    session_id: String,
) -> Result<(), String> {
    let mut state = account.lock()?;
    if state
        .as_ref()
        .is_some_and(|s| s.identity.session_id == session_id)
    {
        if let Some(live) = state.take() {
            disconnect(&app, live)
        }
    }
    Ok(())
}
pub fn start(app: AppHandle) {
    std::thread::spawn(move || {
        // Development launcher can supply credentials once over an inherited pipe.
        #[cfg(debug_assertions)]
        if std::env::args().any(|a| a == "--login-stdin") {
            if let Ok(input) = serde_json::from_reader(std::io::stdin().lock()) {
                if connect(&app, input).is_err() {
                    eprintln!("Initial desktop login failed.")
                }
            }
        }
        let cadence = Duration::from_secs(5);
        let mut next = Instant::now() + cadence;
        loop {
            std::thread::sleep(next.saturating_duration_since(Instant::now()));
            next = Instant::now() + cadence;
            let account = app.state::<Account>();
            let Ok(mut state) = account.lock() else {
                return;
            };
            if let Some(current) = state.as_mut() {
                if current.check().is_err() {
                    if let Some(old) = state.take() {
                        disconnect(&app, old)
                    }
                } else {
                    let workers = app.state::<jobs::Workers>();
                    let db = jobs::open(&current.store);
                    workers.heartbeat(current, db.as_ref().ok());
                    let Ok(db) = db else {
                        eprintln!("本机任务库暂不可用，稍后重试。");
                        continue;
                    };
                    if platform_accounts::sync_all(current, &db).is_err() {
                        eprintln!("平台账号暂未同步，稍后重试。");
                    }
                    if jobs::sync_exit(current, &workers, &db).is_err() {
                        eprintln!("本次停止状态未确认，稍后核对。");
                    }
                    if super::archive::sync(current, &db).is_err() {
                        eprintln!("线索尚未归档，稍后重试。");
                    }
                    let _ = super::keywords::sync(&current.pipe, &db);
                    super::keyword_stats::sync(&current.pipe, &db, None);
                    if jobs::upload_interruption(current, &db).is_err() {
                        eprintln!("中断日志尚未确认，稍后重试。");
                    }
                    if jobs::sync_deletion(current, &db).is_err() {
                        eprintln!("任务删除尚未确认，稍后重试。");
                    }
                    if super::workspace::dispatch(&app, current, &workers, &db).is_err() {
                        eprintln!("本机定时任务检查失败。");
                    }
                }
            }
        }
    });
}
