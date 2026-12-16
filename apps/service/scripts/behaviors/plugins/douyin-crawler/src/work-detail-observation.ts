import type { Page, Request, Response } from 'playwright';
import {
  readRecoveryBody,
  recordDetailSourceFailure,
  type ChainRuntime,
} from 'playwright-tools/runtime';
import {
  isDouyinWorkDetailUrl,
  parseDouyinWorkDetail,
  retainDouyinWorkDetail,
} from './work-detail-contract.js';
import { observedDouyinProfileWork } from './profile-work-observation.js';

type Detail = Extract<ReturnType<typeof parseDouyinWorkDetail>, { ok: true }>;
const observations = new WeakMap<Page, { item: string; read(): Promise<Detail | undefined> }>();

/** Observe exact-work responses, including any same-page fallback request. */
export function observeDouyinWorkDetail(runtime: ChainRuntime, item: string) {
  runtime.signal.throwIfAborted();
  let active = true;
  let evidence: ReturnType<typeof retainDouyinWorkDetail>;
  const requests = new WeakSet<Request>();
  const pending = new Set<Promise<void>>();
  const current = () =>
    active &&
    !runtime.signal.aborted &&
    !runtime.page.isClosed() &&
    observations.get(runtime.page) === observation;
  const request = (value: Request) => {
    try {
      if (
        current() &&
        isDouyinWorkDetailUrl(value.url(), item) &&
        ['xhr', 'fetch'].includes(value.resourceType()) &&
        !value.redirectedFrom() &&
        value.frame() === runtime.page.mainFrame()
      )
        requests.add(value);
    } catch {
      /* A worker request has no owned main frame. */
    }
  };
  const inspect = async (response: Response) => {
    const value = response.request();
    if (
      !current() ||
      !requests.has(value) ||
      response.fromServiceWorker() ||
      response.status() !== 200 ||
      !isDouyinWorkDetailUrl(response.url(), item)
    )
      return;
    const body = await readRecoveryBody(response, 1024 * 1024, Math.min(2000, runtime.remaining()));
    if (!current()) return;
    const parsed = body.result === 'json' ? parseDouyinWorkDetail(body.value, item) : null;
    if (parsed) evidence = retainDouyinWorkDetail(evidence, parsed);
    console.info(
      'PLATFORM_AI_DETAIL_DIAGNOSTIC',
      JSON.stringify({
        at: new Date().toISOString(),
        platform: 'douyin',
        source: 'observed-detail-response',
        detail_response_origin: new URL(response.url()).origin,
        status: 200,
        result:
          evidence && !evidence.ok
            ? evidence.reason
            : parsed
              ? parsed.ok
                ? 'confirmed'
                : parsed.reason
              : body.result,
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
    item,
    read: async () => {
      await Promise.all(pending);
      const profile = await observedDouyinProfileWork(runtime, item);
      if (!current()) return undefined;
      if (profile) evidence = retainDouyinWorkDetail(evidence, profile);
      if (evidence && !evidence.ok)
        throw recordDetailSourceFailure(new Error(evidence.code), evidence.reason);
      return evidence;
    },
  };
  observations.set(runtime.page, observation);
  runtime.page.on('request', request);
  runtime.page.on('response', response);
  const dispose = () => {
    active = false;
    evidence = undefined;
    runtime.page.off('request', request);
    runtime.page.off('response', response);
    runtime.signal.removeEventListener('abort', dispose);
    if (observations.get(runtime.page) === observation) observations.delete(runtime.page);
  };
  runtime.signal.addEventListener('abort', dispose, { once: true });
  return { dispose };
}

export async function observedDouyinWorkDetail(runtime: ChainRuntime, item: string) {
  const observation = observations.get(runtime.page);
  return observation?.item === item ? observation.read() : undefined;
}
