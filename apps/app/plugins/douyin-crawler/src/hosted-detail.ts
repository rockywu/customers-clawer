import {
  recentPublication,
  recordDetailSourceFailure,
  type ChainRuntime,
  type SearchWork,
} from 'playwright-tools/runtime';
import {
  douyinWorkDetailEndpoint,
  parseDouyinWorkDetail,
  retainDouyinWorkDetail,
} from './work-detail-contract.js';
import { observedDouyinWorkDetail } from './work-detail-observation.js';
import { setTimeout as delay } from 'node:timers/promises';

type PageMetadata = { searchWork?: SearchWork; description: string; topics: string[] };
type Detail = Extract<ReturnType<typeof parseDouyinWorkDetail>, { ok: true }>;

/** A page caption can fill in text, but cannot establish the original publication time. */
function combine(item: string, local?: PageMetadata, detail?: Detail) {
  const search = local?.searchWork;
  if (search && search.id !== item)
    throw recordDetailSourceFailure(new Error('PLATFORM_SOURCE_INVALID'), 'work');
  if (
    search &&
    (!recentPublication(search.publishedAt) ||
      (detail?.publishedAt && search.publishedAt !== detail.publishedAt))
  )
    throw recordDetailSourceFailure(new Error('CONTENT_TIME_INELIGIBLE'), 'publication');
  if (!detail && !search) return undefined;
  return {
    ok: true as const,
    title: detail?.title || search?.title || '',
    description: detail?.description || search?.description || local?.description || '',
    topics: detail?.topics.length ? detail.topics : (local?.topics ?? []),
    publishedAt: detail?.publishedAt ?? search?.publishedAt ?? null,
  };
}

/** Prefer already verified sources; only request details when required information is missing. */
export async function readDouyinHostedDetail(
  runtime: ChainRuntime,
  href: string,
  item: string,
  local?: PageMetadata,
) {
  const deadline = performance.now() + Math.min(8000, runtime.remaining() - 1000);
  const first = await readOnce(runtime, href, item, deadline, local);
  if (first !== null) return first;
  // One opportunity for a late native observation or a fresh, nonempty response.
  await delay(250, undefined, { signal: runtime.signal });
  await runtime.check();
  return readOnce(runtime, href, item, deadline, local);
}

