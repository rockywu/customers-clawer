import { searchTerm } from './search-term.js';
import { collectChain, type ChainDefinition } from 'playwright-tools/runtime';
import { applyRelease, type ReleaseFrame } from './release.js';
import { account, type Host } from './account.js';
import { observeLiveOwner } from './kuaishou-live-owner.js';
import { recheckSearch } from './search-recheck.js';

import { identify, type Decision, type Row } from './identify.js';
import { answer } from './answer.js';
import { deliveryQueue, type deliver } from './delivery.js';

export async function collect(host: Host, chain: ChainDefinition, frame: ReleaseFrame, send?: typeof deliver) {
  const { platform, task, page, signal, report, check } = host;
  if (!task || task.mode !== chain.mode || platform !== chain.platform) throw Error('INVALID_JOB');
  if (task.ai?.send && !send) throw Error('INVALID_JOB');
  const release = applyRelease(chain, frame);
  const read = () => account(host, release.timeout('account.verify'), 30_000);
  const { identity, webUserId } = await read();
  const entry = await searchTerm(host);
  // A manual search can be challenged on its first submission. Keep the
  // preflight separate from collection and re-read the authenticated owner.
  // Older desktop releases do not expose the trigger type.
  if (platform === 'douyin' && task.mode === 'keyword' && (host.manualStart ?? host.previousVerification())) {
    await recheckSearch(page, entry, signal, report, release.chain.search, host.observer());
    const fresh = await read();
    if (fresh.identity.web_id !== identity.web_id) throw Error('CHANGED');
  }
  host.startGuard();
  await check();
  if (platform === 'kuaishou' && task.mode === 'live') {
    if (!webUserId || !(await observeLiveOwner(page, identity.web_id, webUserId, check)))
      throw Error('LIVE_OWNER');
  }
  const stages: Record<string, string> = {
    search: '正在搜索',
    list: '正在读取作品',
    comments: '正在读取评论',
    submit: '正在保存线索',
    live: '正在读取直播间',
  };
  report(task.mode === 'keyword' ? stages.search : '正在打开来源');
  const matches = new WeakMap<Row['candidate'], Decision>();
  const queue = task.ai?.send ? deliveryQueue(task.perVideo) : null;
  const result = await collectChain(
    release.chain,
    {
      page,
      signal,
      check,
      remaining: host.remaining,
      release: { timeout: release.timeout, waits: release.waits, selectors: release.chain },
    },
    entry,
    {
      untilTarget: true,
      actions: 0,
      scans: 0,
      target: task.target,
      commentKeywords: task.ai ? [] : task.keywords,
      selectBatch: task.ai
        ? async (rows) => {
            const selected = await identify(host, rows);
            return selected.map(({ row, decision }) => {
              matches.set(row.candidate, decision);
              return row;
            });
          }
        : undefined,
    },
    { items: [], scanned: 0, confirmed: 0, events: [] },
    async (candidate, source) => {
      const d = matches.get(candidate);
      if (task.ai && !d) throw Error('AI_INVALID');
      const receipt = await host.submit(candidate, source, d);
      if (receipt.added && d) {
        const row = { candidate, source };
        const text = await answer(host, row, d);
        if (text) {
          await host.draft(candidate, text);
          queue?.add(row, text);
        }
      }
      return receipt;
    },
    async (progress) => report(stages[progress.stage ?? ''] ?? '正在采集', progress.readCount),
  );
  // Navigation for delivery must never invalidate the active collection page.
  if (result.confirmed !== task.target) throw Error('INSUFFICIENT');
  if (send && queue) {
    for (const { row, text } of queue.pending) await send(host, release.chain, identity.web_id, row, text);
  }
}
