import assert from 'node:assert/strict';
import { validateLeadGoalPlan } from 'ai-commenting';
import { crawlers, routes } from './platforms.mjs';

assert.equal(typeof validateLeadGoalPlan, 'function');
assert.equal(routes.length, 6);
for (const platform of ['douyin', 'kuaishou']) {
  const crawler = crawlers[platform];
  assert.equal(typeof crawler.collect, 'function');
  assert.equal(typeof crawler.outreach, 'function');
  for (const mode of ['keyword', 'peer', 'live']) {
    const chain = crawler.chain(mode);
    assert.equal(chain.id, platform + '.' + mode);
    assert.equal(typeof (mode === 'live' ? chain.parseLive : chain.parse), 'function');
    console.log(chain.id);
  }
}
