use super::*;
use rusqlite::{params, Connection};
use std::{
    sync::mpsc,
    thread,
    time::{Duration, Instant},
};

const LOCAL: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const OTHER: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const SERVER: &str = "cccccccccccccccccccccccccccccccc";

fn inbox_db() -> Connection {
    let db = Connection::open_in_memory().unwrap();
    db.execute_batch("CREATE TABLE leads(subject TEXT)")
        .unwrap();
    db.execute_batch(include_str!("../../../../runner/inbox-schema.sql"))
        .unwrap();
    platform_accounts::migrate(&db).unwrap();
    db
}

#[test]
fn a3_draft_settings_change_clears_private_draft() {
    let db = inbox_db();
    let mut settings = Settings::default();
    settings.mode = "draft".into();
    settings.requirements = "reply".into();
    save_settings(&db, SERVER, &settings, 1).unwrap();
    db.execute("INSERT INTO inbox_drafts(account,conversation,last_server_id,version,state,body)
        VALUES(?,'chat','1',1,'pending','draft')", [SERVER]).unwrap();
    settings.requirements = "new requirement".into();
    save_settings(&db, SERVER, &settings, 2).unwrap();
    let draft: (String, Option<String>, Option<String>) = db.query_row(
        "SELECT state,body,reason FROM inbox_drafts", [], |row| row.try_into(),
    ).unwrap();
    assert_eq!(draft, ("obsolete".into(), None, Some("settings_changed".into())));
}

#[test]
fn inbox_same_account_yields_without_holding_the_registry_lock_and_can_resume() {
    let listeners = Listeners::default();
    let running = listeners.register(LOCAL).unwrap();
    thread::scope(|scope| {
        let (done, result) = mpsc::channel();
        let listeners = &listeners;
        scope.spawn(move || {
            done.send(listeners.handoff(LOCAL, 0, 2, Duration::from_secs(2)))
                .unwrap()
        });
        let deadline = Instant::now() + Duration::from_secs(1);
        while running.requested().is_none() && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(1));
        }
        assert_eq!(running.requested(), Some(Status::Stopped));
        assert!(!listeners.idle());
        assert!(result.try_recv().is_err());
        listeners.complete(LOCAL);
        assert_eq!(result.recv_timeout(Duration::from_secs(1)).unwrap(), Ok(()));
    });
    assert!(can_start(LOCAL, &[], 0, 1));
    assert!(!can_start(LOCAL, &[LOCAL.to_owned()], 0, 2));
    assert!(listeners.register(LOCAL).is_some());
}

#[test]
fn inbox_full_capacity_gives_one_window_to_foreground_and_times_out_without_forcing_release() {
    let listeners = Listeners::default();
    let first = listeners.register(LOCAL).unwrap();
    let second = listeners.register(OTHER).unwrap();
    assert_eq!(
        listeners.handoff("foreground", 0, 2, Duration::ZERO),
        Err(HANDOFF_TIMEOUT.into())
    );
    assert_eq!(first.requested(), Some(Status::Stopped));
    assert_eq!(second.requested(), None);
    assert!(!listeners.idle());
    listeners.complete(LOCAL);
    assert_eq!(
        listeners.handoff("foreground", 0, 2, Duration::ZERO),
        Ok(())
    );
}

#[test]
fn inbox_listener_is_not_a_busy_scheduled_job() {
    let workers = Workers::default();
    let slot = workers.1.register(LOCAL).unwrap();
    assert!(!super::super::is_active(&workers, LOCAL));
    assert!(!super::super::is_active(&workers, OTHER));
    let result = workers.1.handoff(LOCAL, 0, 1, Duration::ZERO);
    assert_eq!(slot.requested(), Some(Status::Stopped));
    assert_eq!(
        crate::workspace::schedule_launch_failure(&result.unwrap_err(), false),
        "failed"
    );
    workers.1.complete(LOCAL);
    assert_eq!(workers.1.handoff(LOCAL, 0, 1, Duration::ZERO), Ok(()));
}

