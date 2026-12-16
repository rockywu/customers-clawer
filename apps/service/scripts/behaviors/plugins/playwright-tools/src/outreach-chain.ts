import type { Locator, Page, Request, Response, Route } from 'playwright';
import { permittedPlatformUrl } from './platform-url.js';
import { object, string, type ChainDefinition, type ChainRuntime } from './types.js';
import { validateSource } from './source.js';
import type { Effect, SourceOccurrence } from './outreach-types.js';
import { pauseCollectionInteraction, pauseInteraction } from './interaction.js';
import { CommentLookupPages } from './comment-pagination.js';
import { commentRows, originalCommentIndex, commentTargetCounts } from './comment-target.js';
import { replyInput } from './reply-input.js';
import { matchesSendEndpoint } from './send-endpoint.js';
import { boundedOperation } from './bounded-operation.js';
import { requireRecentPublication } from './content-freshness.js';
import { responseLength, networkFailure } from './send-diagnostics.js';
import { commentVerificationContinuation } from './comment-verification-continuation.js';
import { SendIntentGate } from './send-intent-gate.js';
import { setTimeout as delay } from 'node:timers/promises';
import {
  CommentUnavailable,
  SourceUnavailable,
  permitsCommentFallback,
  missingCommentError,
  commentFallbackWork,
  settledCommentError,
} from './comment-fallback.js';

export { SourceUnavailable } from './comment-fallback.js';

/** A video target never fabricates a lead or a reply target. */
export async function videoCommentChain(
  chain: ChainDefinition,
  runtime: ChainRuntime,
  video: { id: string; url: string },
  text: string,
  effect: Effect,
): Promise<{ id: string; path: 'video_comment' }> {
  if (
    chain.mode === 'live' ||
    !video.id ||
    !permittedPlatformUrl(chain.platform, video.url) ||
    chain.item(video.url) !== video.id
  )
    throw new Error('PLATFORM_SOURCE_IDENTITY_MISMATCH');
  await runtime.check();
  await runtime.page.goto(video.url, {
    waitUntil: 'domcontentloaded',
    timeout: Math.min(10000, runtime.remaining()),
  });
  await runtime.check();
  if (chain.item(runtime.page.url()) !== video.id || (await deleted(runtime)))
    throw new Error('PLATFORM_SOURCE_IDENTITY_MISMATCH');
  if (chain.openComments) {
    // The result counts clicks, not readiness; the panel may already be open.
    await chain.openComments(runtime, video.id);
  } else if (chain.commentButton) {
    await (
      await unique(runtime.page.locator(chain.commentButton).filter({ visible: true }))
    ).click({ timeout: 3000 });
  }
  const list = chain.replyList
    ? await unique(runtime.page.locator(chain.replyList).filter({ visible: true }))
    : undefined;
  const input = await replyInput(runtime, chain, list);
  const send = chain.replySend
    ? runtime.page.locator(chain.replySend).filter({ visible: true })
    : null;
  return {
    id: await post(chain, runtime, input, send, text, [], null, video.id, effect, 'video_comment'),
    path: 'video_comment',
  };
}
async function unique(locator: Locator): Promise<Locator> {
  if ((await locator.count()) !== 1) throw new Error('PLATFORM_SELECTOR_AMBIGUOUS');
  await locator.waitFor({ state: 'visible', timeout: 3000 });
  return locator;
}
function values(value: unknown, keys: RegExp, depth = 0): string[] {
  if (depth > 6) return [];
  const out: string[] = [];
  for (const [key, item] of Object.entries(object(value))) {
    if (
      keys.test(key) &&
      (typeof item === 'string' || (typeof item === 'number' && Number.isSafeInteger(item)))
    )
      out.push(String(item));
    if (item && typeof item === 'object') out.push(...values(item, keys, depth + 1));
  }
  return out;
}
function requestBody(req: Request): unknown {
  if (Buffer.byteLength(req.postData() ?? '') > 131072) return null;
  try {
    return req.postDataJSON();
  } catch {
    return Object.fromEntries(new URLSearchParams(req.postData() ?? ''));
  }
}
// One fail-closed route per page/endpoint survives sequential sends. Retired
// payloads stay blocked so a delayed request cannot become the next intent.
type SendGate = {
  installed: Promise<void>;
  current?: (route: Route) => Promise<void>;
  intents: SendIntentGate<Request>;
};
const sendGates = new WeakMap<Page, Map<string, SendGate>>();

