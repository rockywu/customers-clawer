use super::{Platform, Workers, LOCK, STORAGE};
use crate::Mode;
use rusqlite::{params, Connection, OptionalExtension};
use serde::Deserialize;
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Read, Write};
use std::process::ChildStdout;
use std::sync::{Arc, Mutex};

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum Browse {
    Search { mode: Mode, keyword: String },
    Profile { job: i64, subject: String },
}

const INVALID: &str = "无法核对账号或来源链接，请刷新后重试。";
impl Browse {
    // No arbitrary URL from the renderer. Resolve the original customer's
    // profile from this software user's immutable acquisition record.
    pub(super) fn destination(
        &self,
        db: &Connection,
        platform: Platform,
        account: &str,
    ) -> Result<Value, String> {
        match self {
            Self::Search { mode, keyword } => {
                let word = keyword.trim();
                if platform != Platform::Douyin
                    || *mode == Mode::Keyword
                    || word.is_empty()
                    || word.chars().count() > 50
                    || word.chars().any(char::is_control)
                    || matches!(word, "." | "..")
                {
                    return Err(INVALID.into());
                }
                let mut url =
                    url::Url::parse("https://www.douyin.com/search").map_err(|_| INVALID)?;
                url.path_segments_mut().map_err(|_| INVALID)?.push(word);
                Ok(json!({"url":url.as_str(),"mode":mode}))
            }
            Self::Profile { job, subject } => {
                let owned: bool = db
                    .query_row(
                        "SELECT count(*)=1 FROM jobs WHERE id=? AND account_id=? AND platform=?",
                        params![job, account, platform.key()],
                        |r| r.get(0),
                    )
                    .map_err(|_| STORAGE)?;
                if !owned {
                    return Err(INVALID.into());
                }
                let profile: String = db
                    .query_row(
                        "SELECT profile FROM leads WHERE job=? AND subject=?",
                        params![job, subject],
                        |r| r.get(0),
                    )
                    .optional()
                    .map_err(|_| STORAGE)?
                    .ok_or(INVALID)?;
                if !profile_allowed(platform, &profile) {
                    return Err(INVALID.into());
                }
                Ok(json!({"url":profile,"mode":"profile"}))
            }
        }
    }
}

fn profile_allowed(platform: Platform, profile: &str) -> bool {
    let prefixes: &[&str] = match platform {
        Platform::Douyin => &["https://www.douyin.com/user/"],
        Platform::Xhs => &["https://www.xiaohongshu.com/user/profile/"],
        Platform::Kuaishou => &[
            "https://www.kuaishou.com/profile/",
            "https://live.kuaishou.com/profile/",
        ],
    };
    prefixes.iter().any(|base| {
        profile.strip_prefix(base).is_some_and(|id| {
            let id = id.strip_suffix('/').unwrap_or(id);
            !id.is_empty()
                && id != "self"
                && id.len() <= 256
                && id
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
        })
    })
}

// Only the latest canonical destination lives in memory, tied to the child.
#[derive(Default, Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Offer {
    url: String,
    token: String,
    selected: bool,
}

pub(super) type Candidate = Arc<Mutex<Offer>>;
pub(super) fn receive(output: ChildStdout) -> Candidate {
    let target = Candidate::default();
    let writer = target.clone();
    std::thread::spawn(move || {
        let mut reader = BufReader::new(output);
        loop {
            let mut line = String::new();
            let Ok(1..) = reader.by_ref().take(512).read_line(&mut line) else {
                break;
            };
            if !line.ends_with('\n') {
                if reader.skip_until(b'\n').is_err() {
                    break;
                }
                continue;
            }
            // The risk guard also writes diagnostics to stdout.
            let Some(line) = line.strip_prefix("picker:") else {
                continue;
            };
            let Ok(mut slot) = writer.lock() else { break };
            *slot = serde_json::from_str(line).unwrap_or_default();
        }
    });
    target
}

pub(crate) fn current(workers: &Workers, account: &str) -> Result<Option<Value>, String> {
    let active = workers.0.lock().map_err(|_| LOCK)?;
    for (id, run) in active.iter() {
        if run.profile != account || run.stopping {
            continue;
        }
        if let Some(slot) = &run.browse {
            let offer = slot.lock().map_err(|_| LOCK)?;
            return Ok(Some(
                json!({"id":id,"url":offer.url,"token":offer.token,"selected":offer.selected}),
            ));
        }
    }
    Ok(None)
}

// The child rechecks its live page before confirming a desktop click. Only
// an acknowledgment for that exact offer can finish the browser countdown.
pub(crate) fn pick(
    workers: &Workers,
    account: &str,
    id: i64,
    token: &str,
    applied: bool,
) -> Result<(), String> {
    let stale = "来源页面已变化，请重新选择。";
    let mut active = workers.0.lock().map_err(|_| LOCK)?;
    let run = active
        .get_mut(&id)
        .filter(|r| !r.stopping && r.profile == account && r.platform == Platform::Douyin)
        .ok_or(stale)?;
    let offer = run.browse.as_ref().ok_or(stale)?.lock().map_err(|_| LOCK)?;
    if offer.url.is_empty()
        || offer.token != token
        || offer.selected != applied
        || uuid::Uuid::parse_str(token).is_err()
    {
        return Err(stale.into());
    }
    writeln!(
        run.input,
        "{}:{}",
        if applied { "applied" } else { "pick" },
        token
    )
    .map_err(|_| stale.into())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn profile_routes_are_platform_scoped() {
        assert!(profile_allowed(
            Platform::Douyin,
            "https://www.douyin.com/user/x_1-2"
        ));
        assert!(profile_allowed(
            Platform::Kuaishou,
            "https://live.kuaishou.com/profile/x"
        ));
        for profile in [
            "https://www.kuaishou.com/profile/x",
            "https://www.douyin.com/user/self",
            "https://www.douyin.com/user/x?redirect=1",
            "file:///etc/hosts",
            "https://www.douyin.com/user/x%2Fy",
            "https://www.douyin.com/user/x/extra",
        ] {
            assert!(!profile_allowed(Platform::Douyin, profile));
        }
    }
}
