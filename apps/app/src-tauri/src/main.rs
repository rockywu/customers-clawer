#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod ai;
mod archive;
mod jobs;
mod keyword_stats;
mod keywords;
mod platform_accounts;
mod session;
mod workspace;

use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use tauri::Manager;
use url::Url;

#[derive(Serialize, Deserialize, Copy, Clone, PartialEq, Eq, Hash)]
#[serde(rename_all = "snake_case")]
enum Platform {
    Douyin,
    Kuaishou,
    Xhs,
}

#[derive(Serialize, Deserialize, Copy, Clone, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum Mode {
    Keyword,
    Peer,
    Live,
}

#[derive(Serialize, Deserialize, Copy, Clone, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum Channel {
    Manual,
    CommentReply,
    PrivateMessage,
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Draft {
    platform: Platform,
    mode: Mode,
    source: String,
    #[serde(default, rename = "searchTerms", skip_serializing_if = "Vec::is_empty")]
    search_terms: Vec<String>,
    #[serde(default, rename = "commentDays", skip_serializing_if = "Option::is_none")]
    comment_days: Option<u8>,
    #[serde(default, rename = "commentRegions", skip_serializing_if = "Vec::is_empty")]
    comment_regions: Vec<String>,
    keywords: Vec<String>,
    target: u16,
    channel: Channel,
    per_video: u8,
    #[serde(default)]
    ai: Option<ai::Settings>,
}

impl Draft {
    fn valid_source(&self) -> bool {
        if self.source.is_empty() {
            return matches!(self.mode, Mode::Keyword);
        }
        if self.source.chars().count() > 2048 {
            return false;
        }
        if matches!(self.mode, Mode::Keyword) {
            return true;
        }
        let Ok(url) = Url::parse(&self.source) else {
            return false;
        };
        if url.scheme() != "https"
            || !url.username().is_empty()
            || url.password().is_some()
            || url.port().is_some()
            || url.fragment().is_some()
            || self.source.contains('\\')
            || self.source.chars().any(char::is_whitespace)
        {
            return false;
        }
        let path = url.path().trim_end_matches('/');
        let identifier = |prefix: &str| {
            path.strip_prefix(prefix).is_some_and(|id| {
                !id.is_empty()
                    && id
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
            })
        };
        match (&self.platform, &self.mode, url.host_str()) {
            (Platform::Xhs, Mode::Peer, Some("www.xiaohongshu.com")) =>
                identifier("/user/profile/") && url.query().is_none(),
            (Platform::Douyin, Mode::Peer, Some("www.douyin.com")) => identifier("/user/"),
            (Platform::Douyin, Mode::Peer, Some("v.douyin.com")) => identifier("/"),
            (Platform::Douyin, Mode::Peer, Some("www.iesdouyin.com")) => identifier("/share/user/"),
            (Platform::Kuaishou, Mode::Peer, Some("www.kuaishou.com")) => identifier("/profile/"),
            (Platform::Douyin, Mode::Live, Some("live.douyin.com")) => identifier("/"),
            (Platform::Kuaishou, Mode::Live, Some("live.kuaishou.com")) => {
                identifier("/u/")
                    || url
                        .query_pairs()
                        .any(|(key, value)| key == "liveStreamId" && !value.is_empty())
            }
            _ => false,
        }
    }

