use super::{hex, set_status, Slot, Status, Target};
use crate::{
    jobs::{exclusive, profile_released, worker_command},
    platform_accounts,
    session::{self, Connected},
};
use rusqlite::Connection;
use serde_json::{json, Value};
use std::{
    io::{BufRead, BufReader, Read, Write},
    process::{Child, ChildStdin, Stdio},
    sync::mpsc,
    thread,
    time::{Duration, Instant},
};

const POLL: Duration = Duration::from_millis(100);
const RENEW: Duration = Duration::from_secs(5);

fn transport_status(error: &str) -> Status {
    match error {
        "account_paused" | platform_accounts::PAUSED => Status::AccountPaused,
        "inbox_in_use" => Status::InboxInUse,
        "network_interrupted" | session::UNAVAILABLE | session::LINK => Status::NetworkInterrupted,
        _ => Status::AuthorizationLost,
    }
}

fn grant(current: &Connected, request: Value) -> Result<(Value, Instant), Status> {
    let sent = Instant::now();
    let reply = session::send(&current.pipe, request).map_err(|error| transport_status(&error))?;
    Ok((reply, sent))
}

fn lease(current: &Connected, reply: &Value, sent: Instant) -> Result<Instant, Status> {
    if !current.matches_reply(reply) {
        return Err(Status::AuthorizationLost);
    }
    let millis = reply["leaseMs"]
        .as_u64()
        .filter(|ms| (1..=90_000).contains(ms))
        .ok_or(Status::AuthorizationLost)?;
    let deadline = sent + Duration::from_millis(millis);
    if deadline <= Instant::now() {
        return Err(Status::LeaseExpired);
    }
    Ok(deadline)
}

fn frame(
    input: &mut ChildStdin,
    op: &str,
    deadline: Instant,
    script: Option<Value>,
) -> Result<(), Status> {
    let lease_ms = deadline
        .saturating_duration_since(Instant::now())
        .as_millis() as u64;
    if !(1..=90_000).contains(&lease_ms) {
        return Err(Status::LeaseExpired);
    }
    let data = match script {
        Some(mut script) => {
            script["op"] = json!(op);
            script["leaseMs"] = json!(lease_ms);
            script
        }
        None => json!({"op":op,"leaseMs":lease_ms}),
    };
    let mut bytes = serde_json::to_vec(&data).map_err(|_| Status::AuthorizationLost)?;
    if bytes.len() >= 2 * 1024 * 1024 {
        return Err(Status::AuthorizationLost);
    }
    bytes.push(b'\n');
    input.write_all(&bytes).map_err(|_| Status::Interrupted)
}

pub(super) fn release_frame(ticket: &str) -> Value {
    json!({"op":"inbox_release","ticket":ticket})
}

fn release(current: &Connected, ticket: &str) {
    if !session::send(&current.pipe, release_frame(ticket))
        .is_ok_and(|reply| current.matches_session(&reply) && reply["ok"] == true)
    {
        eprintln!("inbox: authorization_lost");
    }
}

fn stop_requested(current: &Connected, slot: &Slot) -> Result<(), Status> {
    if let Some(reason) = slot.requested() {
        return Err(reason);
    }
    if current.closing() {
        return Err(Status::Stopped);
    }
    Ok(())
}

pub(super) fn supervise(
    db: &Connection,
    current: &Connected,
    target: &Target,
    slot: &Slot,
    dir: std::path::PathBuf,
    listened: &mut bool,
) -> Result<Status, Status> {
    stop_requested(current, slot)?;
    let guard =
        exclusive(&current.store, "douyin", &target.local).map_err(|_| Status::Interrupted)?;
    if !profile_released(&current.store, "douyin", &target.local, None) {
        return Err(Status::Interrupted);
    }
    set_status(db, target, Status::Starting).map_err(|_| Status::Interrupted)?;
    let (mut verify, sent) = grant(
        current,
        json!({"op":"platform_login","platform":"douyin","mode":"verify"}),
    )?;
    let verify_deadline = lease(current, &verify, sent)?;
    let account_ticket = verify["ticket"]
        .as_str()
        .filter(|id| hex(id, 32))
        .ok_or(Status::AuthorizationLost)?
        .to_owned();
    let sha = verify["scripts"]["sha256"]
        .as_str()
        .filter(|id| hex(id, 64))
        .ok_or(Status::AuthorizationLost)?
        .to_owned();
    let version = verify["scriptVersion"]
        .as_i64()
        .filter(|value| *value > 0)
        .ok_or(Status::AuthorizationLost)?;
    stop_requested(current, slot)?;
    let mut command = worker_command(dir.join(if cfg!(windows) { "node.exe" } else { "node" }));
    for key in [
        "DEBUG",
        "DEBUG_COLORS",
        "PWDEBUG",
        "PWDEBUGIMPL",
        "PW_TEST_SCREENSHOT_NO_FONTS_READY",
    ] {
        command.env_remove(key);
    }
    let mut child = command
        .arg(dir.join("worker.js"))
        .arg(&current.store.0)
        .arg("--inbox")
        .arg(&target.local)
        .arg(&target.server)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| Status::Interrupted)?;
    let started = Instant::now();
    let (sender, output) = mpsc::sync_channel(8);
    if let Some(stdout) = child.stdout.take() {
        thread::spawn(move || {
            let mut reader = BufReader::new(stdout);
            loop {
                let mut line = String::new();
                let read = reader.by_ref().take(48).read_line(&mut line);
                if matches!(read, Ok(0)) {
                    break;
                }
                let status = read
                    .ok()
                    .and_then(|_| line.strip_suffix('\n'))
                    .and_then(Status::parse);
                if sender.send(status).is_err() || status.is_none() {
                    break;
                }
            }
        });
    }
    let mut input = child.stdin.take();
    let mut ticket = None;
    let verify_request = json!({"op":"account_lease","ticket":account_ticket,"sha256":sha});
    let result = input.as_mut().ok_or(Status::Interrupted).and_then(|input| {
        stop_requested(current, slot)?;
        if started.elapsed() >= Duration::from_secs(15) {
            return Err(Status::VerifyFailed);
        }
        frame(
            input,
            "verify",
            verify_deadline.min(started + Duration::from_secs(330)),
            Some(json!({"scriptVersion":version,"scripts":verify["scripts"].take()})),
        )?;
        listen(
            db,
            current,
            target,
            slot,
            input,
            &output,
            started,
            verify_deadline,
            &verify_request,
            &mut ticket,
            listened,
        )
    });
    if let (Err(reason), Some(input)) = (result, input.as_mut()) {
        let _ = writeln!(input, "{}", reason.control());
    }
    drop(input);
    let (exit_clean, terminal) = reap(&mut child, &output);
    if let Some(ticket) = ticket {
        release(current, &ticket);
    }
    let provisional = terminal
        .filter(|status| status.requires_verification() || *status == Status::AccountPaused)
        .unwrap_or_else(|| result.unwrap_or_else(|status| status));
    let mut waiting = false;
    while !profile_released(&current.store, "douyin", &target.local, None) {
        if !waiting {
            waiting = true;
            let status =
                if provisional.requires_verification() || provisional == Status::AccountPaused {
                    provisional
                } else {
                    Status::CleanupFailed
                };
            if set_status(db, target, status).is_err() {
                eprintln!("inbox: interrupted");
            }
        }
        thread::sleep(POLL);
    }
    drop(guard);
    if exit_clean == Some(2) {
        eprintln!("inbox: cleanup_failed");
    }
    Ok(provisional)
}