async function post(
  chain: ChainDefinition,
  runtime: ChainRuntime,
  input: Locator,
  send: Locator | null,
  text: string,
  target: string[],
  comment: string | null,
  item: string | null,
  effect: Effect,
  path: 'original_comment' | 'profile_private_message' | 'video_comment',
  reacquireReply?: () => Promise<{ input: Locator; send: Locator | null }>,
): Promise<string> {
  if (!text.trim() || text.length > 2000) throw new Error('PLATFORM_MESSAGE_INVALID');
  await runtime.check();
  if (runtime.remaining() <= 0) throw new Error('SEND_EXPIRED');
  const isComment = path !== 'profile_private_message';
  await pauseCollectionInteraction(runtime, 1000, 2000, isComment ? '填写回复前' : '填写私信前');
  await (await unique(input)).fill(text, { timeout: 3000 });
  if (send) await unique(send);
  await pauseCollectionInteraction(runtime, 2000, 6000, '发送前');
  const endpoint = isComment ? chain.publishEndpoint : chain.dmEndpoint;
  const matchesRequest = (request: Request) => {
    if (request.method() !== 'POST') return false;
    const body = requestBody(request);
    const texts = values(body, /^(text|content|message|msg)$/i);
    const ids = values(
      body,
      isComment
        ? /^(replyId|reply_id|commentId|comment_id|reply_to_comment_id|reply_to_reply_id|root_comment_id|target_comment_id)$/
        : /^(to_user_id|receiver_id|receiverId|targetId|target_id|toUserId)$/,
    );
    const items = values(body, /^(aweme_id|awemeId|note_id|noteId|photo_id|photoId)$/);
    return (
      texts.includes(text) &&
      (!isComment || (item != null && items.length > 0 && items.every((id) => id === item))) &&
      (isComment
        ? comment
          ? ids.length > 0 && ids.every((id) => id === comment)
          : ids.every((id) => !id || id === '0')
        : ids.some((id) => target.includes(id)))
    );
  };
  const routeMatches = (url: URL) => matchesSendEndpoint(chain.platform, url, endpoint);
  let attempted = false;
  let forwarded = false;
  let everForwarded = false;
  let emptyResponseRequest: Request | undefined;
  let abortConfirmed = false;
  let aborting: Promise<void> | undefined;
  let armed = false;
  let submittedRequest: Request | undefined;
  let receiptDeadline = 0;
  const receiptBudget = () =>
    Math.max(1, Math.min(receiptDeadline - Date.now(), runtime.remaining()));
  const observeSend = (value: Parameters<NonNullable<ChainRuntime['observeSend']>>[0]) => {
    try {
      runtime.observeSend?.(value);
    } catch {
      // Diagnostics cannot authorize sending or alter the result.
    }
  };
  let rejectBlocked!: (error: Error) => void;
  let blocked!: Promise<never>;
  const resetBlocked = () => {
    blocked = new Promise<never>((_resolve, reject) => {
      rejectBlocked = reject;
    });
    void blocked.catch(() => {});
  };
  resetBlocked();
  const guard = async (route: Route) => {
    if (!armed) {
      await route.abort('blockedbyclient').catch(() => {});
      return;
    }
    armed = false;
    try {
      if (!receiptDeadline || attempted || !matchesRequest(route.request()))
        throw new Error('PLATFORM_SEND_REQUEST_MISMATCH');
      attempted = true;
      if (runtime.verificationPending?.()) throw new Error('PLATFORM_VERIFICATION_REQUIRED');
      await (runtime.checkNow ?? runtime.check)();
      runtime.signal.throwIfAborted();
      if (runtime.remaining() <= 0 || Date.now() >= receiptDeadline)
        throw new Error('SEND_EXPIRED');
      if (gate?.current !== guard) throw new Error('PLATFORM_SEND_RESULT_UNKNOWN');
      submittedRequest = route.request();
      await runtime.onSendSubmitted?.();
      await (runtime.checkNow ?? runtime.check)();
      if (runtime.verificationPending?.()) throw new Error('PLATFORM_VERIFICATION_REQUIRED');
      runtime.signal.throwIfAborted();
      if (runtime.remaining() <= 0 || Date.now() >= receiptDeadline)
        throw new Error('SEND_EXPIRED');
      if (gate?.current !== guard) throw new Error('PLATFORM_SEND_RESULT_UNKNOWN');
      forwarded = true;
      everForwarded = true;
      await route.fallback();
    } catch {
      attempted = true;
      aborting = (async () => {
        await route.abort('blockedbyclient');
        if (!forwarded) {
          // A later locally aborted request cannot erase an earlier forwarded fact.
          if (!everForwarded) await runtime.onSendNotSubmitted?.();
          abortConfirmed = true;
        }
      })();
      try {
        await aborting;
      } catch {
        /* Unconfirmed abort preserves the conservative send fact. */
      }
      rejectBlocked(new Error('PLATFORM_SEND_RESULT_UNKNOWN'));
    }
  };
  let gates = sendGates.get(runtime.page);
  if (!gates) sendGates.set(runtime.page, (gates = new Map()));
  const gateKey = `${chain.platform}:${endpoint}`;
  let gate = gates.get(gateKey);
  if (!gate) {
    gate = { installed: Promise.resolve(), intents: new SendIntentGate<Request>() };
    const registered = gate;
    gates.set(gateKey, registered);
    registered.installed = runtime.page
      .route(routeMatches, async (route) => {
        if (!registered.intents.accepts(route.request()) || !registered.current) {
          await route.abort('blockedbyclient').catch(() => {});
          return;
        }
        await registered.current(route);
      })
      .then(() => {});
  }
  await gate.installed;
  if (!gate.intents.begin(matchesRequest)) throw new Error('PLATFORM_SEND_IN_PROGRESS');
  gate.current = guard;
  let requestState: 'pending' | 'finished' | 'failed' = 'pending';
  const emptyResponseComplete = () =>
    !!submittedRequest && emptyResponseRequest === submittedRequest && requestState === 'finished';
  let failure: ReturnType<typeof networkFailure> | undefined;
  let receiptObserved = false;
  const requestFinished = (request: Request) => {
    if (request !== submittedRequest) return;
    requestState = 'finished';
    observeSend({
      send_response_stage: 'request',
      send_response_result: 'observed',
      send_request_state: requestState,
    });
  };
  const requestFailed = (request: Request) => {
    if (request !== submittedRequest) return;
    requestState = 'failed';
    failure = networkFailure(request.failure()?.errorText);
    observeSend({
      send_response_stage: 'request',
      send_response_result: 'observed',
      send_request_state: requestState,
      send_network_failure: failure,
    });
  };
  runtime.page.on('requestfinished', requestFinished);
  runtime.page.on('requestfailed', requestFailed);
  let prepared = false;
  let recovering = false;
  try {
    for (;;) {
      try {
        if (recovering) {
          try {
            await aborting;
          } catch (error) {
            await runtime.waitForVerification!();
            throw new Error('PLATFORM_SEND_RESULT_UNKNOWN', { cause: error });
          }
          if (
            (everForwarded && !emptyResponseComplete()) ||
            (attempted && !abortConfirmed && !emptyResponseComplete())
          ) {
            await runtime.waitForVerification!();
            throw new Error('PLATFORM_SEND_RESULT_UNKNOWN');
          }
          // Keep recovery inside this same catch boundary: a second challenge
          // during target validation or filling must pause this continuation too.
          let restored = false;
          await runtime.waitForVerification!(async () => {
            const fresh = await reacquireReply!();
            await (await unique(fresh.input)).fill(text, { timeout: 3000 });
            if (fresh.send) await unique(fresh.send);
            await (runtime.checkNow ?? runtime.check)();
            input = fresh.input;
            send = fresh.send;
            restored = true;
          });
          runtime.signal.throwIfAborted();
          if (!restored) throw new Error('PLATFORM_SEND_RESULT_UNKNOWN');
          submittedRequest = undefined;
          emptyResponseRequest = undefined;
          requestState = 'pending';
          failure = undefined;
          receiptDeadline = 0;
          resetBlocked();
          attempted = false;
          forwarded = false;
          abortConfirmed = false;
          aborting = undefined;
          recovering = false;
        }
        await (runtime.checkNow ?? runtime.check)();
        if (!prepared) {
          await effect.prepare();
          prepared = true;
        }
        await (runtime.checkNow ?? runtime.check)();
        runtime.signal.throwIfAborted();
        if (runtime.remaining() <= 0) throw new Error('RUNTIME_LIMIT_REACHED');
        if (attempted) throw new Error('PLATFORM_SEND_RESULT_UNKNOWN');
        receiptDeadline = Date.now() + Math.min(10000, runtime.remaining());
        const pending = runtime.page.waitForResponse(
          (response) => {
            if (!routeMatches(new URL(response.url()))) return false;
            return response.request() === submittedRequest && matchesRequest(response.request());
          },
          { timeout: receiptBudget() },
        );
        // Install the receipt listener before triggering the prepared action.
        void pending.catch(() => {});
        runtime.signal.throwIfAborted();
        if (runtime.remaining() <= 0 || Date.now() >= receiptDeadline)
          throw new Error('PLATFORM_SEND_RESULT_UNKNOWN');
        armed = true;
        if (send) await send.click({ timeout: Math.min(3000, receiptBudget()) });
        else await input.press('Enter', { timeout: Math.min(3000, receiptBudget()) });
        const response = await boundedOperation(
          Promise.race([pending, blocked!]),
          receiptBudget(),
          'PLATFORM_SEND_RESULT_UNKNOWN',
          runtime.signal,
        );
        const mime = (response.headers()['content-type'] ?? '').split(';')[0]!.trim().toLowerCase();
        const responseContentType = !mime
          ? 'missing'
          : mime === 'application/json' || mime.endsWith('+json')
            ? 'json'
            : mime === 'text/html'
              ? 'html'
              : mime.startsWith('text/')
                ? 'text'
                : mime === 'application/octet-stream'
                  ? 'binary'
                  : 'other';
        observeSend({
          send_response_stage: 'headers',
          send_response_result: 'observed',
          http_status: response.status(),
          response_content_type: responseContentType,
          response_length: responseLength(response.headers()['content-length']),
          response_from_service_worker: response.fromServiceWorker(),
          request_redirected: response.request().redirectedFrom() !== null,
          send_request_state: requestState,
        });
        if (response.status() !== 200 || Number(response.headers()['content-length'] ?? 0) > 131072)
          throw new Error('PLATFORM_SEND_RESULT_UNKNOWN');
        let bytes: Buffer;
        try {
          bytes = await boundedOperation(
            response.body(),
            receiptBudget(),
            'PLATFORM_SEND_RESULT_UNKNOWN',
            runtime.signal,
          );
        } catch {
          observeSend({
            send_response_stage: 'body',
            send_response_result: 'read-failed',
            send_request_state: requestState,
            send_network_failure: failure,
          });
          throw new Error('PLATFORM_SEND_RESULT_UNKNOWN');
        }
        observeSend({
          send_response_stage: 'body',
          send_response_result: bytes.length ? 'observed' : 'empty',
          response_bytes: bytes.length,
          send_request_state: requestState,
          send_network_failure: failure,
        });
        if (bytes.length > 131072) throw new Error('PLATFORM_SEND_RESULT_UNKNOWN');
        // Reuse the previously verified manual challenge continuation, scoped
        // to this request. Empty responses alone never authorize another send.
        if (
          bytes.length === 0 &&
          responseContentType === 'json' &&
          !response.fromServiceWorker() &&
          response.request().redirectedFrom() === null
        )
          emptyResponseRequest = response.request();
        let body: unknown;
        try {
          body = JSON.parse(bytes.toString('utf8'));
        } catch {
          // Never log SyntaxError: its message can include private response contents.
          observeSend({ send_response_stage: 'parse', send_response_result: 'invalid-json' });
          throw new Error('PLATFORM_SEND_RESULT_UNKNOWN');
        }
        const receipt = chain.accepted(body, isComment ? 'comment' : 'private');
        observeSend({
          send_response_stage: 'accept',
          send_response_result: receipt ? 'observed' : 'no-receipt',
          receipt_present: !!receipt,
        });
        if (!receipt) throw new Error('PLATFORM_SEND_RESULT_UNKNOWN');
        receiptObserved = true;
        // A positive receipt observed by this bounded flow remains a fact after cancel/expiry.
        await effect.verify(receipt, path);
        observeSend({
          send_response_stage: 'verify',
          send_response_result: 'verified',
          receipt_present: true,
        });
        return receipt;
      } catch (error) {
        armed = false;
        // waitForVerification keeps recoverable page errors behind its gate.
        // An error escaping that wait is terminal; do not hide it in a new wait.
        if (recovering) throw error;
        // Verification blocks an incomplete comment; preserve other unknown facts.
        // A positive receipt must never be overwritten by this probe.
        if (
          !receiptObserved &&
          (recovering || attempted || submittedRequest || runtime.verificationPending?.())
        ) {
          const until =
            Date.now() + Math.min(runtime.waitForVerification ? 8000 : 1500, runtime.remaining());
          let result: 'clear' | 'verification' | 'unavailable' | 'cancelled' | 'skipped_budget' =
            'skipped_budget';
          while (runtime.remaining() > 0) {
            if (runtime.signal.aborted) {
              result = 'cancelled';
              break;
            }
            try {
              await boundedOperation(
                runtime.verificationPending?.()
                  ? Promise.reject(new Error('PLATFORM_VERIFICATION_REQUIRED'))
                  : (runtime.checkNow ?? runtime.check)(),
                Math.max(1, Math.min(3000, runtime.remaining())),
                'SEND_RISK_OBSERVATION_TIMEOUT',
                runtime.signal,
              );
              result = 'clear';
              // End on a fresh observation inside this continuation, rather
              // than on the delay after an earlier clear observation.
              if (Date.now() >= until) break;
              await delay(Math.min(100, Math.max(0, until - Date.now())), undefined, {
                signal: runtime.signal,
              });
            } catch (checkError) {
              if (
                runtime.waitForVerification &&
                !runtime.signal.aborted &&
                checkError instanceof Error &&
                /RISK_OBSERVATION_TIMEOUT/.test(checkError.message) &&
                runtime.remaining() > 0
              ) {
                result = 'unavailable';
                await delay(100, undefined, { signal: runtime.signal });
                continue;
              }
              result = runtime.signal.aborted
                ? 'cancelled'
                : checkError instanceof Error &&
                    checkError.message === 'PLATFORM_VERIFICATION_REQUIRED'
                  ? 'verification'
                  : 'unavailable';
              break;
            }
          }
          observeSend({
            send_response_stage: 'risk',
            send_response_result: 'observed',
            send_risk_observation: result,
            send_request_state: requestState,
            send_network_failure: failure,
          });
          // Human interaction retains the original run and request guard. Never put
          // this gate inside the short risk-observation timeout or re-enter post().
          const continuation = commentVerificationContinuation({
            platform: chain.platform,
            path,
            risk: result,
            receiptObserved,
            canWait: !!runtime.waitForVerification,
            canRestore: !!reacquireReply,
            forwarded: everForwarded,
            emptyResponseComplete: emptyResponseComplete(),
          });
          if (continuation === 'wait-only') {
            // In-flight, unreadable and oversized responses remain unknown.
            await runtime.waitForVerification!();
            throw new Error('PLATFORM_SEND_RESULT_UNKNOWN', { cause: error });
          }
          if (continuation === 'continue') {
            recovering = true;
            continue;
          }
        }
        throw error;
      }
    }
  } finally {
    armed = false;
    gate.intents.retire(matchesRequest);
    if (gate.current === guard) gate.current = undefined;
    runtime.page.off('requestfinished', requestFinished);
    runtime.page.off('requestfailed', requestFailed);
  }
}
async function deleted(runtime: ChainRuntime): Promise<boolean> {
  return (
    (await runtime.page
      .getByText(/^(作品已删除|视频已删除|笔记已删除|该内容无法展示|该作品已不存在|直播已结束)$/)
      .count()) > 0
  );
}
async function originalComment(
  chain: ChainDefinition,
  runtime: ChainRuntime,
  source: SourceOccurrence,
  text: string,
  effect: Effect,
): Promise<string> {
  if (source.kind !== 'comment' || !source.external_comment_id)
    throw new SourceUnavailable('PLATFORM_SOURCE_NOT_COMMENT');
  const { page } = runtime;
  await runtime.check();
  const current = runtime.openVideoComments;
  if (
    current &&
    (current.item !== source.external_item_id ||
      !current.facts.some(
        (fact) =>
          fact.id === source.external_comment_id &&
          fact.subject === source.source_path.subject.id &&
          fact.text === source.text,
      ))
  )
    throw new Error('PLATFORM_COMMENT_UNCONFIRMED');
  const lookupReserveMs = 13000;
  const lookup = !current && chain.commentPagination ? new CommentLookupPages() : null;
  const pagination = lookup?.pagination;
  const observed = current ? [...current.facts] : (lookup?.facts ?? []);
  const captures = new Set<Promise<void>>();
  let acceptingCaptures = true;
  const capture = (response: Response) => {
    const url = new URL(response.url());
    if (
      !permittedPlatformUrl(chain.platform, url.href) ||
      !chain.comments.includes(url.pathname) ||
      response.status() !== 200
    )
      return;
    const body = object(requestBody(response.request()));
    const item = string(
      url.searchParams.get('aweme_id'),
      url.searchParams.get('note_id'),
      url.searchParams.get('photoId'),
      body.aweme_id,
      body.note_id,
      body.photoId,
    );
    if (item !== source.external_item_id) return;
    const pending = (async () => {
      const bytes = await boundedOperation(
        response.body(),
        Math.min(3000, runtime.remaining()),
        'PLATFORM_COMMENT_UNCONFIRMED',
        runtime.signal,
      );
      if (!acceptingCaptures || bytes.length > 2_000_000) return;
      let value: unknown;
      try {
        value = JSON.parse(bytes.toString('utf8'));
      } catch {
        return;
      }
      const envelope = object(value),
        data = object(envelope.data);
      if (
        !Array.isArray(chain.commentList(envelope, data)) ||
        (envelope.status_code !== undefined && envelope.status_code !== 0) ||
        envelope.success === false ||
        (typeof envelope.code === 'number' && envelope.code !== 0) ||
        chain.acceptCommentEnvelope?.(envelope) === false
      )
        return;
      const facts = chain.parse(value, item);
      if (!lookup) observed.push(...facts);
      else if (url.pathname === chain.commentPagination?.endpoint)
        lookup.primary(
          url.searchParams.get('cursor'),
          envelope.cursor ?? data.cursor,
          envelope.has_more ?? data.has_more,
          facts,
        );
      else lookup.replies(url.searchParams.get('comment_id'), facts);
    })()
      .catch(() => {})
      .finally(() => captures.delete(pending));
    captures.add(pending);
  };
  if (!current) page.on('response', capture);
  let stage: Parameters<NonNullable<ChainRuntime['observeOutreach']>>[0] = 'navigation';
  const observe = (state: 'begin' | 'success' | 'failed', error?: unknown) => {
    try {
      runtime.observeOutreach?.(stage, state, error);
    } catch {
      // Diagnostics must not change execution or authorize an action.
    }
  };
  const advance = (next: typeof stage) => {
    observe('success');
    stage = next;
    observe('begin');
  };
  observe('begin');
  try {
    if (!current) {
      await page.goto(source.source_url, { waitUntil: 'domcontentloaded', timeout: 10000 });
      await pauseCollectionInteraction(runtime, 1000, 2000, '读取评论前');
    }
    await runtime.check();
    if (await deleted(runtime)) throw new SourceUnavailable('PLATFORM_SOURCE_UNAVAILABLE');
    if (
      !permittedPlatformUrl(chain.platform, page.url()) ||
      chain.item(page.url()) !== source.external_item_id
    )
      throw new Error('PLATFORM_SOURCE_IDENTITY_MISMATCH');
    advance('panel');
    if (!current && chain.replyList && chain.openComments) {
      await chain.openComments(runtime, source.external_item_id);
    } else if (!current && chain.commentButton) {
      const button = page.locator(chain.commentButton).filter({ visible: true });
      if ((await button.count()) === 1) {
        await pauseCollectionInteraction(runtime, 500, 1500, '加载评论');
        await button.click({ timeout: 2000 });
        await pauseCollectionInteraction(runtime, 1000, 2000, '加载评论');
      }
    }
    const list = chain.replyList
      ? page.locator(chain.replyList).filter({ visible: true })
      : undefined;
    const waitForRows = async (locator: Locator, reason: 'panel' | 'rows', timeout: number) => {
      try {
        await locator.first().waitFor({ state: 'visible', timeout });
      } catch (error) {
        // Only an observed empty locator after its own wait is a missing entry.
        // General timeouts, ambiguous matches and safety-check failures stay fatal.
        if (!(error instanceof Error) || error.name !== 'TimeoutError') throw error;
        await runtime.check();
        runtime.signal.throwIfAborted();
        if (runtime.remaining() <= 0) throw new Error('SEND_EXPIRED', { cause: error });
        if ((await locator.count()) === 0) {
          if (pagination && !pagination.complete)
            throw new Error('PLATFORM_COMMENT_UNCONFIRMED', { cause: error });
          throw new CommentUnavailable(reason, { cause: error });
        }
        throw error;
      }
    };
    if (list) {
      await waitForRows(list, 'panel', 3500);
      await unique(list);
    }
    advance('rows');
    const candidates = (list ?? page).locator(chain.replyRow).filter({ visible: true });
    await waitForRows(candidates, 'rows', 5000);
    let matchedIndex = -1;
    let stalled = 0;
    let previous = '';
    let previousPages = -1;
    let moved = true;
    let rewound = false;
    let limitDeadline: number | undefined;
    const lookupOperation = <T>(operation: () => Promise<T>) => {
      runtime.signal.throwIfAborted();
      const remaining = Math.min(
        3000,
        runtime.remaining() - lookupReserveMs,
        limitDeadline === undefined ? Infinity : limitDeadline - performance.now(),
      );
      if (remaining <= 0) throw new Error('PLATFORM_COMMENT_UNCONFIRMED');
      return boundedOperation(
        operation(),
        remaining,
        'PLATFORM_COMMENT_UNCONFIRMED',
        runtime.signal,
      );
    };
    while (true) {
      runtime.signal.throwIfAborted();
      if (runtime.remaining() <= lookupReserveMs) throw new Error('SEND_EXPIRED');
      await lookupOperation(() => Promise.all(captures));
      if (pagination?.limitReached && limitDeadline === undefined)
        limitDeadline = performance.now() + Math.min(3000, runtime.remaining() - lookupReserveMs);
      await runtime.check();
      await lookupOperation(() => (runtime.checkNow ?? runtime.check)());
      if (list && (await lookupOperation(() => list.count())) !== 1)
        throw new Error('PLATFORM_SELECTOR_AMBIGUOUS');
      const rows = await lookupOperation(() => commentRows(candidates));
      matchedIndex = originalCommentIndex(
        chain,
        {
          id: source.external_comment_id,
          subject: source.source_path.subject.id,
          text: source.text,
        },
        observed,
        rows,
        current !== undefined || lookup !== null,
      );
      try {
        runtime.observeReply?.(rows.length, matchedIndex >= 0, {
          ...commentTargetCounts(
            chain,
            {
              id: source.external_comment_id,
              subject: source.source_path.subject.id,
              text: source.text,
            },
            observed,
            rows,
          ),
          ...(pagination ? { comment_pages: pagination.pages, comment_page_limit: 10 } : {}),
        });
      } catch {
        /* Diagnostic only; the identity decision above remains authoritative. */
      }
      if (matchedIndex >= 0) break;
      // A virtualized panel can still be at the last page read by collection.
      // Rewind its own scroll container once, then look through the same panel.
      if (current && list && !rewound) {
        rewound = true;
        const didRewind = await lookupOperation(() =>
          list.evaluate((owner, selector) => {
            for (
              let el: Element | null = owner;
              el && el !== document.body;
              el = el.parentElement
            ) {
              if (
                el === document.documentElement ||
                (selector && [...el.querySelectorAll(selector)].some((list) => list !== owner))
              )
                break;
              if (el.scrollTop <= 0 || !/^(auto|scroll)$/.test(getComputedStyle(el).overflowY))
                continue;
              el.scrollTop = 0;
              return true;
            }
            return false;
          }, chain.replyList),
        );
        if (didRewind) {
          await lookupOperation(() => pauseInteraction(runtime, 100, 100));
          continue;
        }
      }
      if (pagination?.limitReached) {
        // A response fact on page ten may precede its DOM row. Do not misclassify
        // that rendering delay (or an unconfirmed in-range reply) as a missing target.
        if (
          lookup?.contains(source.external_comment_id) ||
          lookup?.containsRoot(
            source.source_path.root_comment_id ?? source.external_parent_comment_id,
          )
        ) {
          await lookupOperation(() => pauseInteraction(runtime, 100, 100));
          continue;
        }
        break;
      }
      // Count alone is not progress: virtualized lists can replace every visible row.
      const signature = JSON.stringify(rows);
      const pages = pagination?.pages ?? observed.length;
      stalled = signature === previous && pages === previousPages && !moved ? stalled + 1 : 0;
      previous = signature;
      previousPages = pages;
      // Only a confirmed contiguous final response proves the list is exhausted.
      if (stalled >= 3) {
        if (pagination && !pagination.complete) throw new Error('PLATFORM_COMMENT_UNCONFIRMED');
        break;
      }
      if (runtime.remaining() <= lookupReserveMs) throw new Error('SEND_EXPIRED');
      await pauseCollectionInteraction(runtime, 500, 1500, '加载评论');
      moved = chain.commentPagination
        ? await chain.commentPagination.scroll(runtime, source.external_item_id)
        : (await candidates.count()) > 0 &&
          (await candidates.last().evaluate((element, listSelector) => {
            const owner = listSelector ? element.closest(listSelector) : null;
            if (listSelector && !owner) return false;
            for (let parent = element.parentElement; parent; parent = parent.parentElement) {
              if (listSelector) {
                if (parent === document.body || parent === document.documentElement) break;
                // Allow the list's scroll wrapper, but never scroll another panel or the page.
                if (
                  owner &&
                  parent.contains(owner) &&
                  [...parent.querySelectorAll(listSelector)].some((list) => list !== owner)
                )
                  break;
              }
              if (
                !/^(auto|scroll)$/.test(getComputedStyle(parent).overflowY) ||
                parent.scrollHeight <= parent.clientHeight + 1
              )
                continue;
              const before = parent.scrollTop;
              parent.scrollTop += Math.max(100, Math.floor(parent.clientHeight * 0.8));
              return parent.scrollTop > before;
            }
            return false;
          }, chain.replyList));
      await pauseCollectionInteraction(runtime, 1000, 2000, '加载评论');
    }
    // This is inability to locate a reply target, not proof that it was deleted.
    // The caller may use the separately authorized, frozen homepage recipient.
    if (matchedIndex < 0)
      throw missingCommentError(
        {
          id: source.external_comment_id,
          subject: source.source_path.subject.id,
          text: source.text,
        },
        observed,
      );
    advance('target');
    await pauseCollectionInteraction(runtime, 500, 1500, '加载评论');
    const target = {
      id: source.external_comment_id,
      subject: source.source_path.subject.id,
      text: source.text,
    };
    const assertSource = () => {
      runtime.signal.throwIfAborted();
      if (runtime.remaining() <= 0) throw new Error('SEND_EXPIRED');
      if (
        !permittedPlatformUrl(chain.platform, page.url()) ||
        chain.item(page.url()) !== source.external_item_id
      )
        throw new Error('PLATFORM_SOURCE_IDENTITY_MISMATCH');
    };
    const verifyTarget = async (selected?: number, restoring = false) => {
      await (restoring ? (runtime.checkNow ?? runtime.check)() : runtime.check());
      const deadline = performance.now() + 3000;
      const bounded = <T>(operation: () => Promise<T>) => {
        assertSource();
        const remaining = Math.min(deadline - performance.now(), runtime.remaining());
        if (remaining <= 0) throw new Error('PLATFORM_COMMENT_UNCONFIRMED');
        return boundedOperation(
          operation(),
          remaining,
          'PLATFORM_COMMENT_UNCONFIRMED',
          runtime.signal,
        );
      };
      await bounded(() => (runtime.checkNow ?? runtime.check)());
      if (list && (await bounded(() => list.count())) !== 1)
        throw new Error('PLATFORM_SELECTOR_AMBIGUOUS');
      await bounded(() => Promise.all(captures));
      const rows = await bounded(() => commentRows(candidates));
      const index = originalCommentIndex(chain, target, observed, rows);
      if (index < 0 || (selected !== undefined && index !== selected))
        throw new Error('PLATFORM_COMMENT_UNCONFIRMED');
      // Virtualized lists can replace a row at the same index while visibility is awaited.
      if (
        selected !== undefined &&
        originalCommentIndex(
          chain,
          target,
          observed,
          await bounded(() => commentRows(candidates.nth(selected))),
        ) !== 0
      )
        throw new Error('PLATFORM_COMMENT_UNCONFIRMED');
      assertSource();
      if (performance.now() >= deadline) throw new Error('PLATFORM_COMMENT_UNCONFIRMED');
      return index;
    };
    matchedIndex = await verifyTarget();
    advance('reply');
    const row = candidates.nth(matchedIndex);
    let reply = row.locator(chain.replyControl);
    if (chain.resolveReplyControl) {
      const { locator, ...counts } = await boundedOperation(
        chain.resolveReplyControl(row, chain),
        Math.min(3000, runtime.remaining()),
        'PLATFORM_COMMENT_UNCONFIRMED',
        runtime.signal,
      );
      reply = locator;
      try {
        runtime.observeReplyControl?.({
          observation_status: 'observed',
          reply_observation: 'selection',
          ...counts,
        });
      } catch {
        // Diagnostics cannot authorize or prevent the recipient checks below.
      }
    }
    assertSource();
    if ((await reply.count()) === 0) throw new CommentUnavailable('reply');
    await boundedOperation(
      unique(reply),
      Math.min(3000, runtime.remaining()),
      'PLATFORM_COMMENT_UNCONFIRMED',
      runtime.signal,
    );
    await verifyTarget(matchedIndex);
    assertSource();
    const clickTimeout = Math.min(3000, runtime.remaining());
    if (clickTimeout <= 0) throw new Error('SEND_EXPIRED');
    try {
      // Leave a small margin for Playwright's own fixed error classification to arrive
      // before the cancellable outer deadline, without extending the original 3s window.
      await boundedOperation(
        reply.click({ timeout: Math.max(1, clickTimeout - Math.min(50, clickTimeout / 2)) }),
        clickTimeout,
        'PLATFORM_COMMENT_REPLY_TIMEOUT',
        runtime.signal,
      );
    } catch (error) {
      // A failed click is never retried. Fixed structural facts cannot authorize an action.
      if (runtime.observeReplyControl && !runtime.signal.aborted && runtime.remaining() > 0) {
        try {
          const fields = await boundedOperation(
            reply.evaluateAll((elements) => {
              const element = elements.length === 1 ? elements[0] : null;
              if (!element) return { reply_controls: elements.length };
              const rect = element.getBoundingClientRect();
              const style = getComputedStyle(element);
              const x = rect.left + rect.width / 2;
              const y = rect.top + rect.height / 2;
              const hit = document.elementFromPoint(x, y);
              return {
                reply_controls: elements.length,
                reply_connected: element.isConnected,
                reply_visible:
                  style.visibility !== 'hidden' &&
                  style.display !== 'none' &&
                  rect.width > 0 &&
                  rect.height > 0,
                reply_disabled:
                  element.matches(':disabled') || element.getAttribute('aria-disabled') === 'true',
                reply_in_viewport: x >= 0 && y >= 0 && x < innerWidth && y < innerHeight,
                reply_hit_target: hit !== null && (hit === element || element.contains(hit)),
              };
            }),
            Math.min(250, runtime.remaining()),
            'PLATFORM_REPLY_OBSERVATION_TIMEOUT',
            runtime.signal,
          );
          runtime.observeReplyControl({ observation_status: 'observed', ...fields });
        } catch {
          // Preserve the original click failure even if observation is unavailable.
          try {
            runtime.observeReplyControl({ observation_status: 'unavailable' });
          } catch {
            /* Diagnostic callbacks cannot replace the click failure. */
          }
        }
      }
      throw error;
    }
    advance('input');
    const input = await replyInput(runtime, chain, list);
    await verifyTarget(matchedIndex);
    advance('send');
    const receipt = await post(
      chain,
      runtime,
      input,
      chain.replySend ? page.locator(chain.replySend).filter({ visible: true }) : null,
      text,
      [source.source_path.subject.id],
      source.external_comment_id,
      source.external_item_id,
      effect,
      'original_comment',
      async () => {
        // Verification can unmount the composer and virtualize the comment rows.
        // Reopen only the frozen recipient; never reuse a pre-challenge index.
        const index = await verifyTarget(undefined, true);
        const row = candidates.nth(index);
        const reply = chain.resolveReplyControl
          ? (
              await boundedOperation(
                chain.resolveReplyControl(row, chain),
                Math.min(3000, runtime.remaining()),
                'PLATFORM_COMMENT_UNCONFIRMED',
                runtime.signal,
              )
            ).locator
          : row.locator(chain.replyControl);
        await unique(reply);
        await verifyTarget(index, true);
        await boundedOperation(
          reply.click({ timeout: Math.max(1, Math.min(2950, runtime.remaining())) }),
          Math.min(3000, runtime.remaining()),
          'PLATFORM_COMMENT_REPLY_TIMEOUT',
          runtime.signal,
        );
        const input = await replyInput(
          { ...runtime, check: runtime.checkNow ?? runtime.check },
          chain,
          list,
        );
        await verifyTarget(index, true);
        return {
          input,
          send: chain.replySend ? page.locator(chain.replySend).filter({ visible: true }) : null,
        };
      },
    );
    observe('success');
    return receipt;
  } catch (error) {
    page.off('response', capture);
    if (error instanceof CommentUnavailable)
      await boundedOperation(
        Promise.allSettled(captures),
        Math.min(3000, runtime.remaining()),
        'PLATFORM_COMMENT_UNCONFIRMED',
        runtime.signal,
      );
    const failure = settledCommentError(
      error,
      {
        id: source.external_comment_id,
        subject: source.source_path.subject.id,
        text: source.text,
      },
      observed,
    );
    observe('failed', failure);
    throw failure;
  } finally {
    acceptingCaptures = false;
    page.off('response', capture);
  }
}
async function profileMessage(
  chain: ChainDefinition,
  runtime: ChainRuntime,
  source: SourceOccurrence,
  text: string,
  effect: Effect,
): Promise<string> {
  if (runtime.profileMessage) return runtime.profileMessage(source, text, effect);
  // Douyin requires the verified task SDK callback, never a guessed HTTP endpoint.
  if (chain.requiresPrivateMessageAdapter) throw new Error('ADAPTER_CAPABILITY_UNAVAILABLE');
  const profile = source.source_path.subject;
  await runtime.check();
  if (
    !permittedPlatformUrl(chain.platform, profile.profile_url) ||
    chain.profileId(profile.profile_url) !== profile.id
  )
    throw new Error('PLATFORM_RECIPIENT_UNCONFIRMED');
  await runtime.page.goto(profile.profile_url, { waitUntil: 'domcontentloaded', timeout: 10000 });
  await pauseCollectionInteraction(runtime, 1000, 2000, '打开私信前');
  await runtime.check();
  if (chain.profileId(runtime.page.url()) !== profile.id || (await deleted(runtime)))
    throw new Error('PLATFORM_RECIPIENT_UNCONFIRMED');
  await pauseCollectionInteraction(runtime, 500, 1500, '打开私信前');
  await (
    await unique(runtime.page.locator(chain.dmButton).filter({ visible: true }))
  ).click({ timeout: 3000 });
  await pauseCollectionInteraction(runtime, 1000, 2000, '打开私信前');
  // A profile URL proves the viewed user, not the recipient of a possibly stale chat panel.
  const recipient = runtime.page
    .locator('[data-recipient-id], [data-conversation-user-id]')
    .filter({ visible: true });
  const identities = await recipient.evaluateAll((elements) =>
    elements.map(
      (element) =>
        element.getAttribute('data-recipient-id') ??
        element.getAttribute('data-conversation-user-id'),
    ),
  );
  if (identities.length !== 1 || ![profile.id, profile.uid].includes(identities[0] ?? undefined))
    throw new Error('PLATFORM_RECIPIENT_UNCONFIRMED');
  return post(
    chain,
    runtime,
    runtime.page.locator(chain.dmInput).filter({ visible: true }),
    chain.dmSend ? runtime.page.locator(chain.dmSend).filter({ visible: true }) : null,
    text,
    [profile.id, ...(profile.uid ? [profile.uid] : [])],
    null,
    null,
    effect,
    'profile_private_message',
  );
}
/** Each caller supplies its selected chain; source, identity and effect ledger remain frozen. */
export async function outreachChain(
  chain: ChainDefinition,
  runtime: ChainRuntime,
  source: SourceOccurrence,
  mode: string,
  text: string,
  fallback: { enabled: boolean; text: string },
  effect: Effect,
  assertSourceContract: (source: SourceOccurrence) => void,
): Promise<{ id: string; path: 'original_comment' | 'profile_private_message' }> {
  assertSourceContract(source);
  validateSource(chain, source);
  if (mode === 'comment_reply') requireRecentPublication(source.source_path.published_at);
  let prepareStarted = false;
  let prepared = false;
  let settled = false;
  const guarded: Effect = {
    prepare: async () => {
      if (prepareStarted) throw new Error('PLATFORM_SEND_RESULT_UNKNOWN');
      if (mode === 'comment_reply') requireRecentPublication(source.source_path.published_at);
      prepareStarted = true;
      await effect.prepare();
      prepared = true;
    },
    verify: async (id, path) => {
      if (!prepared || settled) throw new Error('PLATFORM_SEND_RESULT_UNKNOWN');
      await effect.verify(id, path);
      settled = true;
    },
    ...(effect.reject
      ? {
          reject: async (proof) => {
            if (!prepared || settled) throw new Error('PLATFORM_SEND_RESULT_UNKNOWN');
            await effect.reject!(proof);
            settled = true;
          },
        }
      : {}),
  };
  if (mode === 'private_message')
    return {
      id: await profileMessage(chain, runtime, source, text, guarded),
      path: 'profile_private_message',
    };
  if (mode !== 'comment_reply') throw new Error('PLATFORM_ACTION_INVALID');
  if (chain.mode === 'live') throw new Error('PLATFORM_ACTION_INVALID');
  try {
    return {
      id: await originalComment(chain, runtime, source, text, guarded),
      path: 'original_comment',
    };
  } catch (error) {
    if (
      runtime.openVideoComments ||
      !permitsCommentFallback(error, fallback.enabled, prepareStarted)
    )
      throw error;
    await runtime.check();
    runtime.signal.throwIfAborted();
    if (runtime.remaining() <= 0) throw new Error('SEND_EXPIRED', { cause: error });
    assertSourceContract(source);
    validateSource(chain, source);
    if (
      error instanceof CommentUnavailable &&
      !commentFallbackWork(chain, runtime.page.url(), source.external_item_id)
    )
      throw new Error('PLATFORM_SOURCE_IDENTITY_MISMATCH', { cause: error });
    const observe = (state: 'begin' | 'success' | 'failed', failure?: unknown) => {
      try {
        runtime.observeOutreach?.('fallback', state, failure);
      } catch {
        /* Diagnostic only. */
      }
    };
    observe('begin');
    try {
      const id = await profileMessage(chain, runtime, source, fallback.text, guarded);
      observe('success');
      return { id, path: 'profile_private_message' };
    } catch (failure) {
      observe('failed', failure);
      throw failure;
    }
  }
}