    fn normalize(&mut self) -> Result<(), String> {
        if self.platform == Platform::Xhs && (self.mode != Mode::Peer || self.ai.as_ref().is_some_and(|ai| ai.send)) {
            return Err("小红书仅支持同行主页筛选和生成草稿。".into());
        }
        if self.comment_days.is_some_and(|days| self.mode == Mode::Live || !matches!(days, 1 | 3 | 7)) {
            return Err("评论时间应选一天内、三天内或一周内，直播间无需设置。".into());
        }
        if !self.comment_regions.is_empty() {
            let allowed: Vec<&str> = serde_json::from_str(include_str!("../../runner/comment-regions.json"))
                .map_err(|_| "无法读取评论属地列表。")?;
            let mut seen = std::collections::HashSet::new();
            if self.platform != Platform::Douyin
                || self.mode == Mode::Live
                || self.comment_days.is_none()
                || self.comment_regions.iter().any(|region| {
                    !allowed.contains(&region.as_str()) || !seen.insert(region)
                })
            {
                return Err("请在抖音评论任务中选择有效且不重复的属地。".into());
            }
        }
        self.source = self.source.trim().to_owned();
        if !self.search_terms.is_empty() {
            let mut seen = std::collections::HashSet::new();
            if self.mode != Mode::Keyword
                || self.search_terms.len() > 5
                || self.search_terms[0] != self.source
                || self.search_terms.iter().any(|term| {
                    term.is_empty()
                        || term.trim() != term
                        || term.chars().any(char::is_control)
                        || term.chars().count() > 2048
                        || !seen.insert(keywords::normalize(term))
                })
            {
                return Err("请确认 1 到 5 个不同的搜索词，首个词应与任务来源一致。".into());
            }
        }
        if !self.valid_source() {
            return Err("请检查找客关键词或对应平台的链接。".into());
        }
        if !(1..=10_000).contains(&self.target) {
            return Err("目标线索数应在 1 到 10000 之间。".into());
        }
        if matches!(self.mode, Mode::Live) && !matches!(self.channel, Channel::Manual) {
            return Err("直播找客仅支持手动触达。".into());
        }
        let ai = self
            .ai
            .as_ref()
            .ok_or("请填写目标客户描述后再使用 AI 筛选。")?;
        ai.validate()?;
        if ai.send && matches!(self.channel, Channel::Manual) {
            return Err("仅采集不能启用发送。".into());
        }
        if matches!(self.channel, Channel::Manual) {
            self.per_video = 1;
        } else if !(1..=50).contains(&self.per_video) {
            return Err("每个视频最多触达 1 到 50 人。".into());
        }
        let mut unique = std::collections::HashSet::new();
        self.keywords = self
            .keywords
            .iter()
            .map(|word| word.trim())
            .filter(|word| !word.is_empty() && unique.insert(word.to_lowercase()))
            .map(String::from)
            .collect();
        if self.keywords.len() > 10 || self.keywords.iter().any(|word| word.chars().count() > 100) {
            return Err("评论关键词最多 10 个，每个最多 100 字。".into());
        }
        Ok(())
    }
}

#[derive(Clone)]
struct DraftStore(PathBuf);

impl DraftStore {
    fn open(&self) -> Result<Connection, String> {
        let directory = &self.0;
        std::fs::create_dir_all(directory).map_err(|_| "无法创建本地草稿目录。")?;
        let db = Connection::open(directory.join("drafts.sqlite"))
            .map_err(|_| "无法打开本地草稿库。")?;
        db.execute_batch(
            "CREATE TABLE IF NOT EXISTS drafts (
            platform TEXT NOT NULL, mode TEXT NOT NULL, content TEXT NOT NULL,
            PRIMARY KEY (platform, mode)
        )",
        )
        .map_err(|_| "无法初始化本地草稿库。")?;
        Ok(db)
    }

    fn list(&self) -> Result<Vec<Draft>, String> {
        let db = self.open()?;
        let mut statement = db
            .prepare("SELECT content FROM drafts")
            .map_err(|_| "无法读取草稿。")?;
        let rows = statement
            .query_map([], |row| row.get::<_, String>(0))
            .map_err(|_| "无法读取草稿。")?;
        let mut drafts = Vec::new();
        for row in rows {
            let content = row.map_err(|_| "无法读取草稿。")?;
            let mut draft: Draft =
                serde_json::from_str(&content).map_err(|_| "草稿格式无法识别。")?;
            // Legacy drafts remain readable. Saving or launching requires a description.
            if draft.ai.is_some() {
                draft.normalize()?;
            }
            drafts.push(draft);
        }
        Ok(drafts)
    }

    fn save(&self, mut draft: Draft) -> Result<Draft, String> {
        if let Some(ai) = &mut draft.ai {
            ai.send = false;
        }
        draft.normalize()?;
        let content = serde_json::to_string(&draft).map_err(|_| "无法编码草稿。")?;
        self.open()?
            .execute(
                "INSERT INTO drafts (platform, mode, content)
         VALUES (json_extract(?1, '$.platform'), json_extract(?1, '$.mode'), ?1)
         ON CONFLICT(platform, mode) DO UPDATE SET content = excluded.content",
                params![content],
            )
            .map_err(|_| "保存失败，请检查磁盘空间和目录权限。")?;
        Ok(draft)
    }
}

#[tauri::command]
async fn list_drafts(
    account: tauri::State<'_, session::Account>,
    session_id: String,
) -> Result<Vec<Draft>, String> {
    account.access(&session_id, |current| current.store.list())
}

