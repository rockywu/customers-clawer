use super::{
    open, scalar, settings_account, Account, AppHandle, Connection, Manager, OptionalExtension,
    STORAGE,
};
use rusqlite::{params, Transaction, TransactionBehavior};
use serde::Deserialize;
use serde_json::{json, Value};

const REFRESH: &str = "会话已变化，请刷新后重试。";
const NOT_FOUND: &str = "未找到会话。";
const PAGE: &str = "分页参数无效。";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Cursor {
    conversation_id: String,
    version: i64,
}

struct Conversation {
    id: String,
    peer: String,
    sec_uid: String,
    version: i64,
    sort_at: i64,
    manual: bool,
    gap: bool,
    reason: Option<String>,
    other_until: Option<i64>,
    waiting: bool,
}

const FIELDS: &str =
    "conversation,peer,sec_uid,version,max(coalesce(candidate_at,0),coalesce(checkpoint_at,0)),
    manual,gap,manual_reason,other_until,wait_until IS NOT NULL";

fn read_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Conversation> {
    Ok(Conversation {
        id: row.get(0)?,
        peer: row.get(1)?,
        sec_uid: row.get(2)?,
        version: row.get(3)?,
        sort_at: row.get(4)?,
        manual: row.get(5)?,
        gap: row.get(6)?,
        reason: row.get(7)?,
        other_until: row.get(8)?,
        waiting: row.get(9)?,
    })
}

fn checked(db: &Connection, account: &str, id: &str, version: i64) -> Result<Conversation, String> {
    if id.is_empty() || id.len() > 256 || version < 0 {
        return Err(NOT_FOUND.into());
    }
    let conversation = db
        .query_row(
            &format!("SELECT {FIELDS} FROM inbox_conversations WHERE account=? AND conversation=?"),
            params![account, id],
            read_row,
        )
        .optional()
        .map_err(|_| STORAGE)?
        .ok_or(NOT_FOUND)?;
    if conversation.version != version {
        return Err(REFRESH.into());
    }
    Ok(conversation)
}

fn bound_limit(limit: Option<u32>) -> Result<i64, String> {
    let limit = limit.unwrap_or(30);
    if !(1..=100).contains(&limit) {
        return Err(PAGE.into());
    }
    Ok(i64::from(limit))
}

pub(super) fn pending_count(db: &Connection, account: &str, now: i64) -> Result<i64, String> {
    scalar(
        db,
        "SELECT count(*) FROM inbox_drafts WHERE account=? AND state='pending' AND expires_at>=?",
        params![account, now],
    )
    .map_err(|_| STORAGE.into())
}

fn expire_visible(db: &Connection, account: &str, now: i64) -> Result<(), String> {
    let mut query = db.prepare("SELECT conversation FROM inbox_drafts WHERE account=? AND state='pending' AND expires_at<?")
        .map_err(|_| STORAGE)?;
    let expired = query
        .query_map(params![account, now], |row| row.get::<_, String>(0))
        .map_err(|_| STORAGE)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|_| STORAGE)?;
    for id in expired {
        db.execute(
            "UPDATE inbox_drafts SET state='obsolete',body=NULL,reason='expired'
            WHERE account=? AND conversation=? AND state='pending' AND expires_at<?",
            params![account, id, now],
        )
        .map_err(|_| STORAGE)?;
        db.execute("UPDATE inbox_conversations SET version=version+1,
            manual_reason=CASE WHEN manual=0 THEN 'expired' ELSE manual_reason END WHERE account=? AND conversation=?",
            params![account, id]).map_err(|_| STORAGE)?;
    }
    Ok(())
}

