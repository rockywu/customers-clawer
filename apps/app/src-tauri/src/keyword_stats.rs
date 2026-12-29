use super::{keywords, session, Draft};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashSet;

#[derive(Default, Deserialize, Serialize)]
struct Counts {
    videos: u64,
    reads: u64,
    eligible: u64,
    matches: u64,
    saved: u64,
}

#[derive(Deserialize, Serialize)]
struct Term {
    term: String,
    #[serde(flatten)]
    counts: Counts,
}

#[derive(Deserialize)]
struct Progress {
    terms: Vec<Term>,
}

fn totals(draft: &Draft, progress: Option<&str>) -> Option<Vec<Term>> {
    let expected = keywords::terms(draft);
    let mut stats = match progress {
        Some(raw) => serde_json::from_str::<Progress>(raw).ok()?.terms,
        None => expected
            .iter()
            .map(|term| Term {
                term: (*term).into(),
                counts: Counts::default(),
            })
            .collect(),
    };
    if !(1..=5).contains(&stats.len()) || !stats.iter().map(|term| term.term.as_str()).eq(expected)
    {
        return None;
    }
    let mut seen = HashSet::new();
    for term in &mut stats {
        term.term = keywords::normalize(&term.term);
        if term.term.is_empty()
            || term.term.chars().any(char::is_control)
            || !seen.insert(term.term.clone())
        {
            return None;
        }
        for count in [
            &mut term.counts.videos,
            &mut term.counts.reads,
            &mut term.counts.eligible,
            &mut term.counts.matches,
            &mut term.counts.saved,
        ] {
            *count = (*count).min(1_000_000);
        }
    }
    Some(stats)
}

type Row = (
    i64,
    String,
    String,
    String,
    Option<String>,
    Option<String>,
    bool,
);