#[tauri::command]
async fn save_draft(
    account: tauri::State<'_, session::Account>,
    session_id: String,
    draft: Draft,
) -> Result<Draft, String> {
    account.access(&session_id, |current| current.store.save(draft))
}

fn main() {
    tauri::Builder::default()
        .setup(|app| {
            app.manage(jobs::preview::Selection::default());
            app.manage(jobs::Workers::default());
            app.manage(session::Account::default());
            session::start(app.handle().clone());
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() == "main" {
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    window.app_handle().exit(0);
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            ai::preview_profile,
            session::software_login,
            session::software_logout,
            session::software_session,
            list_drafts,
            save_draft,
            jobs::stop,
            jobs::preview::preview_window,
            jobs::preview::preview_read,
            jobs::preview::preview_frames,
            jobs::inbox::inbox_settings_read,
            jobs::inbox::inbox_settings_save,
            jobs::inbox::conversations::inbox_list,
            jobs::inbox::conversations::inbox_open,
            jobs::inbox::conversations::inbox_pause,
            jobs::inbox::conversations::inbox_resume,
            jobs::inbox::conversations::inbox_draft_dismiss,
            workspace::snapshot,
            workspace::workspace_action
        ])
        .build(tauri::generate_context!())
        .expect("无法启动 Customers Clawer")
        .run(|app, event| {
            if let tauri::RunEvent::ExitRequested { code, api, .. } = event {
                session::exit_requested(app, code, &api);
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn semantic_task_requires_a_description_and_blocks_live_sending() {
        let mut draft = keyword(Platform::Douyin, "");
        draft.ai = None;
        assert!(draft.normalize().is_err());
        draft.ai = Some(ai::Settings::default());
        assert!(draft.normalize().is_err());
        draft.ai.as_mut().unwrap().target = "咨询课程的人".into();
        draft.normalize().unwrap();
        draft.ai.as_mut().unwrap().send = true;
        assert!(draft.normalize().is_err());
        draft.channel = Channel::CommentReply;
        draft.normalize().unwrap();
        draft.mode = Mode::Live;
        draft.source = "https://live.douyin.com/123".into();
        assert!(draft.normalize().is_err());
    }
    fn keyword(platform: Platform, source: &str) -> Draft {
        Draft {
            platform,
            mode: Mode::Keyword,
            source: source.into(),
            search_terms: vec![],
            comment_days: None,
            comment_regions: vec![],
            keywords: vec![" 报价 ".into(), "报价".into(), "联系".into()],
            target: 20,
            channel: Channel::Manual,
            per_video: 1,
            ai: Some(ai::Settings {
                target: "装修业主".into(),
                ..Default::default()
            }),
        }
    }

    #[test]
    fn drafts_survive_reopen_and_only_replace_the_same_platform_and_mode() {
        let directory = std::env::temp_dir().join(format!(
            "customers-clawer-drafts-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir(&directory).unwrap();
        let store = DraftStore(directory.clone());
        store.save(keyword(Platform::Douyin, "家装")).unwrap();
        store.save(keyword(Platform::Kuaishou, "家具")).unwrap();
        let mut live = keyword(Platform::Douyin, "https://live.douyin.com/123");
        live.mode = Mode::Live;
        store.save(live).unwrap();
        store
            .save(keyword(Platform::Douyin, " 小户型装修 "))
            .unwrap();
        let records = DraftStore(directory.clone()).list().unwrap();
        std::fs::remove_file(directory.join("drafts.sqlite")).unwrap();
        std::fs::remove_dir(directory).unwrap();
        assert_eq!(records.len(), 3);
        assert!(records
            .iter()
            .all(|draft| draft.keywords == ["报价", "联系"]));
        assert!(records.iter().any(|draft| draft.source == "小户型装修"));
        assert!(records.iter().any(|draft| draft.source == "家具"));
        assert!(records.iter().any(|draft| matches!(draft.mode, Mode::Live)));
    }

    #[test]
    fn live_rejects_cross_platform_links_and_automatic_outreach() {
        let mut draft = keyword(Platform::Kuaishou, "https://live.douyin.com/123");
        draft.mode = Mode::Live;
        assert!(draft.normalize().is_err());
        draft.source = "https://live.kuaishou.com/u/123".into();
        assert!(draft.normalize().is_ok());
        draft.channel = Channel::PrivateMessage;
        assert!(draft.normalize().is_err());
    }
}
