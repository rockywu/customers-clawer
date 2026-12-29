use super::{jobs, session, workspace};
use chrono::{DateTime, Duration, NaiveDate, Utc};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::HashMap;

const STORE: &str = "无法读写本机平台账号策略。";
const SYNC: &str = "平台账号同步失败，请检查服务连接后重试。";
pub(super) const MISSING: &str = "本次同步未返回该平台账号，请重新同步后重试。";
const INVALID_ACCOUNT: &str = "平台账号资料不符合登记要求，请重新核验。";
pub(super) const PAUSED: &str = "该账号已被管理员停用";

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Limits {
    pub lead: u16,
    comment: u16,
    message: u16,
    interval_min: u16,
    interval_max: u16,
}

#[derive(Deserialize)]
pub(super) struct Policy {
    pub id: String,
    pub paused: bool,
    pub reason: String,
    pub limits: Limits,
    pub(super) revision: u64,
}

pub(super) fn migrate(db: &Connection) -> Result<(), String> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS platform_account_policies(
        account_id TEXT PRIMARY KEY, server_id TEXT NOT NULL, paused INTEGER NOT NULL, reason TEXT NOT NULL,
        lead INTEGER NOT NULL, comment INTEGER NOT NULL, message INTEGER NOT NULL,
        interval_min INTEGER NOT NULL, interval_max INTEGER NOT NULL, revision INTEGER NOT NULL
    );").map_err(|_| STORE.into())
}

pub(super) fn read(db: &Connection, account: &str) -> Result<Option<Policy>, String> {
    db.query_row(
        "SELECT server_id,paused,reason,lead,comment,message,interval_min,interval_max,revision
        FROM platform_account_policies WHERE account_id=?",
        [account],
        |row| {
            Ok(Policy {
                id: row.get(0)?,
                paused: row.get(1)?,
                reason: row.get(2)?,
                revision: row.get(8)?,
                limits: Limits {
                    lead: row.get(3)?,
                    comment: row.get(4)?,
                    message: row.get(5)?,
                    interval_min: row.get(6)?,
                    interval_max: row.get(7)?,
                },
            })
        },
    )
    .optional()
    .map_err(|_| STORE.into())
}

pub(super) fn beijing_day(now: DateTime<Utc>) -> NaiveDate {
    (now + Duration::hours(8)).date_naive()
}

pub(super) type LeadUsage = HashMap<(String, String), i64>;

pub(super) fn today_saved(db: &Connection, day: NaiveDate) -> Result<LeadUsage, String> {
    let start = day.and_time(chrono::NaiveTime::MIN).and_utc().timestamp() - 8 * 3600;
    let end = start + 86_400;
    let mut stmt = db
        .prepare(
            "SELECT job,count(*),count(json_extract(detail,'$.observed')) FROM leads
        WHERE json_extract(detail,'$.observed') IS NULL OR
        json_extract(detail,'$.observed') BETWEEN ? AND ? GROUP BY job",
        )
        .map_err(|_| STORE)?;
    let rows = stmt
        .query_map(params![start * 1000, end * 1000 - 1], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                (row.get::<_, i64>(1)?, row.get::<_, i64>(2)?),
            ))
        })
        .map_err(|_| STORE)?;
    let by_job = rows
        .collect::<Result<HashMap<_, _>, _>>()
        .map_err(|_| STORE)?;
    let mut totals = HashMap::new();
    if !by_job.is_empty() {
        let mut stmt = db
            .prepare("SELECT id,platform,owner,created FROM jobs WHERE owner IS NOT NULL")
            .map_err(|_| STORE)?;
        let mut rows = stmt.query([]).map_err(|_| STORE)?;
        while let Some(row) = rows.next().map_err(|_| STORE)? {
            let (job, platform, owner, created): (i64, String, String, i64) =
                row.try_into().map_err(|_| STORE)?;
            if let Some(&(total, observed)) = by_job.get(&job) {
                let count = if (start..end).contains(&created) {
                    total
                } else {
                    observed
                };
                *totals.entry((platform, owner)).or_default() += count;
            }
        }
    }
    Ok(totals)
}

#[derive(Serialize)]
pub(super) struct Usage {
    lead: i64,
    comment: i64,
    message: i64,
}

