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
const CONTROL_WAIT: Duration = Duration::from_secs(3);
const STOP_GRACE: Duration = Duration::from_secs(4);
const SHUTDOWN_PROFILE_WAIT: Duration = Duration::from_secs(3);

fn transport_status(error: &str) -> Status {
    match error {
        "account_paused" | platform_accounts::PAUSED => Status::AccountPaused,
        "inbox_in_use" => Status::InboxInUse,
        "network_interrupted" | session::UNAVAILABLE => Status::NetworkInterrupted,
        "authorization_lost" | session::LOCKED => Status::AuthorizationLost,
        "lease_expired" => Status::LeaseExpired,
        _ => Status::Interrupted,
    }
}

fn grant(current: &Connected, request: Value) -> Result<(Value, Instant), Status> {
    let sent = Instant::now();
    let reply = session::send(&current.pipe, request).map_err(|error| transport_status(&error))?;
    Ok((reply, sent))
}

fn lease(current: &Connected, reply: &Value, sent: Instant) -> Result<Instant, Status> {
    if !current.matches_session(reply) {
        return Err(Status::AuthorizationLost);
    }
    if !current.matches_reply(reply) {
        return Err(Status::Interrupted);
    }
    let millis = reply["leaseMs"]
        .as_u64()
        .filter(|ms| (1..=90_000).contains(ms))
        .ok_or(Status::Interrupted)?;
    let deadline = sent + Duration::from_millis(millis);
    if deadline <= Instant::now() {
        return Err(Status::LeaseExpired);
    }
    Ok(deadline)
}

struct ControlFrame {
    bytes: Vec<u8>,
    written: Option<mpsc::Sender<bool>>,
}

fn control_writer(mut input: ChildStdin) -> mpsc::SyncSender<ControlFrame> {
    let (control, frames) = mpsc::sync_channel::<ControlFrame>(1);
    thread::spawn(move || {
        while let Ok(frame) = frames.recv() {
            let ok = input.write_all(&frame.bytes).is_ok();
            if let Some(written) = frame.written {
                let _ = written.send(ok);
            }
            if !ok {
                break;
            }
        }
    });
    control
}

fn frame(
    input: &mpsc::SyncSender<ControlFrame>,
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
    let mut bytes = serde_json::to_vec(&data).map_err(|_| Status::Interrupted)?;
    if bytes.len() >= 2 * 1024 * 1024 {
        return Err(Status::Interrupted);
    }
    bytes.push(b'\n');
    let (written, result) = mpsc::channel();
    input
        .try_send(ControlFrame {
            bytes,
            written: Some(written),
        })
        .map_err(|_| Status::Interrupted)?;
    match result.recv_timeout(CONTROL_WAIT.min(deadline.saturating_duration_since(Instant::now()))) {
        Ok(true) if Instant::now() < deadline => Ok(()),
        _ if Instant::now() >= deadline => Err(Status::LeaseExpired),
        _ => Err(Status::Interrupted),
    }
}

pub(super) fn release_frame(ticket: &str) -> Value {
    json!({"op":"inbox_release","ticket":ticket})
}

