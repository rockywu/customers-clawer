import type { Page, Request, Response } from 'playwright';
import { readRecoveryBody, type ChainRuntime } from 'playwright-tools/runtime';
import { isDouyinProfileWorksUrl, parseDouyinProfileWorks } from './profile-work-contract.js';
import { retainDouyinWorkDetail } from './work-detail-contract.js';

const observations = new WeakMap<
  Page,
  { read(item: string): Promise<ReturnType<typeof retainDouyinWorkDetail>> }
>();

/** The profile list precedes item opening, so its lifetime belongs to the attempt. */
export function observeDouyinProfileWorks(runtime: ChainRuntime, navigation: string) {
  runtime.signal.throwIfAborted();
  const profile = new URL(navigation).pathname.match(/^\/user\/([A-Za-z0-9_-]{1,256})\/?$/)?.[1];
  if (!profile || new URL(navigation).origin !== 'https://www.douyin.com')
    throw new Error('PLATFORM_SOURCE_INVALID');
  let active = true;
  const works = new Map<string, ReturnType<typeof retainDouyinWorkDetail>>();
  const requests = new WeakSet<Request>();
  const pending = new Set<Promise<void>>();
  const current = () =>
    active &&
    !runtime.signal.aborted &&
    !runtime.page.isClosed() &&
    observations.get(runtime.page) === observation;
  const request = (value: Request) => {
    try {
      const page = new URL(runtime.page.url());
      if (
        current() &&
        page.origin === 'https://www.douyin.com' &&
        page.pathname.replace(/\/$/, '') === '/user/' + profile &&
        isDouyinProfileWorksUrl(value.url(), profile) &&
        ['xhr', 'fetch'].includes(value.resourceType()) &&
        value.method() === 'GET' &&
        !value.redirectedFrom() &&
        value.frame() === runtime.page.mainFrame()
      )
        requests.add(value);
    } catch {
      /* Detached and worker frames cannot supply profile evidence. */
    }
  };
  const inspect = async (response: Response) => {
    if (
      !current() ||
      !requests.has(response.request()) ||
      response.fromServiceWorker() ||
      response.status() !== 200 ||
      !isDouyinProfileWorksUrl(response.url(), profile)
    )
      return;
    const body = await readRecoveryBody(response, 2_000_000, Math.min(2000, runtime.remaining()));
    if (!current()) return;
    const parsed = body.result === 'json' ? parseDouyinProfileWorks(body.value, profile) : null;
    if (parsed) {
      for (const [item, detail] of parsed) {
        // Bounded attempt-local cache; later responses cannot erase immutable evidence.
        if (works.size >= 500 && !works.has(item)) continue;
        works.set(item, retainDouyinWorkDetail(works.get(item), detail));
      }
    }
    console.info(
      'PLATFORM_PROFILE_WORK_DIAGNOSTIC',
      JSON.stringify({
        at: new Date().toISOString(),
        platform: 'douyin',
        stage: 'response',
        result: parsed ? 'parsed' : body.result === 'json' ? 'list-contract' : body.result,
        rows: parsed?.size ?? 0,
        accepted: parsed ? [...parsed.values()].filter((value) => value.ok).length : 0,
        cached: works.size,
      }),
    );
  };
  const response = (value: Response) => {
    if (!current() || !requests.has(value.request()) || pending.size >= 4) return;
    const work = inspect(value)
      .catch(() => {})
      .finally(() => pending.delete(work));
    pending.add(work);
  };
  const observation = {
    read: async (item: string) => {
      await Promise.all(pending);
      if (!current()) return undefined;
      const detail = works.get(item);
      console.info(
        'PLATFORM_PROFILE_WORK_DIAGNOSTIC',
        JSON.stringify({
          at: new Date().toISOString(),
          platform: 'douyin',
          stage: 'selected',
          result: detail ? (detail.ok ? 'confirmed' : detail.reason) : 'not-observed',
        }),
      );
      return detail;
    },
  };
  observations.set(runtime.page, observation);
  runtime.page.on('request', request);
  runtime.page.on('response', response);
  const dispose = () => {
    active = false;
    works.clear();
    runtime.page.off('request', request);
    runtime.page.off('response', response);
    runtime.signal.removeEventListener('abort', dispose);
    if (observations.get(runtime.page) === observation) observations.delete(runtime.page);
  };
  runtime.signal.addEventListener('abort', dispose, { once: true });
  return { dispose };
}

export async function observedDouyinProfileWork(runtime: ChainRuntime, item: string) {
  return observations.get(runtime.page)?.read(item);
}
