use super::{session, Channel, Draft, Mode, Platform};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::BTreeSet;

const STORE: &str = "无法读取或保存关键词设置，请稍后重试。";
const SYNC: &str = "关键词设置未更新，请检查连接后重试。";
const BLOCKED_SUGGESTIONS: &str = "AI 建议的搜索词都不能使用，请手动填写其他搜索词。";

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Entry {
    text: String,
    platform: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct KeywordSet {
    digest: String,
    forbidden: Vec<Entry>,
    search: Vec<Entry>,
    stop: Vec<Entry>,
}

pub(super) fn migrate(db: &Connection) -> Result<(), String> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS keyword_entries(
        kind TEXT NOT NULL, platform TEXT NOT NULL, text TEXT NOT NULL, PRIMARY KEY(kind,platform,text));")
        .map_err(|_| STORE.into())
}

pub(super) fn normalize(text: &str) -> String {
    text.split_whitespace()
        .map(|word| {
            word.chars()
                .map(|letter| letter.to_lowercase().next().unwrap_or(letter))
                .collect::<String>()
        })
        .collect::<Vec<_>>()
        .join(" ")
}

pub(super) fn sha256(bytes: impl AsRef<[u8]>) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

fn digest(set: &KeywordSet) -> String {
    #[derive(Serialize)]
    struct Content<'a> {
        forbidden: &'a [Entry],
        search: &'a [Entry],
        stop: &'a [Entry],
    }
    let content = serde_json::to_string(&Content {
        forbidden: &set.forbidden,
        search: &set.search,
        stop: &set.stop,
    })
    .expect("keyword content serializes as JSON");
    let go_json = content
        .replace('&', "\\u0026")
        .replace('<', "\\u003c")
        .replace('>', "\\u003e")
        .replace('\u{2028}', "\\u2028")
        .replace('\u{2029}', "\\u2029");
    sha256(go_json)
}

