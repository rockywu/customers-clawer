use serde::{Deserialize, Serialize};
#[derive(Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields, default)]
pub struct Settings {
    pub target: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub profile: Option<Profile>,
    pub goal: String,
    pub keywords: String,
    pub forbidden: String,
    pub strict: bool,
    pub rules: Vec<Rule>,
    pub send: bool,
}
#[derive(Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields, default)]
pub struct Rule {
    condition: String,
    goal: String,
    examples: String,
    fixed: bool,
}
impl Settings {
    pub(super) fn check_reply_rules(&self, words: &[String]) -> Result<(), String> {
        if self.rules.iter().any(|rule| rule.examples.lines().any(|line| super::keywords::reply_blocked(line, words))) {
            return Err("回复规则的参考短语中有不能使用的词，请修改后重试。".into());
        }
        Ok(())
    }

    pub fn validate(&self) -> Result<(), String> {
        let valid = |text: &str, n| !text.contains('\0') && text.chars().count() <= n;
        if self.target.trim().is_empty()
            || !valid(&self.target, 1000)
            || !valid(&self.goal, 500)
            || !valid(&self.keywords, 300)
            || !valid(&self.forbidden, 300)
        {
            return Err("请填写目标客户描述（最多 1000 字），检查回复意图和关键词长度。".into());
        }
        if let Some(profile) = &self.profile {
            profile.validate()?;
        }
        if self.rules.len() > 10 || (self.strict && self.rules.is_empty()) {
            return Err("请设置 1 到 10 条语义回复规则。".into());
        }
        for rule in &self.rules {
            if rule.condition.trim().is_empty()
                || !valid(&rule.condition, 300)
                || !valid(&rule.goal, 500)
                || !valid(&rule.examples, 1000)
                || (rule.goal.trim().is_empty() && rule.examples.trim().is_empty())
                || (rule.fixed
                    && (rule.examples.trim().is_empty()
                        || rule.examples.lines().any(|s| !valid(s, 100))))
            {
                return Err("请填写场景条件和回复意图或参考短语，固定话术每行最多 100 字。".into());
            }
        }
        Ok(())
    }
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Profile {
    version: u8,
    industry: String,
    description: String,
    minimum: u8,
    clarity: u8,
}

impl Profile {
    fn validate(&self) -> Result<(), String> {
        let valid = |s: &str, limit| {
            !s.trim().is_empty() && !s.contains('\0') && s.chars().count() <= limit
        };
        if self.version != 1
            || !valid(&self.industry, 60)
            || !valid(&self.description, 1000)
            || !(1..=100).contains(&self.minimum)
            || self.clarity > 100
            || self.clarity % 20 != 0
        {
            return Err("客户画像无效，请检查行业、画像描述和最低匹配分。".into());
        }
        Ok(())
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Preview {
    profile: Profile,
    missing: Vec<String>,
    advice: String,
    #[serde(default, rename = "searchTerms", skip_serializing_if = "Vec::is_empty")]
    search_terms: Vec<String>,
}

const UNKNOWN: &str = "未取得画像结果，本次可能已计费，请先核对用量。";

fn generate(
    dir: std::path::PathBuf,
    target: String,
    search_platform: Option<super::Platform>,
) -> Result<Preview, String> {
    use std::{io::Write, process::Stdio};
    let mut child =
        super::jobs::worker_command(dir.join(if cfg!(windows) { "node.exe" } else { "node" }))
            .arg(dir.join("profile-preview.js"))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| "无法启动画像分析组件。")?;
    let request = serde_json::json!({"target":target,"searchPlatform":search_platform});
    let sent = child
        .stdin
        .take()
        .unwrap()
        .write_all(request.to_string().as_bytes());
    let output = child.wait_with_output().map_err(|_| UNKNOWN)?;
    if sent.is_err() || !output.status.success() || output.stdout.len() > 32768 {
        return Err(UNKNOWN.into());
    }
    let value: serde_json::Value = serde_json::from_slice(&output.stdout).map_err(|_| UNKNOWN)?;
    if let Some(code) = value["error"].as_str() {
        return Err(match code {
            "AI_AUTH" => "AI 服务鉴权失败，请检查令牌和模型密钥。",
            "AI_QUOTA" => "模型余额不足，请检查额度。",
            "AI_OFFLINE" => "无法连接 AI 服务，请检查本地服务和网络。",
            "AI_BUSY" => "AI 服务繁忙，请稍后再试。",
            "AI_OUTPUT" => "模型返回的画像不完整，原描述已保留。",
            "AI_INVALID" => "请检查原始意向描述。",
            _ => UNKNOWN,
        }
        .into());
    }
    let out: Preview = serde_json::from_value(value).map_err(|_| UNKNOWN)?;
    out.profile.validate()?;
    if search_platform.is_some()
        && (!(1..=5).contains(&out.search_terms.len())
            || out.search_terms.iter().any(|word| {
                word.trim().is_empty()
                    || word.chars().count() > 32
                    || word.chars().any(char::is_control)
                    || word.contains("[已隐去]")
            }))
    {
        return Err("模型返回的画像不完整，原描述已保留。".into());
    }
    let mut keys =
        std::collections::HashSet::from(["industry", "need", "scope", "action", "exclude"]);
    if !out.missing.iter().all(|k| keys.remove(k.as_str()))
        || out.profile.clarity as usize != keys.len() * 20
        || out.advice.trim().is_empty()
        || out.advice.chars().count() > 500
    {
        return Err(UNKNOWN.into());
    }
    Ok(out)
}

#[tauri::command]
pub async fn preview_profile(
    app: tauri::AppHandle,
    account: tauri::State<'_, super::session::Account>,
    session_id: String,
    target: String,
    search_platform: Option<super::Platform>,
) -> Result<Preview, String> {
    use std::sync::Mutex;
    static PREVIEW: Mutex<()> = Mutex::new(());
    if target.trim().is_empty() || target.contains('\0') || target.chars().count() > 1000 {
        return Err("请填写目标客户描述，最多 1000 字。".into());
    }
    account.access(&session_id, |current| {
        if search_platform.is_some() {
            let db = super::jobs::open(&current.store)?;
            if super::keywords::ensure_snapshot(&db).is_err() {
                super::keywords::sync(&current.pipe, &db)?;
            }
        }
        Ok(())
    })?;
    let dir = super::jobs::runner(&app)?;
    let mut out = tauri::async_runtime::spawn_blocking(move || {
        let _guard = PREVIEW
            .try_lock()
            .map_err(|_| "正在分析画像，请等待本次分析结束。")?;
        generate(dir, target, search_platform)
    })
    .await
    .map_err(|_| UNKNOWN)??;
    account.access(&session_id, |current| {
        if let Some(platform) = search_platform {
            let db = super::jobs::open(&current.store)?;
            super::keywords::filter_suggestions(&db, platform, &mut out.search_terms)?;
        }
        Ok(out)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn profile_validates_version_limits_and_legacy_settings() {
        let legacy: Settings = serde_json::from_value(json!({"target":"找学员"})).unwrap();
        legacy.validate().unwrap();
        assert!(serde_json::to_value(&legacy)
            .unwrap()
            .get("profile")
            .is_none());
        let mut data = json!({"target":"找学员","profile":{
            "version":1,"industry":"教育","description":"问学费","minimum":60,"clarity":40
        }});
        for (key, bad) in [
            ("version", json!(2)),
            ("industry", json!(" ")),
            ("minimum", json!(0)),
            ("minimum", json!(101)),
            ("clarity", json!(91)),
            ("description", json!("界".repeat(1001))),
        ] {
            let previous = data["profile"][key].take();
            data["profile"][key] = bad;
            let settings: Settings = serde_json::from_value(data.clone()).unwrap();
            assert!(settings.validate().is_err(), "{key}");
            data["profile"][key] = previous;
        }
    }
}
