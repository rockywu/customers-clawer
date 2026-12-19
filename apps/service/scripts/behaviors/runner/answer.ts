import type { Host } from './account.js';
import { clean, type Decision, type Row } from './identify.js';
import { strategy } from './reply-strategy.js';
import { checkReply } from './reply-check.js';

const instruction = `依照 persona.goal 和当前场景 instruction 表达回复意图，优先回应原评论具体问题。keywords 表达希望带入的含义，examples 是可改写的参考短语，禁止使用 forbidden 中的词。公开评论使用独立第三方视角，不假装作者、顾客或店家。私信礼貌说明所问需求。不提供未给出的业务事实。只输出一条可用的单行纯文本，100 字内，不带前缀、引号和解释。`;
export async function answer(host: Host, row: Row, d: Decision) {
  const { channel, ai } = host.task!;
  if (channel === 'manual' || !ai) return '';
  const policy = strategy(ai, d);
  if (!policy) return '';
  host.report('正在生成回复');
  if (policy.fixed) return checkReply(policy.fixed, ai.forbidden);
  return checkReply(await generateReply(host, row, policy), ai.forbidden);
}

export async function generateReply(
  host: Host,
  row: Row,
  policy: NonNullable<ReturnType<typeof strategy>>,
  hint?: string,
) {
  const { channel } = host.task!;
  host.report('正在生成回复');
  const result = await host.ai('reply', {
    instruction: hint ?? instruction,
    channel,
    persona: policy,
    video: { title: clean(row.source.content.title) },
    comment: { id: '1', text: clean(row.candidate.text) },
  });
  if (result.commentId !== '1' || result.channel !== channel) throw Error('AI_INVALID');
  return result.text;
}