#[test]
fn inbox_settings_validate_and_keep_activation_separate_from_temporary_stops() {
    let db = inbox_db();
    let mut settings = read_settings(&db, SERVER).unwrap();
    assert_eq!(settings, Settings::default());
    settings.mode = "draft".into();
    assert!(settings.clone().validated().is_err());
    settings.requirements = "业务介绍".into();
    let mut invalid = settings.clone();
    invalid.mode = "send".into();
    assert!(invalid.validated().is_err());
    let mut invalid = settings.clone();
    invalid.audience = "unknown".into();
    assert!(invalid.validated().is_err());
    let mut invalid = settings.clone();
    invalid.requirements = "字".repeat(1001);
    assert!(invalid.validated().is_err());
    let mut invalid = settings.clone();
    invalid.human_words = vec!["词".into(); 51];
    assert!(invalid.validated().is_err());
    let mut invalid = settings.clone();
    invalid.human_words = vec![" ".into()];
    assert!(invalid.validated().is_err());
    let mut invalid = settings.clone();
    invalid.human_words = vec!["词".repeat(41)];
    assert!(invalid.validated().is_err());
    let mut invalid = settings.clone();
    invalid.quiet_start = "24:00".into();
    assert!(invalid.validated().is_err());
    let mark = || -> (String, i64, i64, i64) {
        db.query_row("SELECT activation,activated_at,last_active,version FROM inbox_settings WHERE account=?", [SERVER], |row| row.try_into()).unwrap()
    };
    assert!(save_settings(&db, SERVER, &settings, 100).unwrap());
    assert_eq!(mark(), (String::from("first"), 100_i64, 0_i64, 1_i64));
    db.execute(
        "UPDATE inbox_settings SET last_active=? WHERE account=?",
        params![120, SERVER],
    )
    .unwrap();
    assert!(!save_settings(&db, SERVER, &settings, 130).unwrap());
    settings.requirements = "新要求".into();
    assert!(save_settings(&db, SERVER, &settings, 140).unwrap());
    assert_eq!(mark(), (String::from("first"), 100, 120, 2));
    settings.mode = "off".into();
    save_settings(&db, SERVER, &settings, 150).unwrap();
    settings.mode = "draft".into();
    save_settings(&db, SERVER, &settings, 200).unwrap();
    assert_eq!(mark(), (String::from("reopen"), 200, 0, 4));
}

#[test]
fn inbox_settings_require_a_verified_douyin_account_and_use_its_a1_key() {
    let db = inbox_db();
    db.execute_batch("CREATE TABLE platform_accounts(id TEXT PRIMARY KEY,platform TEXT,removed INTEGER,owner TEXT,verified_at INTEGER)").unwrap();
    db.execute(
        "INSERT INTO platform_account_policies VALUES(?,?,0,'',200,50,50,50,100,1)",
        params![LOCAL, SERVER],
    )
    .unwrap();
    db.execute(
        "INSERT INTO platform_accounts VALUES(?,'douyin',0,'11',0)",
        [LOCAL],
    )
    .unwrap();
    assert!(settings_account(&db, LOCAL).is_err());
    db.execute(
        "UPDATE platform_accounts SET verified_at=1 WHERE id=?",
        [LOCAL],
    )
    .unwrap();
    assert_eq!(settings_account(&db, LOCAL).unwrap(), SERVER);
    assert!(settings_account(&db, SERVER).is_err());
    db.execute(
        "UPDATE platform_accounts SET platform='xhs' WHERE id=?",
        [LOCAL],
    )
    .unwrap();
    assert!(settings_account(&db, LOCAL).is_err());
    db.execute(
        "UPDATE platform_accounts SET platform='douyin',removed=1 WHERE id=?",
        [LOCAL],
    )
    .unwrap();
    assert!(settings_account(&db, LOCAL).is_err());
}

#[test]
fn inbox_verification_and_paused_revision_block_retries_until_recovery() {
    assert!(!eligible(true, false, 8, None));
    assert!(!eligible(false, true, 8, None));
    assert!(!eligible(false, false, 8, Some(8)));
    assert!(eligible(false, false, 9, Some(8)));
    assert_eq!(retry_delay(Status::AccountPaused, 0), None);
    assert_eq!(retry_delay(Status::VerificationRequired, 0), None);
    assert_eq!(
        retry_delay(Status::SettingsChanged, 0),
        Some(Duration::ZERO)
    );
    assert!(retry_delay(Status::InboxInUse, 0) > retry_delay(Status::NetworkInterrupted, 0));
    assert!(
        retry_delay(Status::NetworkInterrupted, 1) > retry_delay(Status::NetworkInterrupted, 0)
    );
    assert_eq!(
        retry_delay(Status::NetworkInterrupted, 40),
        retry_delay(Status::NetworkInterrupted, 41)
    );
}

#[test]
fn inbox_paused_policy_requests_stop_and_only_a_new_enabled_revision_recovers() {
    let db = inbox_db();
    let settings = Settings {
        mode: "draft".into(),
        requirements: "业务".into(),
        ..Settings::default()
    };
    save_settings(&db, SERVER, &settings, 100).unwrap();
    let listeners = Listeners::default();
    let slot = listeners.register(LOCAL).unwrap();
    let mut target = Target {
        local: LOCAL.into(),
        server: SERVER.into(),
        version: 1,
        policy_revision: 8,
    };
    assert!(!enforce_policy(&db, &target, Some(&slot), false, true, None).unwrap());
    assert_eq!(slot.requested(), Some(Status::AccountPaused));
    listeners.remember(&db, &target, Status::AccountPaused, true);
    listeners.complete(LOCAL);
    let revision: Option<u64> = scalar(
        &db,
        "SELECT paused_revision FROM inbox_settings WHERE account=?",
        [SERVER],
    )
    .unwrap();
    assert_eq!(revision, Some(8));
    assert!(!enforce_policy(&db, &target, None, false, false, revision).unwrap());
    target.policy_revision = 9;
    assert!(enforce_policy(&db, &target, None, false, false, revision).unwrap());
    confirm_enabled(&db, SERVER).unwrap();
    assert_eq!(
        scalar::<Option<u64>>(
            &db,
            "SELECT paused_revision FROM inbox_settings WHERE account=?",
            [SERVER]
        )
        .unwrap(),
        None
    );
}

