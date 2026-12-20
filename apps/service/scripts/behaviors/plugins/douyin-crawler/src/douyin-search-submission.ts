import type { Locator, Request, Response } from 'playwright';
import {
  boundedOperation,
  pauseCollectionInteraction,
  readRecoveryBody,
} from 'playwright-tools/runtime';
import {
  douyinSearchQuery,
  douyinVideoSearchPath,
  successfulDouyinVideoSearch,
  comprehensiveDouyinSearch,
  recentComprehensiveDouyinSearch,
  douyinSearchFilterObservation,
  type DouyinSearchObservation,
} from './douyin-search-contract.js';
import { observeDouyinList } from './douyin-list-observation.js';
import type { ChainRuntime } from 'playwright-tools/runtime';

const unconfirmed = () => new Error('PLATFORM_SEARCH_RESPONSE_UNCONFIRMED');
type Route = DouyinSearchObservation['search_route'];
type Reason = DouyinSearchObservation['search_reason'];
const routeOf = (path: string): Route => {
  if (path === douyinVideoSearchPath) return 'item';
  if (path === '/aweme/v1/web/general/search/single/') return 'general-single';
  if (path === '/aweme/v1/web/general/search/stream/') return 'general-stream';
  if (path === '/aweme/v1/web/search/single/') return 'search-single';
  if (['/aweme/v1/web/search/sug/', '/aweme/v1/web/search/suggest/'].includes(path))
    return 'auxiliary';
  return 'unknown';
};
const searchPath = (path: string) => path.startsWith('/aweme/v1/web/') && path.includes('/search/');

/** The initial comprehensive search may show AI content; it never authorizes collection. */
export async function submitDouyinSearch(
  runtime: ChainRuntime,
  input: Locator,
  entry: string,
  activateResults?: () => void,
) {
  const { page, signal } = runtime;
  const timeoutFor = (active: ChainRuntime) => (maximum: number) => {
    active.signal.throwIfAborted();
    const ms = Math.min(maximum, active.remaining());
    if (ms <= 0) throw unconfirmed();
    return ms;
  };
  const timeout = timeoutFor(runtime);
  const verifyQuery = async (active = runtime) => {
    const { signal } = active;
    const timeout = timeoutFor(active);
    await boundedOperation(active.check(), timeout(8000), unconfirmed().message, signal);
    signal.throwIfAborted();
    if (new URL(page.url()).origin !== 'https://www.douyin.com')
      throw new Error('PLATFORM_SEARCH_CONTEXT_MISMATCH');
    const budget = timeout(3000);
    if (
      (await boundedOperation(input.count(), budget, unconfirmed().message, signal)) !== 1 ||
      (await boundedOperation(
        input.inputValue({ timeout: timeout(3000) }),
        budget,
        unconfirmed().message,
        signal,
      )) !== entry
    )
      throw new Error('PLATFORM_SEARCH_CONTEXT_MISMATCH');
  };
  signal.throwIfAborted();
  const pacing = runtime.keywordSearch;
  if (pacing) {
    await pacing.recheckOwner();
    await verifyQuery();
  } else if (runtime.remaining() >= 20000)
    await pauseCollectionInteraction(runtime, 2500, 3500, '切换视频前');
  activateResults?.();
  // Enter can already produce the video response when the tab is selected.
  // Listen before both actions so clicking that same tab need not issue a request.
  let current = await confirmDouyinVideoSearch(runtime, entry, async (active) => {
    const { signal } = active;
    const timeout = timeoutFor(active);
    const submitBudget = timeout(10000);
    await boundedOperation(
      input.press('Enter', { timeout: submitBudget }),
      submitBudget,
      'PLATFORM_OPERATION_TIMEOUT',
      signal,
    );
    const tab = page.locator('span[data-key="video"]:visible').filter({ hasText: /^\s*视频\s*$/ });
    const tabBudget = timeout(8000);
    try {
      await boundedOperation(
        tab.first().waitFor({ state: 'visible', timeout: tabBudget }),
        tabBudget,
        'PLATFORM_VIDEO_TAB_UNCONFIRMED',
        signal,
      );
    } catch (error) {
      await active.check();
      signal.throwIfAborted();
      if (error instanceof Error && error.name === 'TimeoutError')
        throw new Error('PLATFORM_VIDEO_TAB_UNCONFIRMED', { cause: error });
      throw error;
    }
    if (pacing) {
      pacing.report('等待切换到视频');
      await pauseCollectionInteraction(active, pacing.beforeVideoMs, pacing.beforeVideoMs, '切换视频前');
      await pacing.recheckOwner();
    }
    await verifyQuery(active);
    if (
      (await boundedOperation(
        tab.count(),
        timeout(3000),
        'PLATFORM_VIDEO_TAB_UNCONFIRMED',
        signal,
      )) !== 1
    )
      throw new Error('PLATFORM_VIDEO_TAB_UNCONFIRMED');
    pacing?.report('正在切换到视频');
    await tab.click({ timeout: timeout(3000) });
  });
  await verifyQuery();
  const toolbar = page.locator('#search-toolbar-container');
  const filters = toolbar.locator('span:visible').filter({ hasText: /^\s*筛选\s*$/ });
  const choose = async (label: RegExp, acceptRequest: (request: Request) => boolean) => {
    await boundedOperation(
      filters.hover({ timeout: timeout(3000) }),
      timeout(4000),
      unconfirmed().message,
      signal,
    );
    const option = toolbar.locator('span:visible').filter({ hasText: label });
    await option.first().waitFor({ state: 'visible', timeout: timeout(3000) });
    if ((await option.count()) !== 1) throw unconfirmed();
    activateResults?.();
    const accepted = await confirmDouyinVideoSearch(
      runtime,
      entry,
      (active) => option.click({ timeout: timeoutFor(active)(3000) }),
      acceptRequest,
    );
    await verifyQuery();
    return accepted;
  };
  if (!comprehensiveDouyinSearch(current))
    current = await choose(/^\s*综合(?:排序)?\s*$/, comprehensiveDouyinSearch);
  if (!recentComprehensiveDouyinSearch(current))
    await choose(/^\s*半年内\s*$/, recentComprehensiveDouyinSearch);
}

