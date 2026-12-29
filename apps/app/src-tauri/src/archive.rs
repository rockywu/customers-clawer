use super::{
    jobs,
    session::{self, Connected},
};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
const STORE: &str = "读取线索来源失败";

pub fn migrate(db: &Connection) -> Result<(), String> {
    jobs::add_columns(db, "leads", &[
        ("detail", "TEXT"),
        ("local_reply", "TEXT"),
        ("local_path", "TEXT"),
        ("archive", "INTEGER NOT NULL DEFAULT 0"),
        ("workflow_pending", "INTEGER NOT NULL DEFAULT 0"),
        ("workflow_scenario", "INTEGER NOT NULL DEFAULT 0"),
        ("acquisition_attempt", "TEXT"),
    ]).map_err(|_| STORE)?;
    db.execute_batch(
        "CREATE INDEX IF NOT EXISTS pending_leads ON leads(archive,job) WHERE archive>=0;
 CREATE TABLE IF NOT EXISTS deliveries(
 platform TEXT NOT NULL,owner TEXT NOT NULL,subject TEXT NOT NULL,job INTEGER NOT NULL,
 PRIMARY KEY(platform,owner,subject));",
    )
    .map_err(|_| STORE)?;
    Ok(())
}

// Upload immutable rows after the worker finishes. Keep a retry time in SQLite,
// including when the application exits between server commit and local ACK.
pub fn sync(current: &Connected, db: &Connection) -> Result<(), String> {
    let Some((job,lead_attempt))=db.query_row("SELECT job,acquisition_attempt FROM leads WHERE workflow_pending=0 AND archive>=0 AND archive<=unixepoch() ORDER BY archive,job LIMIT 1",[],|r|Ok((r.get::<_,i64>(0)?,r.get::<_,Option<String>>(1)?))).optional().map_err(|_|STORE)? else{return Ok(())};
    let (state,acquisition,attempt,source):(String,Option<String>,Option<String>,String)=db.query_row(
 "SELECT state,acquisition_id,attempt_id,coalesce(json_extract(config,'$.source'),'') FROM jobs WHERE id=?",[job],|row| row.try_into()).map_err(|_|STORE)?;
    if state == "running" || state == "stopping" {
        db.execute(
            "UPDATE leads SET archive=unixepoch()+5 WHERE job=? AND archive>=0 AND archive<=unixepoch()",
            [job],
        )
        .map_err(|_| STORE)?;
        return Ok(());
    }
    let (Some(acquisition), Some(attempt)) = (acquisition, lead_attempt.clone().or(attempt)) else {
        db.execute(
            "UPDATE leads SET archive=-2 WHERE job=? AND archive>=0",
            [job],
        )
        .map_err(|_| STORE)?;
        return Ok(());
    };
    let mut stmt=db.prepare("SELECT rowid,subject,name,profile,source,comment_id,comment,coalesce(published,''),coalesce(detail,'{}'),archive FROM leads WHERE job=? AND acquisition_attempt IS ? AND workflow_pending=0 AND archive>=0 AND archive<=unixepoch() ORDER BY archive,rowid LIMIT 20").map_err(|_|STORE)?;
    let mut rows = stmt.query(params![job, lead_attempt]).map_err(|_| STORE)?;
    let mut ids = Vec::new();
    let mut batch = Vec::new();
    let mut entry = String::new();
    let mut bytes = 0;
    while let Some(r) = rows.next().map_err(|_| STORE)? {
        let col = |i: usize| r.get::<_, String>(i).map_err(|_| STORE);
        let mut detail: Value = serde_json::from_str(&col(8)?).map_err(|_| STORE)?;
        // Region stays on this device. The wire format has one search term per batch.
        let term = detail.as_object_mut().and_then(|d| {
            d.remove("commentRegion");
            d.remove("searchTerm")
        });
        let term = term.as_ref().and_then(Value::as_str).unwrap_or(&source);
        if ids.is_empty() {
            entry = term.to_owned();
        } else if entry != term {
            break;
        }
        let item = json!({"subject":col(1)?,"name":col(2)?,"profile":col(3)?,"source":col(4)?,"commentId":col(5)?,"comment":col(6)?,"published":col(7)?,"detail":detail});
        bytes += item.to_string().len();
        if !ids.is_empty() && (bytes > 65536 || r.get::<_, i64>(9).map_err(|_| STORE)? > 0) {
            break;
        }
        ids.push(r.get::<_, i64>(0).map_err(|_| STORE)?);
        batch.push(item);
    }
    drop(rows);
    drop(stmt);
    if ids.is_empty() {
        return Ok(());
    }
    let update = |sql: &str| -> Result<(), String> {
        let tx = db.unchecked_transaction().map_err(|_| STORE)?;
        for id in &ids {
            tx.execute(sql, params![id, job]).map_err(|_| STORE)?;
        }
        tx.commit().map_err(|_| STORE.into())
    };
    update("UPDATE leads SET archive=unixepoch()+60 WHERE rowid=? AND job=? AND archive>=0")?;
    let request = json!({"op":"archive","acquisitionId":acquisition,"batch":{"attemptId":attempt,"entry":entry,"leads":batch}});
    if request.to_string().len() > 480 * 1024 {
        return Err(STORE.into());
    }
    let receipt = session::send(&current.pipe, request)?;
    if receipt["archived"].as_u64() != Some(ids.len() as u64) {
        return Err(STORE.into());
    }
    update("UPDATE leads SET archive=-1 WHERE rowid=? AND job=? AND archive>=0")
}