pub(super) fn usage(
    db: &Connection,
    day: NaiveDate,
    lead: i64,
    server_id: Option<&str>,
) -> Result<Usage, String> {
    let count = |action| -> Result<i64, String> {
        let Some(server_id) = server_id else {
            return Ok(0);
        };
        let value: Option<String> = jobs::scalar(
            db,
            "SELECT value FROM workspace_meta WHERE key=?",
            [format!("delivery-day:{day}:{server_id}:{action}")],
        )
        .optional()
        .map_err(|_| STORE)?;
        value
            .as_deref()
            .unwrap_or("0")
            .parse::<i64>()
            .ok()
            .filter(|count| *count >= 0)
            .ok_or(STORE.into())
    };
    Ok(Usage {
        lead,
        comment: count("comment")?,
        message: count("message")?,
    })
}

struct AccountRow {
    id: String,
    platform: String,
    owner: String,
    nickname: String,
    verified_at: i64,
}

fn previous_server_id(db: &Connection, row: &AccountRow) -> Result<Option<String>, String> {
    if let Some(policy) = read(db, &row.id)? {
        return Ok(Some(policy.id));
    }
    let mut stmt = db.prepare("SELECT id FROM platform_accounts WHERE platform=? AND owner=? AND removed=1 ORDER BY rowid DESC")
        .map_err(|_| STORE)?;
    let ids = stmt
        .query_map(params![row.platform, row.owner], |record| {
            record.get::<_, String>(0)
        })
        .map_err(|_| STORE)?;
    for id in ids {
        if let Some(policy) = read(db, &id.map_err(|_| STORE)?)? {
            return Ok(Some(policy.id));
        }
    }
    Ok(None)
}

#[derive(Deserialize)]
struct SyncedAccount {
    platform: String,
    owner: String,
    #[serde(flatten)]
    policy: Policy,
}

fn save_response(
    db: &Connection,
    batch: &[AccountRow],
    response: serde_json::Value,
) -> Result<HashMap<String, Policy>, String> {
    let rows: Vec<SyncedAccount> = serde_json::from_value(response).map_err(|_| SYNC)?;
    let mut matched = HashMap::new();
    for row in rows {
        let account = batch
            .iter()
            .find(|account| account.platform == row.platform && account.owner == row.owner)
            .ok_or(SYNC)?;
        let policy = row.policy;
        let limits = &policy.limits;
        if policy.id.len() != 32
            || !policy
                .id
                .bytes()
                .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
            || policy.reason.chars().count() > 160
            || policy.revision == 0
            || policy.revision > i64::MAX as u64
            || limits.lead > 10_000
            || limits.comment > 200
            || limits.message > 200
            || !(50..=3600).contains(&limits.interval_min)
            || !(limits.interval_min..=7200).contains(&limits.interval_max)
            || matched.values().any(|other: &Policy| other.id == policy.id)
            || matched.insert(account.id.clone(), policy).is_some()
        {
            return Err(SYNC.into());
        }
    }
    let tx = db.unchecked_transaction().map_err(|_| STORE)?;
    for (account, policy) in &matched {
        let limits = &policy.limits;
        tx.execute("INSERT INTO platform_account_policies VALUES(?,?,?,?,?,?,?,?,?,?)
            ON CONFLICT(account_id) DO UPDATE SET server_id=excluded.server_id,paused=excluded.paused,
            reason=excluded.reason,lead=excluded.lead,comment=excluded.comment,message=excluded.message,
            interval_min=excluded.interval_min,interval_max=excluded.interval_max,revision=excluded.revision",
            params![account,policy.id,policy.paused,policy.reason,limits.lead,limits.comment,limits.message,
                limits.interval_min,limits.interval_max,policy.revision]).map_err(|_| STORE)?;
        jobs::confirm_renewal_stop(&tx, account, policy.paused).map_err(|_| STORE)?;
    }
    tx.commit().map_err(|_| STORE)?;
    Ok(matched)
}