fn display_name(
    db: &Connection,
    local: &str,
    owner: &str,
    conversation: &Conversation,
) -> Result<String, String> {
    let mut query = db.prepare("SELECT job,name,json_extract(CASE WHEN json_valid(local_path) THEN local_path END,'$.uid')
        FROM leads WHERE subject=? ORDER BY job DESC").map_err(|_| STORAGE)?;
    let leads = query
        .query_map([&conversation.sec_uid], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, rusqlite::types::Value>(2)?,
            ))
        })
        .map_err(|_| STORAGE)?;
    let mut name = None;
    for lead in leads {
        let (job, label, peer) = lead.map_err(|_| STORAGE)?;
        let ours = scalar::<bool>(
            db,
            "SELECT EXISTS(SELECT 1 FROM jobs WHERE id=? AND platform='douyin'
            AND (owner=? OR (owner IS NULL AND account_id=?)))",
            params![job, owner, local],
        )
        .map_err(|_| STORAGE)?;
        if !ours {
            continue;
        }
        if peer != rusqlite::types::Value::Null
            && peer != rusqlite::types::Value::Text(conversation.peer.clone())
        {
            return Ok("抖音用户".into());
        }
        if name.is_none() && !label.trim().is_empty() {
            name = Some(label);
        }
    }
    Ok(name.unwrap_or_else(|| "抖音用户".into()))
}

fn message(row: &rusqlite::Row<'_>) -> rusqlite::Result<Value> {
    Ok(
        json!({"id":row.get::<_, String>(0)?,"role":if row.get::<_, String>(1)? == "in" { "customer" } else { "self" },
        "kind":row.get::<_, String>(2)?,"at":row.get::<_, Option<i64>>(3)?,"text":row.get::<_, Option<String>>(4)?}),
    )
}

fn list(
    db: &Connection,
    account: &str,
    local: &str,
    cursor: Option<Cursor>,
    limit: i64,
    now: i64,
) -> Result<Value, String> {
    let anchor = cursor
        .map(|cursor| checked(db, account, &cursor.conversation_id, cursor.version))
        .transpose()?;
    let owner = scalar::<String>(
        db,
        "SELECT owner FROM platform_accounts WHERE id=?",
        [local],
    )
    .map_err(|_| STORAGE)?;
    let mut query = db.prepare(&format!("SELECT {FIELDS} FROM inbox_conversations WHERE account=?1 AND
        (?2 IS NULL OR (max(coalesce(candidate_at,0),coalesce(checkpoint_at,0)),conversation)<(?2,?3))
        ORDER BY 5 DESC,conversation DESC LIMIT ?4")).map_err(|_| STORAGE)?;
    let conversations = query
        .query_map(
            params![
                account,
                anchor.as_ref().map(|row| row.sort_at),
                anchor.as_ref().map(|row| &row.id),
                limit + 1
            ],
            read_row,
        )
        .map_err(|_| STORAGE)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|_| STORAGE)?;
    let mut items = Vec::new();
    let mut next = None;
    for conversation in conversations.iter().take(limit as usize) {
        let id = &conversation.id;
        let last = db
            .query_row(
                "SELECT server_id,direction,kind,platform_at,body FROM inbox_messages
            WHERE account=? AND conversation=? ORDER BY platform_at DESC,rowid DESC LIMIT 1",
                params![account, id],
                message,
            )
            .optional()
            .map_err(|_| STORAGE)?;
        let has_draft = scalar::<bool>(
            db,
            "SELECT EXISTS(SELECT 1 FROM inbox_drafts
            WHERE account=? AND conversation=? AND state='pending' AND expires_at>=?)",
            params![account, id, now],
        )
        .map_err(|_| STORAGE)?;
        let name = display_name(db, local, &owner, conversation)?;
        let until = conversation.other_until.filter(|until| *until > now);
        let (state, reason) = if conversation.manual {
            ("manual", conversation.reason.as_deref())
        } else if until.is_some() {
            ("paused", Some("other_reply"))
        } else if conversation.gap {
            ("needs_review", Some("history_gap"))
        } else if let Some(reason) = &conversation.reason {
            ("needs_review", Some(reason.as_str()))
        } else if has_draft {
            ("draft", None)
        } else if conversation.waiting {
            ("waiting", None)
        } else {
            ("idle", None)
        };
        items.push(json!({"conversationId":id,"version":conversation.version,"displayName":name,"lastMessage":last,
            "state":state,"hasDraft":has_draft,"manualReason":reason,"gap":conversation.gap,"pausedUntil":until}));
        if conversations.len() > limit as usize {
            next = Some(json!({"conversationId":id,"version":conversation.version}));
        }
    }
    Ok(json!({"conversations":items,"nextCursor":next}))
}

