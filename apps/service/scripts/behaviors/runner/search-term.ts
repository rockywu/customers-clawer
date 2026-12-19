import type { Host } from './account.js';
import { clean } from './identify.js';
export async function searchTerm(host: Host, hint?: string) {
  const task = host.task!;
  if (task.source) return task.source;
  if (!task.ai || task.mode !== 'keyword') throw Error('INVALID_JOB');
  host.report('正在生成找客关键词');
  const result = await host.ai('search', {
    target: clean(task.ai.target),
    instruction: hint ??
      '根据目标客户可能观看的作品提炼一个适合平台搜索的中文短词，2 到 12 个字，保留核心行业和需求，不包含个人信息、排除条件、标点和解释。',
  });
  if (
    typeof result.term !== 'string' ||
    !result.term.trim() ||
    result.term.length > 32 ||
    clean(result.term) !== result.term
  )
    throw Error('AI_INVALID');
  host.recordTerm(result.term);
  return result.term;
}