async function readOnce(
  runtime: ChainRuntime,
  href: string,
  item: string,
  deadline: number,
  local?: PageMetadata,
) {
  runtime.signal.throwIfAborted();
  const observed = await observedDouyinWorkDetail(runtime, item);
  runtime.signal.throwIfAborted();
  if (runtime.page.url() !== href)
    throw recordDetailSourceFailure(new Error('PLATFORM_SOURCE_INVALID'), 'page');
  const available = combine(item, local, observed);
  if (available && (available.title || available.description || available.topics.length))
    return { ...available, source: local?.searchWork ? 'search-result' : 'observed-work' };
  const timeout = Math.floor(
    Math.min(4500, deadline - performance.now(), runtime.remaining() - 1000),
  );
  if (timeout < 1) throw new Error('PLATFORM_RESPONSE_TIMEOUT');
  runtime.signal.throwIfAborted();
  const request = await runtime.page.evaluateHandle(
    ({ href, item, timeout, detailEndpoint }) => {
      const controller = new AbortController();
      const result = (async () => {
        const fail = (code: string, reason: string, status = 0, responseOrigin?: string) => ({
          ok: false as const,
          code,
          reason,
          status,
          responseOrigin,
        });
        if (location.href !== href || location.origin !== 'https://www.douyin.com')
          return fail('PLATFORM_SOURCE_INVALID', 'page');
        const endpoint = new URL(detailEndpoint.path, location.origin);
        endpoint.searchParams.set('aweme_id', item);
        const timer = setTimeout(() => controller.abort(), timeout);
        let status = 0;
        try {
          const response = await fetch(endpoint.href, {
            credentials: 'same-origin',
            redirect: 'error',
            cache: 'no-store',
            signal: controller.signal,
          });
          status = response.status;
          if (response.redirected)
            return fail('PLATFORM_SOURCE_INVALID', 'response-redirect', status);
          let responseUrl: URL;
          try {
            responseUrl = new URL(response.url);
          } catch {
            return fail('PLATFORM_SOURCE_INVALID', 'response-url', status);
          }
          // The site's existing request handling may append opaque query values.
          // Bind the response to the origin, endpoint and exact selected work instead.
          if (!detailEndpoint.origins.includes(responseUrl.origin))
            return fail('PLATFORM_SOURCE_INVALID', 'response-origin', status, responseUrl.origin);
          if (responseUrl.username || responseUrl.password)
            return fail('PLATFORM_SOURCE_INVALID', 'response-userinfo', status);
          if (responseUrl.hash) return fail('PLATFORM_SOURCE_INVALID', 'response-fragment', status);
          if (responseUrl.pathname !== endpoint.pathname)
            return fail(
              'PLATFORM_SOURCE_INVALID',
              responseUrl.pathname + '/' === endpoint.pathname
                ? 'response-path-trailing-slash'
                : 'response-path',
              status,
            );
          const responseItems = responseUrl.searchParams.getAll('aweme_id');
          if (responseItems.length !== 1 || responseItems[0] !== item)
            return fail('PLATFORM_SOURCE_INVALID', 'response-work', status);
          if (status !== 200) return fail('PLATFORM_RESPONSE_READ_FAILED', 'http', status);
          const maximum = 1024 * 1024;
          const declared = Number(response.headers.get('content-length'));
          if (declared > maximum)
            return fail('PLATFORM_RESPONSE_TOO_LARGE', 'body-capacity', status);
          const empty = () =>
            fail(
              'PLATFORM_RESPONSE_READ_FAILED',
              declared > 0 ? 'read' : 'empty-body',
              status,
              responseUrl.origin,
            );
          if (!response.body) return empty();
          const reader = response.body.getReader();
          const chunks: Uint8Array[] = [];
          let size = 0;
          try {
            while (true) {
              const chunk = await reader.read();
              if (chunk.done) break;
              size += chunk.value.byteLength;
              if (size > maximum)
                return fail('PLATFORM_RESPONSE_TOO_LARGE', 'body-capacity', status);
              chunks.push(chunk.value);
            }
          } finally {
            await reader.cancel().catch(() => {});
            reader.releaseLock();
          }
          if (size === 0) return empty();
          const bytes = new Uint8Array(size);
          let offset = 0;
          for (const chunk of chunks) {
            bytes.set(chunk, offset);
            offset += chunk.byteLength;
          }
          const body: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
          if (location.href !== href) return fail('PLATFORM_SOURCE_INVALID', 'page', status);
          return { ok: true as const, body, status, responseOrigin: responseUrl.origin };
        } catch {
          return fail(
            controller.signal.aborted
              ? 'PLATFORM_RESPONSE_TIMEOUT'
              : 'PLATFORM_RESPONSE_READ_FAILED',
            controller.signal.aborted ? 'timeout' : 'read',
            status,
          );
        } finally {
          clearTimeout(timer);
          controller.abort();
        }
      })();
      return { controller, result };
    },
    { href, item, timeout, detailEndpoint: douyinWorkDetailEndpoint },
  );
  const abort = () => {
    void request.evaluate((value) => value.controller.abort()).catch(() => {});
  };
  runtime.signal.addEventListener('abort', abort, { once: true });
  try {
    runtime.signal.throwIfAborted();
    const result = await request.evaluate((value) => value.result);
    runtime.signal.throwIfAborted();
    if (runtime.page.url() !== href)
      throw recordDetailSourceFailure(new Error('PLATFORM_SOURCE_INVALID'), 'page', result.status);
    const parsed = result.ok ? parseDouyinWorkDetail(result.body, item) : result;
    const latest = await observedDouyinWorkDetail(runtime, item);
    runtime.signal.throwIfAborted();
    if (runtime.page.url() !== href)
      throw recordDetailSourceFailure(new Error('PLATFORM_SOURCE_INVALID'), 'page', result.status);
    // A late profile response may supply missing metadata, but must never hide
    // conflicting time or identity evidence already read by the fallback.
    const retained = retainDouyinWorkDetail(latest, parsed);
    console.info(
      'PLATFORM_AI_DETAIL_DIAGNOSTIC',
      JSON.stringify({
        at: new Date().toISOString(),
        platform: 'douyin',
        source: 'fallback',
        status: result.status,
        ...(result.responseOrigin &&
        douyinWorkDetailEndpoint.origins.includes(result.responseOrigin)
          ? { detail_response_origin: result.responseOrigin }
          : {}),
        result: parsed.ok ? 'confirmed' : parsed.reason,
        ...(parsed.ok
          ? {
              title_length: parsed.title.length,
              description_length: parsed.description.length,
              topics_count: parsed.topics.length,
            }
          : { code: parsed.code }),
      }),
    );
    if (retained && !retained.ok)
      throw recordDetailSourceFailure(
        new Error(retained.code),
        retained.reason,
        result.status,
        !result.ok ? result.responseOrigin : undefined,
      );
    if (retained) return { ...combine(item, local, retained)!, source: 'work-detail' };
    if (!result.ok && result.reason === 'empty-body') return null;
    throw new Error(parsed.ok ? 'PLATFORM_RESPONSE_READ_FAILED' : parsed.code);
  } finally {
    runtime.signal.removeEventListener('abort', abort);
    await request.evaluate((value) => value.controller.abort()).catch(() => {});
    await request.dispose().catch(() => {});
  }
}