fn release(current: &Connected, ticket: &str) {
    match session::send(&current.pipe, release_frame(ticket)) {
        Ok(reply) if current.matches_session(&reply) && reply["ok"] == true => {}
        Ok(_) => eprintln!("inbox: interrupted"),
        Err(error) => eprintln!("inbox: {}", transport_status(&error).code()),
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
        .ok_or(Status::Interrupted)?
        .to_owned();
    let sha = verify["scripts"]["sha256"]
        .as_str()
        .filter(|id| hex(id, 64))
        .ok_or(Status::VerifyFailed)?
        .to_owned();
    let version = verify["scriptVersion"]
        .as_i64()
        .filter(|value| *value > 0)
        .ok_or(Status::VerifyFailed)?;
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
    let input = child.stdin.take().map(control_writer);
    let mut ticket = None;
    let verify_request = json!({"op":"account_lease","ticket":account_ticket,"sha256":sha});
    let result = input.as_ref().ok_or(Status::Interrupted).and_then(|input| {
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
    if let (Err(reason), Some(input)) = (result, input.as_ref()) {
        let _ = input.try_send(ControlFrame {
            bytes: format!("{}\n", reason.control()).into_bytes(),
            written: None,
        });
    }
    drop(input);
    let (exit_code, terminal) = reap(&mut child, &output);
    if let Some(ticket) = ticket {
        release(current, &ticket);
    }
    let provisional = terminal
        .filter(|status| status.requires_verification() || *status == Status::AccountPaused)
        .unwrap_or_else(|| result.unwrap_or_else(|status| status));
    let cleanup_status = if provisional.requires_verification() || provisional == Status::AccountPaused {
        provisional
    } else {
        Status::CleanupFailed
    };
    let mut waiting = false;
    let mut shutdown_deadline = None;
    while !profile_released(&current.store, "douyin", &target.local, None) {
        if !waiting {
            waiting = true;
            if set_status(db, target, cleanup_status).is_err() {
                eprintln!("inbox: interrupted");
            }
        }
        if current.closing() {
            let deadline = shutdown_deadline
                .get_or_insert_with(|| Instant::now() + SHUTDOWN_PROFILE_WAIT);
            if Instant::now() >= *deadline {
                eprintln!("inbox: cleanup_failed");
                return Ok(cleanup_status);
            }
        }
        thread::sleep(POLL);
    }
    drop(guard);
    if exit_code == Some(2) {
        eprintln!("inbox: cleanup_failed");
    }
    Ok(provisional)
}

fn listen(
    db: &Connection,
    current: &Connected,
    target: &Target,
    slot: &Slot,
    input: &mpsc::SyncSender<ControlFrame>,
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
                    return Err(Status::Interrupted);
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
    let mut kill_at = Instant::now() + STOP_GRACE;
    loop {
        if let Ok(Some(status)) = child.try_wait() {
            let deadline = Instant::now() + POLL;
            while Instant::now() < deadline {
                let Ok(line) =
                    output.recv_timeout(deadline.saturating_duration_since(Instant::now()))
                else {
                    break;
                };
                if let Some(state) = line.filter(|state| terminal(*state)) {
                    terminal_status = Some(state);
                }
            }
            return (status.code(), terminal_status);
        }
        if Instant::now() >= kill_at {
            if child.kill().is_ok() {
                eprintln!("inbox: forced_stop");
            }
            kill_at = Instant::now() + POLL;
        }
        match output.recv_timeout(POLL) {
            Ok(Some(status)) if terminal(status) => terminal_status = Some(status),
            Err(mpsc::RecvTimeoutError::Disconnected) => thread::sleep(POLL),
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a3_review_unknown_transport_error_is_not_authorization_loss() {
        assert_eq!(
            transport_status("authorization_lost"),
            Status::AuthorizationLost
        );
        assert_eq!(transport_status("inbox_in_use"), Status::InboxInUse);
        assert_eq!(transport_status("account_paused"), Status::AccountPaused);
        assert_eq!(
            transport_status("network_interrupted"),
            Status::NetworkInterrupted
        );
        assert_eq!(
            transport_status("unexpected service reply"),
            Status::Interrupted
        );
    }

    #[cfg(unix)]
    #[test]
    fn a3_review_unresponsive_child_is_terminated_and_reaped() {
        let mut child = std::process::Command::new("/bin/sleep")
            .arg("7")
            .spawn()
            .unwrap();
        let (sender, output) = mpsc::channel();
        drop(sender);
        let (code, _) = reap(&mut child, &output);
        assert!(child.try_wait().unwrap().is_some());
        assert_eq!(code, None, "the child should be killed, not exit on its own");
    }
}
