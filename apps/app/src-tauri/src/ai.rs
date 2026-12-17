use serde::{Deserialize, Serialize};
#[derive(Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields, default)]
pub struct Settings {
    pub target: String,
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
