import assert from 'node:assert/strict';
import test from 'node:test';
import { leadIntentScores } from './lead-intent.js';

test('scores follow exact source IDs, ignoring order, unknown and ambiguous comments', () => {
  const sources = ['02', '2', 'a', 'a', 'b', 'a'].map((comment_id) => ({ comment_id }));
  const scores = leadIntentScores(
    { version: 1, byCommentId: { b: 1, a: 3, other: 2, '2': 3, '02': 2 } },
    sources,
  );
  assert.deepEqual(Object.fromEntries(scores), { '02': 2, '2': 3, b: 1 });
});

test('missing, inherited, malformed or newer ratings never imply intent', () => {
  const sources = [{ comment_id: '1' }];
  for (const value of [
    undefined,
    null,
    { version: 2, byCommentId: { '1': 3 } },
    { version: 1, byCommentId: [0, 2] },
    { version: 1, byCommentId: Object.create({ '1': 3 }) },
    ...[null, true, '2', 0, 1.5, 4].map((score) => ({ version: 1, byCommentId: { '1': score } })),
  ]) {
    assert.equal(leadIntentScores(value, sources).size, 0);
  }
});