fn listen(
    db: &Connection,
    current: &Connected,
    target: &Target,
    slot: &Slot,
    input: &mut ChildStdin,
    output: &mpsc::Receiver<Option<Status>>,
    started: Instant,
    mut deadline: Instant,
    verify_request: &Value,
    ticket: &mut Option<String>,
    listened: &mut bool,
) -> Result<Status, Status> {
    let verify_end = started + Duration::from_secs(330);
    deadline = deadline.min(verify_end);
    let next = |deadline: Instant| {
        Instant::now() + RENEW.min(deadline.saturating_duration_since(Instant::now()) / 2)
    };
    let mut renew_at = next(deadline);
    loop {
        stop_requested(current, slot)?;
        if Instant::now() >= deadline {
            return Err(Status::LeaseExpired);
        }
        match output.recv_timeout(POLL.min(deadline.saturating_duration_since(Instant::now()))) {
            Ok(Some(Status::Verified)) if ticket.is_none() => {
                stop_requested(current, slot)?;
                let (reply, sent) =
                    grant(current, json!({"op":"inbox_claim","account":target.server}))?;
                *ticket = reply["ticket"]
                    .as_str()
                    .filter(|id| hex(id, 32))
                    .map(str::to_owned);
                if ticket.is_none() {
                    return Err(Status::AuthorizationLost);
                }
                if Instant::now() >= deadline {
                    return Err(Status::LeaseExpired);
                }
                stop_requested(current, slot)?;
                deadline = lease(current, &reply, sent)?;
                frame(input, "listen", deadline, None)?;
                renew_at = next(deadline);
            }
            Ok(Some(Status::Listening)) if ticket.is_some() && !*listened => {
                *listened = true;
                set_status(db, target, Status::Listening).map_err(|_| Status::Interrupted)?;
            }
            Ok(Some(status)) if terminal(status) => return Ok(status),
            Ok(_) | Err(mpsc::RecvTimeoutError::Disconnected) => return Err(Status::Interrupted),
            Err(mpsc::RecvTimeoutError::Timeout) => {}
        }
        if Instant::now() >= renew_at {
            stop_requested(current, slot)?;
            let (op, request) = if let Some(ticket) = ticket.as_ref() {
                ("inbox_lease", json!({"op":"inbox_renew","ticket":ticket}))
            } else {
                ("verify_lease", verify_request.clone())
            };
            let (reply, sent) = grant(current, request)?;
            if Instant::now() >= deadline {
                return Err(Status::LeaseExpired);
            }
            stop_requested(current, slot)?;
            deadline = lease(current, &reply, sent)?;
            if ticket.is_none() {
                deadline = deadline.min(verify_end);
            }
            frame(input, op, deadline, None)?;
            renew_at = next(deadline);
        }
    }
}

fn terminal(status: Status) -> bool {
    !matches!(
        status,
        Status::Starting
            | Status::Verified
            | Status::Listening
            | Status::Waiting
            | Status::CleanupFailed
    )
}

fn reap(
    child: &mut Child,
    output: &mpsc::Receiver<Option<Status>>,
) -> (Option<i32>, Option<Status>) {
    let mut terminal_status = None;
    loop {
        if let Ok(Some(status)) = child.try_wait() {
            while let Ok(line) = output.recv_timeout(POLL) {
                if let Some(state) = line.filter(|state| terminal(*state)) {
                    terminal_status = Some(state);
                }
            }
            return (status.code(), terminal_status);
        }
        match output.recv_timeout(POLL) {
            Ok(Some(status)) if terminal(status) => terminal_status = Some(status),
            Err(mpsc::RecvTimeoutError::Disconnected) => thread::sleep(POLL),
            _ => {}
        }
    }
}