fn open_conversation(
    db: &Connection,
    account: &str,
    id: &str,
    version: i64,
    offset: u32,
    limit: i64,
) -> Result<Value, String> {
    checked(db, account, id, version)?;
    let mut query = db
        .prepare(
            "SELECT server_id,direction,kind,platform_at,body FROM inbox_messages
        WHERE account=? AND conversation=? ORDER BY platform_at DESC,rowid DESC LIMIT ? OFFSET ?",
        )
        .map_err(|_| STORAGE)?;
    let mut messages = query
        .query_map(params![account, id, limit + 1, offset], message)
        .map_err(|_| STORAGE)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|_| STORAGE)?;
    let next = if messages.len() > limit as usize {
        messages.pop();
        Some(u64::from(offset) + limit as u64)
    } else {
        None
    };
    messages.reverse();
    let draft = db.query_row("SELECT state,body,reason,created_at,last_server_id FROM inbox_drafts
        WHERE account=? AND conversation=? AND state IN ('pending','obsolete') AND created_at>0
        ORDER BY created_at DESC,version DESC LIMIT 1", params![account, id], |row| Ok(json!({
            "state":row.get::<_, String>(0)?,"text":row.get::<_, Option<String>>(1)?,"reason":row.get::<_, Option<String>>(2)?,
            "createdAt":row.get::<_, i64>(3)?,"lastMessageId":row.get::<_, String>(4)?
        }))).optional().map_err(|_| STORAGE)?;
    Ok(
        json!({"conversationId":id,"version":version,"messages":messages,"nextOffset":next,"draft":draft}),
    )
}

#[derive(Clone, Copy)]
enum Change {
    Pause,
    Resume,
    Dismiss,
}

fn change(
    db: &Connection,
    account: &str,
    id: &str,
    version: i64,
    now: i64,
    action: Change,
) -> Result<Value, String> {
    checked(db, account, id, version)?;
    let reason = match action {
        Change::Pause => "paused",
        Change::Resume => "resumed",
        Change::Dismiss => "dismissed",
    };
    let dismiss = matches!(action, Change::Dismiss);
    let changed = db.execute("UPDATE inbox_drafts SET state='obsolete',body=NULL,reason=?1
        WHERE account=?2 AND conversation=?3 AND (state='pending' OR (NOT ?4 AND state IN ('ready','receipt')))",
        params![reason, account, id, dismiss]).map_err(|_| STORAGE)?;
    if dismiss {
        if changed == 0 {
            return Err(REFRESH.into());
        }
        db.execute(
            "UPDATE inbox_conversations SET version=version+1 WHERE account=? AND conversation=?",
            params![account, id],
        )
        .map_err(|_| STORAGE)?;
    } else {
        let pause = matches!(action, Change::Pause);
        db.execute("UPDATE inbox_conversations SET version=version+1,manual=?1,manual_reason=?2,
            gap=CASE WHEN ?1 THEN gap ELSE 0 END,other_until=CASE WHEN ?1 THEN other_until ELSE NULL END,
            resumed_at=CASE WHEN ?1 THEN resumed_at ELSE max(resumed_at,?3) END,
            wait_started_at=NULL,wait_until=NULL,wait_server_id=NULL,wait_expires_at=NULL WHERE account=?4 AND conversation=?5",
            params![pause, pause.then_some("manual_pause"), now, account, id]).map_err(|_| STORAGE)?;
    }
    Ok(json!({"conversationId":id,"version":version+1}))
}