fn report(
    db: &Connection,
    finished: Option<i64>,
    send: impl FnOnce(Value) -> Result<Value, String>,
) -> rusqlite::Result<()> {
    let row: Option<Row> = db.query_row("SELECT id,acquisition_id,attempt_id,config,search_progress,keyword_stats_ack,worker_exited
        FROM jobs WHERE acquisition_id IS NOT NULL AND attempt_id IS NOT NULL AND deleted_at IS NULL
        AND json_extract(config,'$.mode')='keyword' AND keyword_stats_final=0
        AND ((?1 IS NOT NULL AND id=?1) OR (?1 IS NULL AND keyword_stats_retry<=unixepoch()
            AND (search_progress IS NOT NULL OR worker_exited=1)))
        ORDER BY keyword_stats_retry,id LIMIT 1", [finished], |row| row.try_into()).optional()?;
    let Some((id, acquisition, attempt, config, progress, ack, exited)) = row else {
        return Ok(());
    };
    if db.execute("UPDATE jobs SET keyword_stats_retry=unixepoch()+60 WHERE id=?1 AND attempt_id=?2
        AND keyword_stats_final=0 AND deleted_at IS NULL AND (?3 OR keyword_stats_retry<=unixepoch())",
        params![id,attempt,finished.is_some()])? != 1 {
        return Ok(());
    }
    let Some(rows) = serde_json::from_str(&config)
        .ok()
        .and_then(|draft| totals(&draft, progress.as_deref()))
    else {
        return Ok(());
    };
    let totals = json!(rows);
    let signature = keywords::sha256(totals.to_string());
    let final_report = finished.is_some() || exited;
    let unchanged = ack.as_deref() == Some(signature.as_str());
    let result = if unchanged && finished.is_none() {
        Ok(json!({"accepted":true}))
    } else {
        send(
            json!({"op":"keyword_stats","acquisitionId":acquisition,"attemptId":attempt,"terms":totals}),
        )
    };
    if let Ok(reply) = result {
        let discarded = reply["discarded"] == true;
        if discarded || reply["accepted"] == true {
            db.execute("UPDATE jobs SET keyword_stats_ack=?1,keyword_stats_final=?2,keyword_stats_retry=unixepoch()+5
                WHERE id=?3 AND attempt_id=?4 AND keyword_stats_final=0 AND deleted_at IS NULL",
                params![signature,discarded || final_report,id,attempt])?;
        }
    }
    Ok(())
}

pub(super) fn sync(pipe: &session::Transport, db: &Connection, finished: Option<i64>) {
    let _ = report(db, finished, |request| session::send(pipe, request));
}

#[cfg(test)]
mod tests {
    use super::*;

    fn progress(reads: u64, saved: u64) -> String {
        json!({"terms":[{"term":"RePAIR   Course", "videos":2,"reads":reads,"eligible":5,"matches":3,"saved":saved}]}).to_string()
    }

    #[test]
    fn keyword_statistics_report_cumulative_single_term_with_current_attempt_and_discard_conflict()
    {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch("CREATE TABLE jobs(id INTEGER PRIMARY KEY, acquisition_id TEXT, attempt_id TEXT,
            config TEXT, search_progress TEXT, keyword_stats_ack TEXT, worker_exited INTEGER DEFAULT 0,
            keyword_stats_retry INTEGER DEFAULT 0, keyword_stats_final INTEGER DEFAULT 0, deleted_at INTEGER);") .unwrap();
        let config = json!({"platform":"douyin","mode":"keyword","source":"RePAIR   Course","target":5,
            "keywords":[],"channel":"manual","perVideo":1});
        db.execute("INSERT INTO jobs(id,acquisition_id,attempt_id,config,search_progress) VALUES(1,'job','first',?,?)",
            params![config.to_string(),progress(7,1)]).unwrap();
        report(&db, None, |request| {
            assert_eq!(request["attemptId"], "first");
            assert_eq!(request["terms"], json!([{"term":"repair course","videos":2,"reads":7,"eligible":5,"matches":3,"saved":1}]));
            Ok(json!({"accepted":true}))
        }).unwrap();
        db.execute("UPDATE jobs SET attempt_id='second',search_progress=?,keyword_stats_retry=0,keyword_stats_ack=NULL WHERE id=1", [progress(12,2)]).unwrap();
        report(&db, Some(1), |request| {
            assert_eq!(request["attemptId"], "second");
            assert_eq!(request["terms"][0]["reads"], 12);
            assert_eq!(request["terms"][0]["saved"], 2);
            Err("offline".into())
        })
        .unwrap();
        report(&db, None, |_| panic!("must wait before retrying")).unwrap();
        db.execute(
            "UPDATE jobs SET keyword_stats_retry=0,worker_exited=1 WHERE id=1",
            [],
        )
        .unwrap();
        report(&db, None, |request| {
            assert_eq!(request["attemptId"], "second");
            assert_eq!(request["terms"][0]["reads"], 12);
            Ok(json!({"discarded":true}))
        })
        .unwrap();
        db.execute(
            "UPDATE jobs SET keyword_stats_retry=0,search_progress=? WHERE id=1",
            [progress(15, 3)],
        )
        .unwrap();
        report(&db, None, |_| {
            panic!("must discard the conflicting attempt")
        })
        .unwrap();
        report(&db, Some(1), |_| {
            panic!("must not send the discarded attempt at exit")
        })
        .unwrap();
        db.execute("UPDATE jobs SET attempt_id='third',keyword_stats_retry=0,keyword_stats_final=0,worker_exited=0 WHERE id=1", []).unwrap();
        report(&db, None, |_| Ok(json!({"accepted":true}))).unwrap();
        report(&db, Some(1), |request| {
            assert_eq!(request["attemptId"], "third");
            assert_eq!(request["terms"][0]["reads"], 15);
            Ok(json!({"accepted":true}))
        })
        .unwrap();
        report(&db, Some(1), |_| panic!("must not repeat the final report")).unwrap();
    }
}
