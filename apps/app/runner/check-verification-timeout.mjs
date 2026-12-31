// Run against a built runner directory. Pause the real renderer, never change
// the platform document, inject a challenge or touch a signed-in profile.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';

const runner = process.argv[2] ? pathToFileURL(join(process.argv[2], 'worker.js')) : new URL('./dist/', import.meta.url);
const { launchProfile } = await import(new URL('chrome-profile.js', runner));
const { PlatformRiskGuard } = await import(new URL('risk-guard.js', runner));

test('Chrome 页面检查超时', { timeout: 85000 }, async t => {
  const profile = await mkdtemp(join(tmpdir(), 'radar-verification-'));
  console.log('Temporary profile', profile);
  let context;
  try {
    context = await launchProfile(profile);
    const page = context.pages()[0];
    const url = 'https://www.douyin.com/robots.txt';
    const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 15000 });
    assert.ok(response?.ok() && page.url() === url);
    console.log('Chrome', context.browser()?.version(), 'DPR', await page.evaluate(() => devicePixelRatio));
    await t.test('普通采集检查只筛查候选，强制复核和导航后重新完整检查', async () => {
      const guard = new PlatformRiskGuard(context, () => context.close(), { loginPlatform: 'douyin' });
      guard.enableTaskPause(() => {}, async () => {
        assert.equal((await guard.observeChanges()).present, false);
      });
      try {
        await guard.check();
        const initial = guard.scanGeneration;
        assert.ok(initial > 0);
        const start = performance.now();
        for (let i = 0; i < 10; i++) await guard.check();
        console.log('10 checks (ms)', Math.round(performance.now() - start));
        assert.equal(guard.scanGeneration, initial);
        guard.invalidate();
        await guard.check();
        assert.ok(guard.scanGeneration > initial);
        const before = guard.scanGeneration;
        await page.reload({ waitUntil: 'domcontentloaded', timeout: 15000 });
        await guard.check();
        assert.ok(guard.scanGeneration > before);
        const after = guard.scanGeneration;
        assert.equal((await guard.observe()).present, false);
        assert.ok(guard.scanGeneration > after);
        guard.disableTaskPause();
        const delivery = guard.scanGeneration;
        await guard.check();
        assert.ok(guard.scanGeneration > delivery);
      } finally {
        await guard.dispose();
      }
    });
    const session = await context.newCDPSession(page);
    await session.send('Debugger.enable');
    async function stalled(mode, resumeAfterMs) {
      const paused = once(session, 'Debugger.paused', { signal: AbortSignal.timeout(4000) });
      await session.send('Debugger.pause');
      const ready = page.evaluate(() => document.readyState);
      let timer, guard;
      try {
        await paused;
        const changes = [];
        guard = new PlatformRiskGuard(context, () => context.close(), {
          mode, loginPlatform: 'douyin', onChange: event => changes.push(event.source),
        });
        timer = setTimeout(() => session.send('Debugger.resume').catch(() => {}), resumeAfterMs);
        if (!mode) {
          await assert.rejects(guard.check(), /PLATFORM_RISK_OBSERVATION_TIMEOUT/);
          return;
        }
        const state = await guard.observe();
        assert.equal(page.isClosed(), false);
        assert.ok(state.revision > 0, '必须实际触发检查超时');
        if (mode === 'manual-recheck') {
          assert.equal(state.present, false);
          assert.equal(guard.observationTimedOut, false);
        } else {
          assert.equal(state.present, true);
          assert.equal(guard.observationTimedOut, true);
          assert.deepEqual(changes, ['timeout']);
          await ready;
          const fresh = await guard.observe();
          assert.equal(fresh.present, false);
          assert.ok(fresh.revision > state.revision);
        }
      } finally {
        clearTimeout(timer);
        await session.send('Debugger.resume').catch(() => {});
        await ready;
        await guard?.dispose();
      }
    }
    await t.test('搜索预检短暂超时后，在原页复查成功', () => stalled('manual-recheck', 3300));
    await t.test('采集连续超时保持阻塞，恢复后仅完整复查可解除', () => stalled('task-pause', 9200));
    await t.test('非暂停路径仍然拒绝不确定的检查结果', () => stalled(undefined, 5000));
  } finally {
    await context?.close();
    await rm(profile, { recursive: true, force: true, maxRetries: 3 });
  }
});
