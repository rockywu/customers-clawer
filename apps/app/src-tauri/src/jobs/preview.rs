use super::{Account, Workers, LOCK, STORAGE};
use rusqlite::{Connection, OpenFlags};
use serde_json::{json, Value};
use std::{
    io::{BufRead, BufReader, Read, Write},
    process::ChildStdout,
    sync::{
        atomic::{AtomicI64, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};
use tauri::{
    AppHandle, Manager, PhysicalPosition, PhysicalSize, State, WebviewWindow, WebviewWindowBuilder,
};

const LABEL: &str = "task-preview";
const UNAVAILABLE: &str = "任务画面暂时不可用。";
#[derive(Default)]
pub struct Selection(AtomicI64);

#[derive(Default)]
pub(super) struct Frame {
    image: Option<(Instant, String)>,
    focus_failed: bool,
    subscribed: bool,
    #[cfg(debug_assertions)]
    rate: Option<(Instant, u32)>,
    failed: bool,
}

// Drain the worker independently of the lease/stop pipe. Retain only the latest
// bounded JPEG for this worker, never a log or a file in the browser profile.
pub(super) fn receive(output: ChildStdout) -> Arc<Mutex<Frame>> {
    let slot = Arc::new(Mutex::new(Frame::default()));
    let writer = slot.clone();
    std::thread::spawn(move || {
        let mut reader = BufReader::new(output);
        let mut buf = Vec::new();
        loop {
            buf.clear();
            let Ok(1..) = reader.by_ref().take(700_007).read_until(b'\n', &mut buf) else {
                break;
            };
            if buf.pop() != Some(b'\n') {
                continue;
            }
            let Ok(line) = std::str::from_utf8(&buf) else {
                continue;
            };
            let Ok(mut frame) = writer.lock() else { break };
            if let Some(data) = line.strip_prefix("jpeg:") {
                if data.starts_with("/9j/")
                    && data.len() <= 700_000
                    && data
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"+/=".contains(&b))
                {
                    if frame.subscribed {
                        frame.failed = false;
                        frame.image = Some((Instant::now(), data.into()));
                    }
                }
            } else if line == "frame-error" {
                frame.image = None;
                frame.failed = true;
            } else if line == "focus-error" {
                frame.focus_failed = true;
            }
        }
    });
    slot
}

pub fn close(app: &AppHandle) {
    if let Some(w) = app.get_webview_window(LABEL) {
        if w.destroy().is_err() {
            eprintln!("无法关闭任务画面");
        }
    }
}

// Monitor work areas and native positions are physical pixels, while the
// toolbar, margins and aspect ratio are specified in logical units.
fn layout(w: &WebviewWindow, anchor: &WebviewWindow, mode: &str) -> tauri::Result<()> {
    let Some(screen) = anchor.current_monitor()?.or(anchor.primary_monitor()?) else {
        return Ok(());
    };
    let area = screen.work_area();
    let scale = screen.scale_factor();
    let pad = (24. * scale).round() as i32;
    let width = if mode == "grid" { 640.0_f64 } else { 460.0 }
        .min(area.size.width as f64 / scale - 48.)
        .min((area.size.height as f64 / scale - 130.) * 1.6)
        .max(120.);
    let height = match mode {
        "fold" => 38.,
        "tabs" => 76. + width / 1.6,
        _ => 38. + width / 1.6,
    };
    let size = PhysicalSize::new(
        (width * scale).round() as u32,
        (height * scale).round() as u32,
    );
    let left = area.position.x;
    let top = area.position.y;
    let right = left + area.size.width as i32 - size.width as i32;
    let bottom = top + area.size.height as i32 - size.height as i32;
    let pos = if anchor.label() == LABEL {
        let old = w.outer_position()?;
        let before = w.outer_size()?;
        PhysicalPosition::new(
            old.x + before.width as i32 - size.width as i32,
            old.y + before.height as i32 - size.height as i32,
        )
    } else {
        PhysicalPosition::new(right - pad, bottom - pad)
    };
    w.set_size(size)?;
    w.set_position(PhysicalPosition::new(
        pos.x.clamp(left, right.max(left)),
        pos.y.clamp(top, bottom.max(top)),
    ))
}

#[tauri::command]
pub async fn preview_window(
    window: WebviewWindow,
    account: State<'_, Account>,
    session_id: String,
    action: String,
    id: Option<i64>,
    selected: State<'_, Selection>,
) -> Result<(), String> {
    let app = window.app_handle();
    let mini = window.label() == LABEL;
    if action == "close" && mini {
        return window.destroy().map_err(|_| UNAVAILABLE.into());
    }
    account.access(&session_id, |_| Ok(()))?;
    let result = match action.as_str() {
        "open" if window.label() == "main" => {
            selected.0.store(id.unwrap_or_default(), Ordering::Release);
            if let Some(w) = app.get_webview_window(LABEL) {
                w.show()
            } else {
                let w = WebviewWindowBuilder::new(app, LABEL, tauri::WebviewUrl::default())
                    .title("任务画面")
                    .inner_size(460., 326.)
                    .decorations(false)
                    .resizable(false)
                    .always_on_top(true)
                    .skip_taskbar(true)
                    .visible(false)
                    .focused(false)
                    .build()
                    .map_err(|_| UNAVAILABLE)?;
                if layout(&w, &window, "single")
                    .and_then(|_| w.show())
                    .is_err()
                    || account.access(&session_id, |_| Ok(())).is_err()
                {
                    close(app);
                    return Err(UNAVAILABLE.into());
                }
                Ok(())
            }
        }
        "close" if window.label() == "main" => {
            close(app);
            Ok(())
        }
        "detail" if mini => {
            let id = id.ok_or(UNAVAILABLE)?;
            let workers = app.state::<Workers>();
            account.access(&session_id, |_| {
                let runs = workers.0.lock().map_err(|_| LOCK)?;
                if !runs
                    .get(&id)
                    .is_some_and(|r| !r.stopping && r.preview.is_some())
                {
                    return Err(UNAVAILABLE.into());
                }
                Ok(())
            })?;
            let main = app.get_webview_window("main").ok_or(UNAVAILABLE)?;
            main.show()
                .and_then(|_| main.unminimize())
                .and_then(|_| main.set_focus())
                .and_then(|_| {
                    main.eval(format!(
                        "window.dispatchEvent(new CustomEvent('preview-task', {{detail:{id}}}))"
                    ))
                })
        }
        "drag" if mini => window.start_dragging(),
        "fold" | "single" | "grid" | "tabs" if mini => layout(&window, &window, &action),
        "focus" if mini || window.label() == "main" => {
            return account.access(&session_id, |_| {
                let workers = app.state::<Workers>();
                let mut runs = workers.0.lock().map_err(|_| LOCK)?;
                let run = runs
                    .get_mut(&id.ok_or(UNAVAILABLE)?)
                    .filter(|r| !r.stopping && r.preview.is_some())
                    .ok_or(UNAVAILABLE)?;
                run.input
                    .write_all(b"focus\n")
                    .map_err(|_| UNAVAILABLE.into())
            })
        }
        _ => return Err(UNAVAILABLE.into()),
    };
    result.map_err(|_| UNAVAILABLE.into())
}

#[tauri::command]
pub async fn preview_read(
    window: WebviewWindow,
    account: State<'_, Account>,
    session_id: String,
    workers: State<'_, Workers>,
    selected: State<'_, Selection>,
) -> Result<Value, String> {
    if window.label() != LABEL {
        return Err(UNAVAILABLE.into());
    }
    account.access(&session_id, |current| {
        let mut runs = workers.0.lock().map_err(|_| LOCK)?;
        let mut tasks = vec![];
        if runs.values().any(|r| r.preview.is_some()) {
            let db = Connection::open_with_flags(
                current.store.0.join("collection.sqlite"),
                OpenFlags::SQLITE_OPEN_READ_ONLY,
            ).map_err(|_| STORAGE)?;
            let mut read = db.prepare(
                "SELECT nickname,stage,reads,json_extract(config,'$.mode'),
                 json_extract(config,'$.target'),CASE WHEN state='running' AND json_extract(ai_wait,'$.decision') IS NULL THEN ai_wait END,
                 verified FROM jobs WHERE id=? AND state IN ('running','stopping') AND deleted_at IS NULL"
            ).map_err(|_| STORAGE)?;
            let mut total = db.prepare("SELECT count(*) FROM leads WHERE job=?").map_err(|_| STORAGE)?;
            for (&id, run) in runs.iter_mut() {
                let Some(slot) = &run.preview else { continue };
                let mut rows = read.query([id]).map_err(|_| STORAGE)?;
                let Some(row) = rows.next().map_err(|_| STORAGE)? else { continue };
                let saved: i64 = total.query_row([id], |r| r.get(0)).map_err(|_| STORAGE)?;
                let verified: bool = row.get(6).map_err(|_| STORAGE)?;
                let wait = row.get::<_,Option<String>>(5).map_err(|_| STORAGE)?
                    .map(|text| serde_json::from_str::<Value>(&text)).transpose().map_err(|_| STORAGE)?;
                let mut frame = slot.lock().map_err(|_| LOCK)?;
                let failed = std::mem::take(&mut frame.focus_failed);
                let streaming = verified && !run.stopping;
                tasks.push(json!({
                    "id":id, "platform":run.platform, "saved":saved, "focusFailed":failed,
                    "name":row.get::<_,Option<String>>(0).map_err(|_| STORAGE)?,
                    "stage":row.get::<_,String>(1).map_err(|_| STORAGE)?,
                    "reads":row.get::<_,i64>(2).map_err(|_| STORAGE)?,
                    "mode":row.get::<_,String>(3).map_err(|_| STORAGE)?,
                    "target":row.get::<_,i64>(4).map_err(|_| STORAGE)?,
                    "aiWait":wait.map(|v| json!({"code":v["code"],"expiresAt":v["expiresAt"]})),
                    "streaming":streaming
                }));
            }
        }
        Ok(json!({"tasks":tasks,"select":selected.0.swap(0, Ordering::AcqRel)}))
    })
}

// Keep transfer of preview frames off the database polling path. A missing
// entry clears the image, null means the page has not produced another frame.
#[tauri::command]
pub async fn preview_frames(
    window: WebviewWindow,
    account: State<'_, Account>,
    session_id: String,
    workers: State<'_, Workers>,
    visible: Vec<i64>,
) -> Result<Value, String> {
    if window.label() != LABEL || visible.len() > 4 {
        return Err(UNAVAILABLE.into());
    }
    account.access(&session_id, |_| {
        let mut runs = workers.0.lock().map_err(|_| LOCK)?;
        let mut images = json!({});
        for (&id, run) in runs.iter_mut() {
            let Some(slot) = &run.preview else { continue };
            let mut frame = slot.lock().map_err(|_| LOCK)?;
            if !visible.contains(&id) || run.stopping {
                if frame.subscribed {
                    let _ = run.input.write_all(b"preview-off\n");
                    *frame = Frame::default();
                }
                continue;
            }
            if run.input.write_all(b"preview\n").is_err() {
                continue;
            }
            frame.subscribed = true;
            if !frame.failed {
                let image = frame
                    .image
                    .take()
                    .filter(|(time, _)| time.elapsed() < Duration::from_secs(2));
                #[cfg(debug_assertions)]
                if image.is_some() {
                    let (start, count) = frame.rate.get_or_insert((Instant::now(), 0));
                    *count += 1;
                    if start.elapsed() >= Duration::from_secs(5) {
                        eprintln!(
                            "preview #{id} {:.1} fps",
                            (*count - 1) as f64 / start.elapsed().as_secs_f64()
                        );
                        *start = Instant::now();
                        *count = 1;
                    }
                }
                images[id.to_string()] = json!(image.map(|(_, data)| data));
            }
        }
        Ok(images)
    })
}
