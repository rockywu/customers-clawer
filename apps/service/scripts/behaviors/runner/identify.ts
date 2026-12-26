import type { Candidate, SourcePath } from 'playwright-tools/runtime';
import type { Host } from './account.js';

export type Rule = { condition: string; goal: string; examples: string; fixed: boolean };
export type Settings = {
  target: string;
  goal: string;
  keywords: string;
  forbidden: string;
  rules: Rule[];
  strict: boolean;
  send: boolean;
};
export type Row = { candidate: Candidate; source: SourcePath };
export type Decision = {
  index: number;
  match: 'yes' | 'no' | 'unsure';
  score: number;
  fit?: { total: number };
  demand: string;
  reason: string;
  scenario: number;
};

const instruction = `逐条判断评论作者是否属于 persona.target，结合作品上下文、同一 candidate 的其他评论。keywords 仅提示需求，同义表达也可以入选，不因只命中关键词入选。排除广告、同行推销、否定和闲聊，证据不足标 unsure。
独立于是否命中回复场景判断客户。yes 的 score 为 1 一般相关、2 明确咨询、3 明确询价、预约或购买。“要准备多少钱”也算明确询价，优先给 3。scenarios 按输入顺序从 1 编号，只选最主要的语义，冲突时优先明确问题，再按配置顺序。未命中为 0。no/unsure 的 score、scenario 都必须为 0。demand 概括需求，reason 说明判断依据，各限 50 字，不复述个人信息。
每个输入序号必须恰好返回一次，只输出 JSON 对象 {"decisions":[{"index":1,"match":"yes","score":2,"scenario":0,"demand":"了解课程","reason":"咨询开课时间"}]}。match 仅 yes/no/unsure。`;

// Anonymous indices only. The original evidence stays with the task.
export function clean(text: string) {
  return Array.from(text.replace(/https?:\/\/\S+|[\w.+-]+@[\w.-]+|@[^\s，。]+|\d{7,}/gu, '[已隐去]'))
    .slice(0, 800)
    .join('')
    .trim();
}
export function identifyRequest(ai: Settings, keywords: string[], rows: Row[], hint?: string) {
  const people = new Map<string, number>();
  const comments = rows.map(({ candidate: c }, i) => {
    if (!people.has(c.subject)) people.set(c.subject, people.size + 1);
    return { id: String(i + 1), candidate: people.get(c.subject), text: clean(c.text) };
  });
  return {
    version: 4,
    instruction: hint ?? instruction,
    persona: { target: clean(ai.target) },
    keywords: keywords.map(clean),
    scenarios: ai.rules.map((rule) => clean(rule.condition)),
    video: { title: clean(rows[0].source.content.title) },
    comments,
  };
}
export function select(rows: Row[], decisions: Decision[], rules: Rule[]) {
  if (!Array.isArray(decisions) || decisions.length !== rows.length) throw Error('AI_INVALID');
  const rank = (decision: Decision) => decision.fit?.total ?? decision.score;
  const best = new Map<string, { row: Row; decision: Decision }>();
  for (const [i, d] of decisions.entries()) {
    if (
      !d ||
      d.index !== i + 1 ||
      !['yes', 'no', 'unsure'].includes(d.match) ||
      !Number.isInteger(d.scenario) ||
      d.scenario < 0 ||
      d.scenario > rules.length ||
      typeof d.reason !== 'string' ||
      !d.reason.trim()
    )
      throw Error('AI_INVALID');
    if (d.match !== 'yes') continue;
    if (![1, 2, 3].includes(d.score) || typeof d.demand !== 'string' || !d.demand.trim())
      throw Error('AI_INVALID');
    const row = rows[i],
      key = row.candidate.subject;
    const previous = best.get(key);
    if (!previous || rank(previous.decision) < rank(d)) best.set(key, { row, decision: d });
  }
  return [...best.values()].sort((a, b) => rank(b.decision) - rank(a.decision));
}
export async function identify(host: Host, rows: Row[], hint?: string, cache?: {
  decision(c:Candidate): Decision|undefined;
  analyzed(c:Candidate,d:Decision):void;
  save():void;
}) {
  const task = host.task!,
    ai = task.ai;
  rows = rows.filter((r) => clean(r.candidate.text) && host.eligible(r.candidate));
  if (!rows.length) return [];
  // A resumed page may return a different batch order. Match by original
  // comment identity and text, not the model's batch-local index.
  const decisions = rows.map(r => cache?.decision(r.candidate));
  const fresh = rows.filter((_,i) => !decisions[i]);
  if (fresh.length) {
    host.report('正在分析客户需求');
    const result = await host.ai('analyze', identifyRequest(ai, task.keywords, fresh, hint));
    const selected = select(fresh,result.decisions,ai.rules);
    if (!cache) return selected;
    let j = 0;
    for (const [i,row] of rows.entries()) {
      if (decisions[i]) continue;
      const decision = result.decisions[j++];
      decisions[i] = decision;
      cache.analyzed(row.candidate,decision);
    }
    cache.save();
    if (fresh.length===rows.length) return selected;
  }
  return select(rows, decisions.map((d,i)=>({...d!,index:i+1})), ai.rules);
}