/** Attach before submission; only a fresh, matching video result may authorize collection. */
export async function confirmDouyinVideoSearch(
  runtime: ChainRuntime,
  entry: string,
  activate: (active: ChainRuntime) => Promise<void>,
  acceptRequest?: (request: Request) => boolean,
) {
  const { page } = runtime;
  runtime.signal.throwIfAborted();
  const started = performance.now();
  const initialBudget = Math.min(17000, runtime.remaining());
  if (initialBudget <= 0) throw unconfirmed();
  const deadline = started + initialBudget;
  const controller = new AbortController();
  const abort = () => controller.abort(runtime.signal.reason);
  runtime.signal.addEventListener('abort', abort, { once: true });
  if (runtime.signal.aborted) abort();
  const overallTimer = setTimeout(
    () => controller.abort(unconfirmed()),
    Math.max(1, deadline - performance.now()),
  );
  const remaining = () => Math.max(1, Math.min(deadline - performance.now(), runtime.remaining()));
  let active = true;
  let accepting = true;
  let accepted = false;
  let acceptedRequest: Request | undefined;
  let stage: DouyinSearchObservation['search_stage'] = 'submit';
  const observed = new WeakSet<Request>();
  const counts = new Map<string, { route: Route; reason: Reason; count: number }>();
  let requestCount = 0;
  const count = (route: Route, reason: Reason) => {
    if (!active) return;
    const key = `${route}:${reason}`;
    const previous = counts.get(key);
    if (previous) previous.count = Math.min(10000, previous.count + 1);
    else counts.set(key, { route, reason, count: 1 });
  };
  const emit = (value: Omit<DouyinSearchObservation, 'elapsed_ms'>) => {
    try {
      runtime.observeSearch?.({
        ...value,
        elapsed_ms: Math.max(0, Math.round(performance.now() - started)),
      });
    } catch {
      // Diagnostic observers cannot authorize or interrupt collection.
    }
  };
  let resolveResponse!: () => void;
  let rejectResponse!: (error: unknown) => void;
  const confirmed = new Promise<void>((resolve, reject) => {
    resolveResponse = resolve;
    rejectResponse = reject;
  });
  void confirmed.catch(() => {});
  const request = (value: Request) => {
    if (!active) return;
    observed.add(value);
    const url = new URL(value.url());
    if (searchPath(url.pathname)) {
      requestCount++;
      count(routeOf(url.pathname), 'request-observed');
    }
  };
  const inspect = async (response: Response) => {
    if (
      !active ||
      !accepting ||
      accepted ||
      controller.signal.aborted ||
      performance.now() >= deadline ||
      runtime.remaining() <= 0
    )
      return;
    const url = new URL(response.url());
    if (!searchPath(url.pathname)) return;
    const route = routeOf(url.pathname);
    const reject = (reason: Reason) => count(route, reason);
    if (url.pathname !== douyinVideoSearchPath) return reject('route-rejected');
    if (url.origin !== 'https://www.douyin.com') return reject('origin-rejected');
    if (response.status() !== 200) return reject('http-rejected');
    const value = response.request();
    if (!observed.has(value)) return reject('request-unobserved');
    if (value.redirectedFrom()) return reject('redirect-rejected');
    if (response.fromServiceWorker()) return reject('service-worker-rejected');
    if (!['fetch', 'xhr'].includes(value.resourceType())) return reject('resource-rejected');
    try {
      if (value.frame() !== page.mainFrame()) return reject('frame-rejected');
    } catch {
      return reject('frame-rejected');
    }
    const query = douyinSearchQuery(value);
    if (query === null) return reject('query-invalid');
    if (query !== entry) return reject('query-mismatch');
    emit({
      search_stage: stage,
      search_route: route,
      search_reason: 'filter-observation',
      count: 1,
      ...douyinSearchFilterObservation(value),
    });
    if (acceptRequest && !acceptRequest(value)) return reject('filter-mismatch');
    const body = await readRecoveryBody(response, 2_000_000, Math.min(2000, remaining()));
    if (
      !active ||
      !accepting ||
      accepted ||
      controller.signal.aborted ||
      performance.now() >= deadline ||
      runtime.remaining() <= 0
    )
      return;
    if (body.result !== 'json') {
      const reasons: Record<Exclude<typeof body.result, 'json'>, Reason> = {
        timeout: 'body-timeout',
        'too-large': 'body-too-large',
        empty: 'body-empty',
        'read-failed': 'body-read-failed',
        'non-json': 'body-non-json',
      };
      return reject(reasons[body.result]);
    }
    if (!successfulDouyinVideoSearch(body.value)) return reject('body-contract-rejected');
    accepted = true;
    acceptedRequest = value;
    count(route, 'accepted');
    resolveResponse();
  };
  const response = (value: Response) => {
    void inspect(value).catch((error: unknown) => {
      if (active && accepting && !controller.signal.aborted) rejectResponse(error);
    });
  };
  page.on('request', request);
  page.on('response', response);
  try {
    controller.signal.throwIfAborted();
    if (performance.now() >= deadline || runtime.remaining() <= 0) throw unconfirmed();
    // Retain early evidence even if Playwright is still completing the click.
    await boundedOperation(
      activate({
        ...runtime,
        signal: controller.signal,
        remaining: () => Math.max(0, Math.min(deadline - performance.now(), runtime.remaining())),
      }),
      remaining(),
      'PLATFORM_OPERATION_TIMEOUT',
      controller.signal,
    );
    controller.signal.throwIfAborted();
    if (performance.now() >= deadline || runtime.remaining() <= 0) throw unconfirmed();
    stage = 'response';
    // Bound response arrival and body validation by the original task deadline.
    await boundedOperation(
      confirmed,
      Math.min(10000, remaining()),
      'PLATFORM_SEARCH_RESPONSE_UNCONFIRMED',
      controller.signal,
    );
    controller.signal.throwIfAborted();
    if (!acceptedRequest) throw unconfirmed();
    return acceptedRequest;
  } catch (error) {
    accepting = false;
    if (runtime.signal.aborted) count('none', 'aborted');
    else if (
      controller.signal.aborted ||
      (error instanceof Error &&
        ['PLATFORM_OPERATION_TIMEOUT', 'PLATFORM_SEARCH_RESPONSE_UNCONFIRMED'].includes(
          error.message,
        )) ||
      (error instanceof Error && error.name === 'TimeoutError')
    ) {
      if (controller.signal.aborted) stage = 'overall';
      count('none', 'timeout');
      if (requestCount === 0) count('none', 'no-request');
      // Structural counts are diagnostic only. Spend only unused overall budget;
      // an expired deadline never starts another page operation.
      const budget = Math.min(250, deadline - performance.now());
      let observation: Awaited<ReturnType<typeof observeDouyinList>> = { status: 'skipped_budget' };
      if (budget > 0 && !controller.signal.aborted) {
        try {
          observation = await boundedOperation(
            observeDouyinList(page, controller.signal, runtime.remaining()),
            budget,
            'LIST_OBSERVATION_UNAVAILABLE',
            controller.signal,
          );
        } catch {
          observation = { status: 'unavailable' };
        }
      }
      emit({
        search_stage: stage,
        search_route: 'none',
        search_reason: 'dom-observation',
        count: 1,
        observation_status: observation.status,
        ...(observation.status === 'observed'
          ? {
              result_roots: observation.result_roots,
              layout_result_roots: observation.layout_result_roots,
              result_work_links: observation.result_work_links,
              waterfall_cards: observation.waterfall_cards,
              search_page: observation.search_page,
              document_complete: observation.document_complete,
            }
          : {}),
      });
    } else count('none', 'failed');
    runtime.signal.throwIfAborted();
    throw error;
  } finally {
    active = false;
    clearTimeout(overallTimer);
    runtime.signal.removeEventListener('abort', abort);
    page.off('request', request);
    page.off('response', response);
    controller.abort();
    for (const value of counts.values())
      emit({
        search_stage: stage,
        search_route: value.route,
        search_reason: value.reason,
        count: value.count,
      });
  }
}