fn sync(
    current: &session::Connected,
    db: &Connection,
    selected: Option<&[String]>,
) -> Result<HashMap<String, Policy>, String> {
    let _serial = current.policy_sync.lock().map_err(|_| SYNC)?;
    let tx = db.unchecked_transaction().map_err(|_| STORE)?;
    let accounts = {
        let mut stmt = tx
            .prepare(
                "SELECT id,platform,owner,coalesce(nickname,''),verified_at FROM platform_accounts
            WHERE removed=0 AND owner IS NOT NULL AND verified_at>0 ORDER BY id",
            )
            .map_err(|_| STORE)?;
        let rows = stmt
            .query_map([], |row| {
                Ok(AccountRow {
                    id: row.get(0)?,
                    platform: row.get(1)?,
                    owner: row.get(2)?,
                    nickname: row.get(3)?,
                    verified_at: row.get(4)?,
                })
            })
            .map_err(|_| STORE)?;
        let accounts = rows.collect::<Result<Vec<_>, _>>().map_err(|_| STORE)?;
        accounts
            .into_iter()
            .filter(|row| selected.is_none_or(|ids| ids.contains(&row.id)))
            .collect::<Vec<_>>()
    };
    let requested = accounts.len();
    let accounts = accounts
        .into_iter()
        .filter(|row| {
            matches!(row.platform.as_str(), "douyin" | "kuaishou" | "xhs")
                && !row.owner.is_empty()
                && row.owner.chars().count() <= 128
                && !row.owner.chars().any(char::is_control)
        })
        .collect::<Vec<_>>();
    let invalid = requested != accounts.len();
    if invalid && (selected.is_some() || accounts.is_empty()) {
        return Err(INVALID_ACCOUNT.into());
    }
    if accounts.is_empty() {
        return Ok(HashMap::new());
    }
    let day = beijing_day(Utc::now());
    let lead = today_saved(&tx, day)?;
    let mut records = Vec::with_capacity(accounts.len());
    for row in &accounts {
        let latest = workspace::latest_account_stage(&tx, &row.id)?;
        let health = match workspace::account_state(latest.as_ref(), row.verified_at) {
            "captcha" => "verify",
            "relogin" => "relogin",
            _ => "ok",
        };
        let used = usage(
            &tx,
            day,
            lead.get(&(row.platform.clone(), row.owner.clone()))
                .copied()
                .unwrap_or(0),
            previous_server_id(&tx, row)?.as_deref(),
        )?;
        let nickname = row
            .nickname
            .chars()
            .filter(|character| !character.is_control())
            .take(80)
            .collect::<String>();
        records.push(
            json!({"platform":row.platform,"owner":row.owner,"nickname":nickname,
            "verifiedAt":row.verified_at,"health":health,"day":day.to_string(),"used":used}),
        );
    }
    tx.commit().map_err(|_| STORE)?;
    let mut applied = HashMap::new();
    for (batch, records) in accounts.chunks(40).zip(records.chunks(40)) {
        let mut reply = session::send(
            &current.pipe,
            json!({"op":"sync_accounts","accounts":records}),
        )
        .map_err(|_| SYNC)?;
        let batch = save_response(db, batch, reply["accounts"].take())?;
        for policy in batch.values().filter(|policy| !policy.paused) {
            jobs::inbox::confirm_enabled(db, &policy.id)?;
        }
        applied.extend(batch);
    }
    if selected.is_none() && applied.len() != accounts.len() {
        return Err(MISSING.into());
    }
    if invalid {
        return Err(INVALID_ACCOUNT.into());
    }
    Ok(applied)
}

pub(super) fn sync_all(current: &session::Connected, db: &Connection) -> Result<(), String> {
    sync(current, db, None).map(|_| ())
}

pub(super) fn require(
    current: &session::Connected,
    db: &Connection,
    selected: &[String],
) -> Result<HashMap<String, Policy>, String> {
    let applied = sync(current, db, Some(selected))?;
    check_required(&applied, selected)?;
    Ok(applied)
}