async fn scoped(
    app: AppHandle,
    session_id: String,
    id: String,
    run: impl FnOnce(&Connection, &str, i64) -> Result<Value, String> + Send + 'static,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<Account>()
            .workspace(Some(&session_id), |current| {
                let mut db = open(&current.store)?;
                let tx: Transaction<'_> = db
                    .transaction_with_behavior(TransactionBehavior::Immediate)
                    .map_err(|_| STORAGE)?;
                let account = settings_account(&tx, &id)?;
                let now = chrono::Utc::now().timestamp_millis();
                expire_visible(&tx, &account, now)?;
                let value = run(&tx, &account, now)?;
                tx.commit().map_err(|_| STORAGE)?;
                Ok(value)
            })
    })
    .await
    .map_err(|_| STORAGE)?
}

#[tauri::command]
pub(crate) async fn inbox_list(
    app: AppHandle,
    session_id: String,
    id: String,
    cursor: Option<Cursor>,
    limit: Option<u32>,
) -> Result<Value, String> {
    let limit = bound_limit(limit)?;
    scoped(app, session_id, id.clone(), move |db, account, now| {
        list(db, account, &id, cursor, limit, now)
    })
    .await
}

#[tauri::command]
pub(crate) async fn inbox_open(
    app: AppHandle,
    session_id: String,
    id: String,
    conversation_id: String,
    version: i64,
    offset: Option<u32>,
    limit: Option<u32>,
) -> Result<Value, String> {
    let limit = bound_limit(limit)?;
    scoped(app, session_id, id, move |db, account, _| {
        open_conversation(
            db,
            account,
            &conversation_id,
            version,
            offset.unwrap_or(0),
            limit,
        )
    })
    .await
}

#[tauri::command]
pub(crate) async fn inbox_pause(
    app: AppHandle,
    session_id: String,
    id: String,
    conversation_id: String,
    version: i64,
) -> Result<Value, String> {
    scoped(app, session_id, id, move |db, account, now| {
        change(db, account, &conversation_id, version, now, Change::Pause)
    })
    .await
}

#[tauri::command]
pub(crate) async fn inbox_resume(
    app: AppHandle,
    session_id: String,
    id: String,
    conversation_id: String,
    version: i64,
) -> Result<Value, String> {
    scoped(app, session_id, id, move |db, account, now| {
        change(db, account, &conversation_id, version, now, Change::Resume)
    })
    .await
}