fn replace(db: &Connection, value: Value) -> Result<(), String> {
    let set: KeywordSet = serde_json::from_value(value).map_err(|_| SYNC)?;
    let groups = [
        ("forbidden", &set.forbidden),
        ("search", &set.search),
        ("stop", &set.stop),
    ];
    if groups
        .iter()
        .map(|(_, entries)| entries.len())
        .sum::<usize>()
        > 5000
        || groups.iter().any(|(_, entries)| {
            entries.iter().any(|entry| {
                !matches!(entry.platform.as_str(), "" | "douyin" | "kuaishou" | "xhs")
                    || !(1..=40).contains(&entry.text.chars().count())
                    || entry.text.trim().is_empty()
                    || entry.text.chars().any(char::is_control)
            })
        })
        || set.digest.len() != 64
        || digest(&set) != set.digest
    {
        return Err(SYNC.into());
    }
    let tx = db.unchecked_transaction().map_err(|_| STORE)?;
    let old: Option<String> = tx
        .query_row(
            "SELECT value FROM workspace_meta WHERE key='keyword-digest'",
            [],
            |row| row.get(0),
        )
        .optional()
        .map_err(|_| STORE)?;
    if old.as_deref() != Some(&set.digest) {
        let prior = reply_words(&tx, Platform::Douyin, "")?.into_iter().collect::<BTreeSet<_>>();
        let next = set.forbidden.iter().filter(|entry| matches!(entry.platform.as_str(), "" | "douyin"))
            .map(|entry| normalize(&entry.text)).collect::<BTreeSet<_>>();
        tx.execute("DELETE FROM keyword_entries", [])
            .map_err(|_| STORE)?;
        for (kind, entries) in groups {
            let mut insert = tx
                .prepare_cached("INSERT OR IGNORE INTO keyword_entries VALUES(?,?,?)")
                .map_err(|_| STORE)?;
            for entry in entries {
                insert
                    .execute(params![kind, entry.platform, entry.text])
                    .map_err(|_| STORE)?;
            }
        }
        tx.execute("INSERT INTO workspace_meta VALUES('keyword-digest',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", [&set.digest])
            .map_err(|_| STORE)?;
        if prior != next {
            tx.execute("INSERT INTO workspace_meta VALUES('inbox-keyword-revision','1')
                ON CONFLICT(key) DO UPDATE SET value=CAST(value AS INTEGER)+1", []).map_err(|_| STORE)?;
            tx.execute("UPDATE inbox_drafts SET state='obsolete',body=NULL,reason='settings_changed'
                WHERE state<>'obsolete'", []).map_err(|_| STORE)?;
            tx.execute("UPDATE inbox_conversations SET version=version+1", []).map_err(|_| STORE)?;
        }
    }
    tx.commit().map_err(|_| STORE.into())
}

fn fetch(pipe: &session::Transport) -> Result<Value, String> {
    session::send(pipe, json!({"op":"sync_keywords"})).map(|mut reply| reply["keywords"].take())
}

pub(super) fn ensure_snapshot(db: &Connection) -> Result<(), String> {
    let known: bool = super::jobs::scalar(
        db,
        "SELECT EXISTS(SELECT 1 FROM workspace_meta WHERE key='keyword-digest')",
        [],
    )
    .map_err(|_| STORE)?;
    if known {
        Ok(())
    } else {
        Err(SYNC.into())
    }
}

pub(super) fn sync(pipe: &session::Transport, db: &Connection) -> Result<(), String> {
    replace(db, fetch(pipe).map_err(|_| SYNC)?)
}

fn normalized_words(
    db: &Connection,
    kind: &str,
    platform: Platform,
) -> Result<Vec<String>, String> {
    let mut stmt = db
        .prepare_cached("SELECT text FROM keyword_entries WHERE kind=? AND platform IN ('',?)")
        .map_err(|_| STORE)?;
    let rows = stmt
        .query_map(params![kind, platform.key()], |row| row.get::<_, String>(0))
        .map_err(|_| STORE)?;
    rows.map(|row| row.map(|text| normalize(&text)).map_err(|_| STORE.into()))
        .collect()
}

fn contains(text: &str, words: &[String]) -> bool {
    let text = normalize(text);
    words
        .iter()
        .any(|word| !word.is_empty() && text.contains(word))
}

pub(super) fn reply_words(
    db: &Connection,
    platform: Platform,
    own: &str,
) -> Result<Vec<String>, String> {
    let mut words = normalized_words(db, "forbidden", platform)?;
    words.extend(own_reply_words(own));
    Ok(words)
}

pub(super) fn own_reply_words(own: &str) -> impl Iterator<Item = String> + '_ {
    own.split([',', '，', '、', '\n'])
        .map(normalize)
        .filter(|word| !word.is_empty())
}

pub(super) fn reply_blocked(text: &str, words: &[String]) -> bool {
    contains(text, words)
}

pub(super) fn check_reply_rules(db: &Connection, task: &Draft) -> Result<(), String> {
    if task.channel != Channel::Manual {
        if let Some(ai) = task.ai.as_ref().filter(|ai| !ai.rules.is_empty()) {
            ensure_snapshot(db)?;
            ai.check_reply_rules(&reply_words(db, task.platform, &ai.forbidden)?)?;
        }
    }
    Ok(())
}

pub(super) fn terms(task: &Draft) -> Vec<&str> {
    if task.search_terms.is_empty() {
        vec![&task.source]
    } else {
        task.search_terms.iter().map(String::as_str).collect()
    }
}

pub(super) fn require(
    db: &Connection,
    task: &Draft,
    response: impl FnOnce() -> Result<Value, String>,
) -> Result<(), String> {
    replace(db, response().map_err(|_| SYNC)?)?;
    if task.mode == Mode::Keyword {
        let words = normalized_words(db, "stop", task.platform)?;
        for term in terms(task) {
            if contains(term, &words) {
                let label: String = term.chars().take(60).collect();
                let ellipsis = if term.chars().count() > 60 { "…" } else { "" };
                return Err(format!("搜索词「{label}{ellipsis}」不能使用，请换一个。"));
            }
        }
    }
    Ok(())
}

pub(super) fn require_for_task(
    pipe: &session::Transport,
    db: &Connection,
    task: &Draft,
) -> Result<(), String> {
    require(db, task, || fetch(pipe))
}

pub(super) fn filter_suggestions(
    db: &Connection,
    platform: Platform,
    suggestions: &mut Vec<String>,
) -> Result<(), String> {
    ensure_snapshot(db)?;
    let words = normalized_words(db, "stop", platform)?;
    suggestions.retain(|term| !contains(term, &words));
    if suggestions.is_empty() {
        return Err(BLOCKED_SUGGESTIONS.into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn setup() -> Connection {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch("CREATE TABLE workspace_meta(key TEXT PRIMARY KEY,value TEXT NOT NULL); CREATE TABLE leads(subject TEXT)")
            .unwrap();
        migrate(&db).unwrap();
        super::super::jobs::inbox::migrate(&db).unwrap();
        db
    }

    fn payload(stop: Value) -> Value {
        let mut raw = json!({"stop":stop,"search":[],"forbidden":[],"digest":""});
        raw["digest"] = json!(digest(&serde_json::from_value(raw.clone()).unwrap()));
        raw
    }

    #[test]
    fn a3_draft_only_relevant_forbidden_word_changes_invalidate_and_advance_revision() {
        let db = setup();
        let snapshot = |text: &str, platform: &str| {
            let mut raw = json!({"stop":[],"search":[],"forbidden":[{"text":text,"platform":platform}],"digest":""});
            raw["digest"] = json!(digest(&serde_json::from_value(raw.clone()).unwrap()));
            raw
        };
        replace(&db, snapshot("foreign", "xhs")).unwrap();
        db.execute("INSERT INTO inbox_conversations(account,conversation,peer,sec_uid,version)
            VALUES('account','chat','peer','sec',3)", []).unwrap();
        db.execute("INSERT INTO inbox_drafts(account,conversation,last_server_id,version,state,body)
            VALUES('account','chat','last',2,'pending','draft')", []).unwrap();
        replace(&db, snapshot("unrelated", "xhs")).unwrap();
        assert_eq!(db.query_row("SELECT state FROM inbox_drafts", [], |row| row.get::<_, String>(0)).unwrap(), "pending");
        replace(&db, snapshot("blocked", "douyin")).unwrap();
        let draft: (String, Option<String>) = db.query_row("SELECT state,body FROM inbox_drafts", [], |row| row.try_into()).unwrap();
        assert_eq!(draft, ("obsolete".into(), None));
        assert_eq!(db.query_row("SELECT version FROM inbox_conversations", [], |row| row.get::<_, i64>(0)).unwrap(), 4);
        replace(&db, snapshot("unrelated", "xhs")).unwrap();
        assert_eq!(db.query_row("SELECT value FROM workspace_meta WHERE key='inbox-keyword-revision'", [], |row| row.get::<_, String>(0)).unwrap(), "2");
    }

    #[test]
    fn keyword_launch_requires_this_sync_and_blocks_normalized_substrings_only_for_platform() {
        let db = setup();
        let rules = payload(json!([{"text":"  SpeCial  Offer  ","platform":"douyin"}]));
        let draft = |platform| {
            serde_json::from_value(json!({"platform":platform,"mode":"keyword",
            "source":"best SPECIAL\u{2003} OFFER now","target":1,"keywords":[],"channel":"manual","perVideo":1})).unwrap()
        };
        let task = draft("douyin");
        assert!(require(&db, &task, || Ok(rules.clone()))
            .unwrap_err()
            .contains(&task.source));
        assert!(require(&db, &draft("kuaishou"), || Ok(rules)).is_ok());
        assert_eq!(
            require(&db, &draft("kuaishou"), || Err("offline".into())),
            Err(SYNC.into())
        );
        assert_eq!(normalize(" İ   Σ \u{0085}Χ "), "i σ χ");
        assert_eq!(
            normalize("\u{feff} Keep \u{feff}"),
            "\u{feff} keep \u{feff}"
        );
    }

    #[test]
    fn keyword_ai_suggestions_keep_allowed_words_and_explain_when_none_remain() {
        let db = setup();
        replace(
            &db,
            payload(json!([{"text":"special offer","platform":""}])),
        )
        .unwrap();
        let mut suggestions = vec![
            "课程".into(),
            "  Special   OFFER 今天".into(),
            "价格".into(),
        ];
        filter_suggestions(&db, Platform::Douyin, &mut suggestions).unwrap();
        assert_eq!(suggestions, ["课程", "价格"]);
        let mut all = vec!["Special   OFFER".into()];
        assert_eq!(
            filter_suggestions(&db, Platform::Kuaishou, &mut all),
            Err(BLOCKED_SUGGESTIONS.into())
        );
        assert!(all.is_empty());
    }

    #[test]
    fn keyword_snapshot_verifies_digest_and_schema_then_atomically_replaces_once() {
        let db = setup();
        let data = payload(json!([{"text":"<a>&\u{2028}B","platform":""}]));
        assert_eq!(
            data["digest"],
            "a59f38792a391ecec78eb7a243f226f04bba3443cb30a4bfe587002ac64e9854"
        );
        replace(&db, data.clone()).unwrap();
        let writes = db.total_changes();
        replace(&db, data.clone()).unwrap();
        assert_eq!(db.total_changes(), writes);
        let mut tampered = data;
        tampered["stop"][0]["text"] = json!("modified");
        assert!(replace(&db, tampered).is_err());
        for invalid in [
            json!([{"text":"bad","platform":"other"}]),
            json!([{"text":"\u{7f}","platform":""}]),
            json!([{"text":" ","platform":""}]),
            json!([{"text":"大".repeat(41),"platform":""}]),
            json!(vec![json!({"text":"a","platform":""}); 5001]),
        ] {
            assert!(replace(&db, payload(invalid)).is_err());
        }
        assert!(replace(
            &db,
            json!({"stop":null,"search":[],"forbidden":[],"digest":""})
        )
        .is_err());
        assert_eq!(db.total_changes(), writes);
        replace(&db, payload(json!([]))).unwrap();
        assert!(normalized_words(&db, "stop", Platform::Douyin)
            .unwrap()
            .is_empty());
    }
}

pub(super) fn view(db: &Connection) -> Result<Value, String> {
    let mut stmt = db.prepare("SELECT kind,platform,text FROM keyword_entries WHERE kind IN ('search','stop') ORDER BY kind,platform,text").map_err(|_| STORE)?;
    let rows = stmt
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                Entry {
                    platform: row.get(1)?,
                    text: row.get(2)?,
                },
            ))
        })
        .map_err(|_| STORE)?;
    let mut search = Vec::new();
    let mut stop = Vec::new();
    for row in rows {
        let (kind, entry) = row.map_err(|_| STORE)?;
        if kind == "search" {
            search.push(entry);
        } else {
            stop.push(entry);
        }
    }
    Ok(json!({"search":search,"stop":stop}))
}
