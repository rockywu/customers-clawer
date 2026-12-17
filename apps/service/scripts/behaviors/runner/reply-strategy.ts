import type { Decision, Settings } from './identify.js';
export function strategy(ai: Settings, d: Decision) {
  if (d.match !== 'yes') return null;
  const rule = ai.rules[d.scenario - 1];
  if (!rule && ai.strict) return null;
  const examples = (rule?.examples ?? '')
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);
  if (rule?.fixed && !examples.length) throw Error('AI_INVALID');
  return {
    goal: ai.goal,
    keywords: ai.keywords,
    forbidden: ai.forbidden,
    demand: d.demand,
    scenario: rule?.condition ?? '',
    instruction: rule?.goal ?? '',
    examples,
    fixed: rule?.fixed ? examples[0] : null,
  };
}