#[test]
fn inbox_foreground_challenge_stays_blocked_until_explicit_verification_succeeds() {
    let db = inbox_db();
    save_settings(&db, SERVER, &Settings::default(), 100).unwrap();
    db.execute_batch("CREATE TABLE jobs(id INTEGER PRIMARY KEY,state TEXT,verified INTEGER,stage TEXT,verification_seen INTEGER);
        INSERT INTO jobs VALUES(1,'failed',0,'平台要求验证',1),(2,'failed',0,'核验失败',0),
        (3,'done',1,'授权成功',0),(4,'done',1,'采集完成',1)").unwrap();
    let listeners = Listeners::default();
    let blocked = || {
        scalar::<bool>(
            &db,
            "SELECT verification_required FROM inbox_settings WHERE account=?",
            [SERVER],
        )
        .unwrap()
    };
    foreground_result(&db, &listeners, LOCAL, SERVER, 1, false, true).unwrap();
    assert!(blocked());
    foreground_result(&db, &listeners, LOCAL, SERVER, 2, true, true).unwrap();
    assert!(blocked());
    foreground_result(&db, &listeners, LOCAL, SERVER, 4, false, true).unwrap();
    assert!(blocked());
    foreground_result(&db, &listeners, LOCAL, SERVER, 3, true, false).unwrap();
    assert!(blocked());
    foreground_result(&db, &listeners, LOCAL, SERVER, 3, true, true).unwrap();
    assert!(!blocked());
}

#[test]
fn inbox_shutdown_waits_for_release_attempt_and_profile_cleanup() {
    let listeners = Listeners::default();
    let running = listeners.register(LOCAL).unwrap();
    assert_eq!(
        listeners.stop_all(Duration::ZERO),
        Err(HANDOFF_TIMEOUT.into())
    );
    assert_eq!(running.requested(), Some(Status::Stopped));
    let frame = process::release_frame(SERVER);
    assert_eq!(
        frame,
        serde_json::json!({"op":"inbox_release","ticket":SERVER})
    );
    assert!(!listeners.idle());
    listeners.complete(LOCAL);
    assert_eq!(listeners.stop_all(Duration::ZERO), Ok(()));
}

#[test]
fn a3_review_completed_collection_does_not_block_listener() {
    let db = inbox_db();
    let settings = Settings {
        mode: "draft".into(),
        requirements: "业务介绍".into(),
        ..Settings::default()
    };
    save_settings(&db, SERVER, &settings, 100).unwrap();
    db.execute_batch("CREATE TABLE jobs(id INTEGER PRIMARY KEY,state TEXT,verified INTEGER,stage TEXT,verification_seen INTEGER);
        INSERT INTO jobs VALUES(1,'done',1,'采集完成',1)").unwrap();
    foreground_result(&db, &Listeners::default(), LOCAL, SERVER, 1, false, true).unwrap();
    assert!(!scalar::<bool>(
        &db,
        "SELECT verification_required FROM inbox_settings WHERE account=?",
        [SERVER]
    )
    .unwrap());
}

#[test]
fn a3_review_foreground_does_not_create_unsaved_settings() {
    let db = inbox_db();
    db.execute_batch("CREATE TABLE jobs(id INTEGER PRIMARY KEY,state TEXT,verified INTEGER,stage TEXT,verification_seen INTEGER);
        INSERT INTO jobs VALUES(1,'failed',0,'平台要求验证',1),(2,'done',1,'授权成功',0)").unwrap();
    let listeners = Listeners::default();
    let count = || scalar::<i64>(&db, "SELECT count(*) FROM inbox_settings", []).unwrap();
    foreground_result(&db, &listeners, LOCAL, SERVER, 2, true, true).unwrap();
    assert_eq!(count(), 0, "verification success must not create settings");
    foreground_result(&db, &listeners, LOCAL, SERVER, 1, false, false).unwrap();
    assert_eq!(count(), 0, "verification failure must not create settings");
}

#[test]
fn a3_review_authorization_loss_can_retry_without_a_new_login() {
    let delay = retry_delay(Status::AuthorizationLost, 0).expect("authorization loss must retry");
    assert!(delay >= Duration::from_secs(30));
    assert!(delay > retry_delay(Status::NetworkInterrupted, 0).unwrap());
}
