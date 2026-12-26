import type { Request, Response } from 'playwright';
import { setTimeout as delay } from 'node:timers/promises';
import {
  object,
  published,
  readRecoveryBody,
  type ChainRuntime,
  type SearchWork,
} from 'playwright-tools/runtime';
import {
  douyinSearchQuery,
  recentComprehensiveDouyinSearch,
  successfulDouyinVideoSearch,
} from './douyin-search-contract.js';

/** One task attempt owns this map; no cross-account or old-DOM authorization. */
export function observeRecentDouyinResults(runtime: ChainRuntime, entry: string) {
  // null is an explicit conflict; a row without a time may still be completed later.
  const works = new Map<string, SearchWork | null>();
  const observed = new WeakMap<Request, number>();
  let generation = 0;
  let confirmedEmpty = false;
  let active = true;
  const request = (value: Request) => {
    if (
      active &&
      generation > 0 &&
      recentComprehensiveDouyinSearch(value) &&
      douyinSearchQuery(value) === entry
    )
      observed.set(value, generation);
  };
  const inspect = async (response: Response) => {
    const value = response.request();
    const revision = observed.get(value);
    if (
      !active ||
      revision !== generation ||
      !revision ||
      response.status() !== 200 ||
      response.url() !== value.url() ||
      response.fromServiceWorker() ||
      value.redirectedFrom()
    )
      return;
    if (!['xhr', 'fetch'].includes(value.resourceType())) return;
    try {
      if (value.frame() !== runtime.page.mainFrame()) return;
    } catch {
      return;
    }
    const body = await readRecoveryBody(response, 2_000_000, Math.min(2000, runtime.remaining()));
    if (
      !active ||
      revision !== generation ||
      runtime.signal.aborted ||
      body.result !== 'json' ||
      !successfulDouyinVideoSearch(body.value)
    )
      return;
    const root = object(body.value),
      data = object(root.data);
    const rows = Array.isArray(root.data) ? root.data : (root.aweme_list ?? data.aweme_list);
    if (!Array.isArray(rows)) return;
    confirmedEmpty = rows.length === 0 && (root.has_more ?? data.has_more) === 0;
    for (const row of rows) {
      const item = object(row),
        work = object(item.aweme_info ?? item);
      if (typeof work.aweme_id !== 'string' || !/^\d{1,32}$/.test(work.aweme_id)) continue;
      if (works.size >= 10000 && !works.has(work.aweme_id)) continue;
      const id = work.aweme_id;
      const previous = works.get(id);
      const publishedAt = published(work.create_time);
      if (
        previous === null ||
        (work.create_time != null && !publishedAt) ||
        (previous?.publishedAt && publishedAt && previous.publishedAt !== publishedAt)
      ) {
        works.set(id, null);
        continue;
      }
      works.set(id, {
        id,
        publishedAt: publishedAt ?? previous?.publishedAt ?? null,
        title:
          (typeof work.item_title === 'string' && work.item_title.trim().slice(0, 500)) ||
          previous?.title ||
          '',
        description:
          (typeof work.desc === 'string' && work.desc.trim().slice(0, 2000)) ||
          previous?.description ||
          '',
      });
    }
  };
  const response = (value: Response) => {
    void inspect(value).catch(() => {});
  };
  runtime.page.on('request', request);
  runtime.page.on('response', response);
  return {
    activate: () => {
      generation++;
      confirmedEmpty = false;
      works.clear();
    },
    empty: () => active && confirmedEmpty && !works.size,
    selected: async (item: string) => {
      const deadline = performance.now() + Math.max(0, Math.min(3000, runtime.remaining() - 1000));
      while (active && !works.has(item) && performance.now() < deadline) {
        runtime.signal.throwIfAborted();
        await delay(100, undefined, { signal: runtime.signal });
      }
      const work = works.get(item);
      return work === null ? { id: item, publishedAt: null, title: '', description: '' } : work;
    },
    dispose: () => {
      active = false;
      works.clear();
      runtime.page.off('request', request);
      runtime.page.off('response', response);
    },
  };
}