fn check_required(applied: &HashMap<String, Policy>, selected: &[String]) -> Result<(), String> {
    for id in selected {
        if applied.get(id).ok_or(MISSING)?.paused {
            return Err(PAUSED.into());
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn policy_requires_a_current_match_and_stores_paused_before_rejecting_launch() {
        let db = Connection::open_in_memory().unwrap();
        migrate(&db).unwrap();
        db.execute_batch("CREATE TABLE jobs(id INTEGER PRIMARY KEY, account_id TEXT, state TEXT, stage TEXT, renewal_stop INTEGER);
            INSERT INTO jobs VALUES (1,'local','stopped','任务续期未获确认，已停止',0),
                                    (2,'local','stopped','任务续期未获确认，已停止',0);").unwrap();
        let local = "local".to_owned();
        let batch = [AccountRow {
            id: local.clone(),
            platform: "douyin".into(),
            owner: "owner".into(),
            nickname: String::new(),
            verified_at: 1,
        }];
        let mut response = json!({"id":"0123456789abcdef0123456789abcdef","platform":"douyin","owner":"owner",
            "paused":false,"reason":"","limits":{"lead":200,"comment":50,"message":50,"intervalMin":50,"intervalMax":100},
            "revision":1});
        let first = save_response(&db, &batch, json!([response])).unwrap();
        assert_eq!(check_required(&first, std::slice::from_ref(&local)), Ok(()));
        let empty = save_response(&db, &batch, json!([])).unwrap();
        assert_eq!(
            check_required(&empty, std::slice::from_ref(&local)),
            Err(MISSING.into())
        );
        response["owner"] = json!("different-owner");
        assert!(save_response(&db, &batch, json!([response])).is_err());
        response["owner"] = json!("owner");
        response["paused"] = json!(true);
        response["reason"] = json!("管理员停用测试");
        response["revision"] = json!(2);
        assert!(save_response(&db, &batch, json!([response, response])).is_err());
        assert!(!read(&db, &local).unwrap().unwrap().paused);
        db.execute("UPDATE jobs SET renewal_stop=1 WHERE id=1", []).unwrap();
        let updated = save_response(&db, &batch, json!([response])).unwrap();
        assert_eq!(
            check_required(&updated, std::slice::from_ref(&local)),
            Err(PAUSED.into())
        );
        assert_eq!(read(&db, &local).unwrap().unwrap().reason, "管理员停用测试");
        let stage: String = jobs::scalar(&db, "SELECT stage FROM jobs WHERE id=1 AND state='stopped'", []).unwrap();
        assert_eq!(stage, PAUSED);
        let unrelated: String = jobs::scalar(&db, "SELECT stage FROM jobs WHERE id=2 AND state='stopped'", []).unwrap();
        assert_eq!(unrelated, "任务续期未获确认，已停止");
    }

    #[test]
    fn daily_usage_counts_observed_leads_across_jobs_and_keeps_legacy_fallback() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch("CREATE TABLE jobs(id INTEGER, platform TEXT, owner TEXT, created INTEGER);
            CREATE TABLE leads(job INTEGER, detail TEXT);
            CREATE TABLE workspace_meta(key TEXT PRIMARY KEY,value TEXT NOT NULL);
            INSERT INTO jobs VALUES(1,'douyin','owner',unixepoch('2026-12-28 15:00:00')),
                (2,'douyin','owner',unixepoch('2026-12-28 18:00:00')),
                (3,'xhs','owner',unixepoch('2026-12-28 18:00:00'));
            INSERT INTO leads VALUES(1,json_object('observed',unixepoch('2026-12-28 15:59:59')*1000)),
                (1,json_object('observed',unixepoch('2026-12-28 16:00:00')*1000)),
                (2,NULL),(3,NULL);
            INSERT INTO workspace_meta VALUES ('delivery-day:2026-12-29:server:comment','3'),
                ('delivery-day:2026-12-29:server:message','4'),('delivery-day:2026-12-29','8');").unwrap();
        let now = "2026-12-28T16:00:00Z".parse::<DateTime<Utc>>().unwrap();
        let day = beijing_day(now);
        assert_eq!(day.to_string(), "2026-12-29");
        let saved = today_saved(&db, day).unwrap();
        let lead = saved[&("douyin".into(), "owner".into())];
        assert_eq!(
            json!(usage(&db, day, lead, Some("server")).unwrap()),
            json!({"lead":2,"comment":3,"message":4})
        );
        assert_eq!(saved[&("xhs".into(), "owner".into())], 1);
        assert_eq!(
            json!(usage(&db, day.succ_opt().unwrap(), 0, Some("server")).unwrap()),
            json!({"lead":0,"comment":0,"message":0})
        );
    }
}