#[tauri::command]
pub(crate) async fn inbox_draft_dismiss(
    app: AppHandle,
    session_id: String,
    id: String,
    conversation_id: String,
    version: i64,
) -> Result<Value, String> {
    scoped(app, session_id, id, move |db, account, now| {
        change(db, account, &conversation_id, version, now, Change::Dismiss)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    const LOCAL: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const ACCOUNT: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    const FOREIGN: &str = "cccccccccccccccccccccccccccccccc";

    fn fixture() -> Connection {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch("CREATE TABLE leads(subject TEXT,job INTEGER,name TEXT,local_path TEXT);
            CREATE TABLE jobs(id INTEGER PRIMARY KEY,platform TEXT,owner TEXT,account_id TEXT);
            CREATE TABLE platform_accounts(id TEXT PRIMARY KEY,platform TEXT,owner TEXT,removed INTEGER,verified_at INTEGER);
            INSERT INTO jobs VALUES(1,'douyin','11','local'),(2,'douyin','99','foreign');
            INSERT INTO leads VALUES('sec',1,'Known lead',NULL),('sec',2,'Foreign name',NULL);").unwrap();
        super::super::migrate(&db).unwrap();
        crate::platform_accounts::migrate(&db).unwrap();
        db.execute(
            "INSERT INTO platform_accounts VALUES(?,'douyin','11',0,1)",
            [LOCAL],
        )
        .unwrap();
        db.execute(
            "INSERT INTO platform_account_policies VALUES(?,?,0,'',200,50,50,50,100,1)",
            params![LOCAL, ACCOUNT],
        )
        .unwrap();
        db.execute("INSERT INTO inbox_conversations(account,conversation,peer,sec_uid,checkpoint_at,version,manual,gap,other_until,
            manual_reason,wait_started_at,wait_until,wait_server_id,wait_expires_at) VALUES
            (?1,'chat','22','sec',300,7,1,1,900,'human_keyword',100,200,'last',5000),
            (?1,'second','33','other',200,3,0,0,NULL,NULL,NULL,NULL,NULL,NULL),
            (?2,'chat','33','foreign',300,7,0,0,NULL,NULL,NULL,NULL,NULL,NULL),
            (?2,'foreign','33','foreign',500,4,0,0,NULL,NULL,NULL,NULL,NULL,NULL)", params![ACCOUNT, FOREIGN]).unwrap();
        db.execute("INSERT INTO inbox_messages VALUES(?1,'chat','first','in','text',100,'first','new'),
            (?1,'chat','older','out','text',200,'middle','program'),(?1,'chat','last','in','text',300,'last','new'),
            (?2,'chat','last','in','text',300,'foreign body','new')", params![ACCOUNT, FOREIGN]).unwrap();
        db.execute("INSERT INTO inbox_drafts(account,conversation,last_server_id,version,state,body,created_at,expires_at)
            VALUES(?1,'chat','last',6,'pending','local draft',301,5000),
            (?2,'chat','last',6,'pending','foreign draft',301,5000)", params![ACCOUNT, FOREIGN]).unwrap();
        db
    }

    #[test]
    fn a3_draft_commands_scope_pagination_and_refresh() {
        let db = fixture();
        let account = settings_account(&db, LOCAL).unwrap();
        assert!(settings_account(&db, FOREIGN).is_err());
        let page = list(&db, &account, LOCAL, None, 1, 400).unwrap();
        assert_eq!(page["conversations"][0]["conversationId"], "chat");
        assert_eq!(page["conversations"][0]["displayName"], "Known lead");
        assert_eq!(page["conversations"][0]["lastMessage"]["text"], "last");
        assert_eq!(page["conversations"][0]["manualReason"], "human_keyword");
        assert_eq!(page["conversations"][0]["pausedUntil"], 900);
        assert_eq!(page["conversations"][0]["gap"], true);
        assert_eq!(page["conversations"][0]["hasDraft"], true);
        let cursor = serde_json::from_value(page["nextCursor"].clone()).unwrap();
        let next = list(&db, &account, LOCAL, Some(cursor), 1, 400).unwrap();
        assert_eq!(next["conversations"][0]["conversationId"], "second");
        assert_eq!(next["conversations"][0]["displayName"], "抖音用户");
        assert!(next["nextCursor"].is_null());
        let stale = Cursor {
            conversation_id: "chat".into(),
            version: 6,
        };
        assert_eq!(
            list(&db, &account, LOCAL, Some(stale), 1, 400),
            Err(REFRESH.into())
        );
        let opened = open_conversation(&db, &account, "chat", 7, 0, 2).unwrap();
        assert_eq!(opened["messages"][0]["text"], "middle");
        assert_eq!(opened["messages"][1]["text"], "last");
        assert_eq!(opened["nextOffset"], 2);
        assert_eq!(opened["draft"]["text"], "local draft");
        let older = open_conversation(&db, &account, "chat", 7, 2, 2).unwrap();
        assert_eq!(older["messages"][0]["text"], "first");
        assert_eq!(
            open_conversation(&db, &account, "chat", 6, 0, 2),
            Err(REFRESH.into())
        );
        assert_eq!(
            open_conversation(&db, &account, "foreign", 4, 0, 2),
            Err(NOT_FOUND.into())
        );
        assert_eq!(
            change(&db, &account, "foreign", 4, 401, Change::Pause),
            Err(NOT_FOUND.into())
        );
        assert_eq!(
            change(&db, &account, "chat", 6, 401, Change::Resume),
            Err(REFRESH.into())
        );
        let foreign = open_conversation(&db, FOREIGN, "chat", 7, 0, 2).unwrap();
        assert_eq!(foreign["messages"][0]["text"], "foreign body");
        assert_eq!(foreign["draft"]["text"], "foreign draft");
    }

    #[test]
    fn a3_draft_pause_resume_and_dismiss_are_versioned_and_clear_bodies() {
        let db = fixture();
        let paused = change(&db, ACCOUNT, "chat", 7, 400, Change::Pause).unwrap();
        assert_eq!(paused["version"], 8);
        let draft = open_conversation(&db, ACCOUNT, "chat", 8, 0, 2).unwrap()["draft"].clone();
        assert_eq!(draft["reason"], "paused");
        assert!(draft["text"].is_null());
        let resumed = change(&db, ACCOUNT, "chat", 8, 401, Change::Resume).unwrap();
        assert_eq!(resumed["version"], 9);
        let state: (i64, bool, bool, Option<i64>, Option<String>, Option<i64>, Option<String>, Option<i64>) = db.query_row(
            "SELECT resumed_at,manual,gap,other_until,manual_reason,wait_until,wait_server_id,wait_expires_at FROM inbox_conversations
            WHERE account=? AND conversation='chat'", [ACCOUNT], |row| row.try_into(),
        ).unwrap();
        assert_eq!(state, (401, false, false, None, None, None, None, None));
        assert_eq!(
            change(&db, ACCOUNT, "chat", 9, 402, Change::Dismiss),
            Err(REFRESH.into())
        );
        let dismissed = change(&db, FOREIGN, "chat", 7, 403, Change::Dismiss).unwrap();
        assert_eq!(dismissed["version"], 8);
        let draft = open_conversation(&db, FOREIGN, "chat", 8, 0, 2).unwrap()["draft"].clone();
        assert_eq!(draft["reason"], "dismissed");
        assert!(draft["text"].is_null());
    }

    #[test]
    fn a3_draft_workspace_count_and_command_expiry_are_scoped() {
        let db = fixture();
        assert_eq!(pending_count(&db, ACCOUNT, 5000).unwrap(), 1);
        assert_eq!(pending_count(&db, ACCOUNT, 5001).unwrap(), 0);
        expire_visible(&db, ACCOUNT, 5001).unwrap();
        let draft = open_conversation(&db, ACCOUNT, "chat", 8, 0, 2).unwrap()["draft"].clone();
        assert_eq!(draft["reason"], "expired");
        assert!(draft["text"].is_null());
        assert_eq!(pending_count(&db, FOREIGN, 5000).unwrap(), 1);
    }

    #[test]
    fn a3_draft_migration_preserves_previous_rows_and_is_repeatable() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch("CREATE TABLE leads(subject TEXT);
            CREATE TABLE inbox_conversations(account TEXT,conversation TEXT,peer TEXT,sec_uid TEXT,
                checkpoint TEXT,checkpoint_at INTEGER,candidate TEXT,candidate_at INTEGER,gap INTEGER,
                manual INTEGER,other_until INTEGER,wait_started_at INTEGER,wait_until INTEGER,manual_reason TEXT,version INTEGER,
                PRIMARY KEY(account,conversation));
            CREATE TABLE inbox_drafts(account TEXT,conversation TEXT,last_server_id TEXT,version INTEGER,state TEXT,
                body TEXT,model_request_id TEXT,reason TEXT,created_at INTEGER,PRIMARY KEY(account,conversation,last_server_id,version));
            INSERT INTO inbox_conversations(account,conversation,peer,sec_uid,version) VALUES('old','chat','22','sec',7);").unwrap();
        super::super::migrate(&db).unwrap();
        super::super::migrate(&db).unwrap();
        let row: (i64, i64, Option<String>) = db
            .query_row(
                "SELECT version,resumed_at,wait_server_id FROM inbox_conversations",
                [],
                |row| row.try_into(),
            )
            .unwrap();
        assert_eq!(row, (7, 0, None));
    }
}
