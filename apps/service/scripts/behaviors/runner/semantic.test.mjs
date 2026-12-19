import { test } from 'node:test';
import assert from 'node:assert/strict';
import { select, identifyRequest } from './dist/identify.js';
import { strategy } from './dist/reply-strategy.js';
import { checkReply } from './dist/reply-check.js';
import { answer } from './dist/answer.js';
import { deliver, deliveryQueue } from './dist/delivery.js';
import { searchTerm } from './dist/search-term.js';
const ai = {
  goal: '先了解需求',
  target: '找报培训的人',
  strict: true,
  forbidden: '保过，收益',
  rules: [
    { condition: '报名', goal: '询问方向', examples: '想学什么方向？', fixed: false },
    { condition: '费用', goal: '', examples: '之前学过吗？', fixed: true },
  ],
};
const rows = ['one', 'one', 'two', 'three'].map((subject, i) => ({
  candidate: {
    subject,
    id: 'private-id-' + i,
    text: '费用？ @昵称 13900000000',
    profile: 'https://example.org/',
  },
  source: { content: { title: '课程', url: 'https://example.org/' } },
}));
const yes = { index: 1, match: 'yes', score: 2, scenario: 1, reason: '报名咨询', demand: '了解时间' };
const fee = { ...yes, index: 2, score: 3, scenario: 2 };
const decisions = [
  yes,
  fee,
  { ...yes, index: 3, match: 'unsure', score: 0, scenario: 0 },
  { ...yes, index: 4, scenario: 0 },
];
test('identify only sends anonymous references and preserves candidate mapping', () => {
  const req = identifyRequest(ai, ['报名'], rows);
  assert.deepEqual(
    req.comments.map((c) => c.candidate),
    [1, 1, 2, 3],
  );
  assert.doesNotMatch(JSON.stringify(req), /one|private-id|昵称|13900000000|example.org/);
  assert.deepEqual(
    select(rows, decisions, ai.rules).map((v) => v.row),
    [rows[1], rows[3]],
  );
  const ranked = decisions.map((d, i) => ({ ...d, fit: { total: [75, 60, 0, 90][i] } }));
  assert.deepEqual(select(rows, ranked, ai.rules).map((v) => v.row), [rows[3], rows[0]]);
  assert.throws(() => select(rows, [yes, yes, ...decisions.slice(2)], ai.rules));
  assert.throws(() => select(rows, decisions.slice(1), ai.rules));
});
test('strict rules do not discard prospects, fixed replies skip generation, prohibited terms stop', async () => {
  assert.equal(strategy(ai, decisions[3]), null);
  assert.equal(strategy({ ...ai, strict: false }, decisions[3]).scenario, '');
  assert.equal(strategy(ai, yes).goal, ai.goal);
  assert.equal(strategy(ai, yes).instruction, '询问方向');
  assert.equal(
    await answer({ task: { channel: 'comment_reply', ai }, report() {} }, rows[1], fee),
    '之前学过吗？',
  );
  assert.equal(await answer({ task: { channel: 'manual', ai } }, rows[1], fee), '');
  assert.throws(() => checkReply('保过', ai.forbidden));
  assert.throws(() => checkReply('收益', ai.forbidden));
  assert.throws(() => checkReply('请联系13900000000', ''));
});
test('explicit search has no paid call, draft-only and live cannot enter delivery', async () => {
  assert.equal(await searchTerm({ task: { source: '培训' } }), '培训');
  await assert.rejects(
    deliver({ task: { ai, channel: 'comment_reply' } }, { mode: 'keyword' }, '', rows[0], ''),
    /INVALID_JOB/,
  );
  await assert.rejects(
    deliver(
      { task: { ai: { ...ai, send: true }, channel: 'private_message' } },
      { mode: 'live' },
      '',
      rows[0],
      '',
    ),
    /INVALID_JOB/,
  );
});

test('delivery cap is per video and spans batches while keeping draft order', () => {
  const queue = deliveryQueue(1);
  const row = (id) => ({ source: { content: { id } }, candidate: { item: id } });
  queue.add(row('a'), 'first');
  queue.add(row('b'), 'other video');
  queue.add(row('a'), 'another batch');
  assert.deepEqual(queue.pending.map((v) => v.text), ['first', 'other video']);
  assert.throws(() => queue.add({ ...row('a'), candidate: { item: 'b' } }, 'wrong'));
  for (const n of [0, 51, undefined, 1.5]) assert.throws(() => deliveryQueue(n));
});
