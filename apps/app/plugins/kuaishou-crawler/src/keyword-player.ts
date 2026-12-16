import { setTimeout as delay } from 'node:timers/promises';
import type { ElementHandle, Locator, Request, Response } from 'playwright';
import {
  boundedOperation,
  object,
  readRecoveryBody,
  type ChainRuntime,
  type VideoCommentSnapshot,
} from 'playwright-tools/runtime';

export const activeSlide = '.player-pop-mask .player-pop .swiper-wrapper .swiper-slide-active';
const origin = 'https://www.kuaishou.com';
const validId = /^[A-Za-z0-9_-]{1,256}$/;
const parseUrl = (href: string) => (URL.canParse(href) ? new URL(href) : null);
const commentEndpoint = '/rest/v/photo/comment/list';
export const commentList = '.comment-list';
const commentControl = '.main-area .video-container .photo-btns .commentPanel';
const invalid = () => new Error('PLATFORM_SOURCE_INVALID');
const remaining = (runtime: ChainRuntime, max: number) =>
  Math.max(1, Math.min(max, runtime.remaining()));

export function detailItem(href: string): string | null {
  const url = parseUrl(href);
  if (url?.origin !== origin || url.username || url.password) return null;
  return url.pathname.match(/^\/short-video\/([A-Za-z0-9_-]{1,256})\/?$/)?.[1] ?? null;
}

export function playerItem(href: string, slides: (string | null)[][]): string | null {
  const url = parseUrl(href);
  if (url?.origin !== origin || url.username || url.password || slides.length !== 1) return null;
  const ids = new Set<string>();
  const route = detailItem(href);
  if (route) ids.add(route);
  for (const value of slides[0]) {
    if (value === null) continue;
    if (!validId.test(value)) return null;
    ids.add(value);
  }
  return ids.size === 1 ? [...ids][0] : null;
}

export const canonicalVideo = (item: string) => `${origin}/short-video/${item}`;

/** Reuse only the text from the pinned card whose opened work was confirmed. */
export function keywordVideoContext(
  video: VideoCommentSnapshot['video'],
  openedUrl: string,
  cardText: string,
): VideoCommentSnapshot['video'] {
  if (detailItem(openedUrl) !== video.id || video.url !== canonicalVideo(video.id)) throw invalid();
  if ([video.title, video.description, ...video.topics].some((text) => text.trim())) return video;
  const description = [...cardText.trim()].slice(0, 1000).join('');
  return /\p{L}/u.test(description) ? { ...video, description } : video;
}

const visibleSlides = (runtime: ChainRuntime) =>
  runtime.page.locator(activeSlide).filter({ visible: true });

const feedBodies = new WeakMap<Response, ReturnType<typeof readRecoveryBody>>();
const mediaFields = ['mainMvUrls', 'photoUrls', 'playUrls', 'playUrl', 'videoUrl', 'src'];
const posterFields = ['coverUrls', 'coverUrl', 'cover'];
const mediaAddress = (value: unknown) => {
  if (typeof value !== 'string' || value.length > 4096) return null;
  const url = parseUrl(value);
  return url?.protocol === 'https:' && !url.username && !url.password && !url.hash
    ? url.href
    : null;
};

export function feedMedia(body: unknown, source: string, covers: readonly string[]) {
  const envelope = object(body);
  const data = object(envelope.data);
  const key = ['feeds', 'items', 'results'].find(
    (name) => Array.isArray(envelope[name]) || Array.isArray(data[name]),
  );
  const rows = key && (envelope[key] ?? data[key]);
  const mediaMatches: (string | null)[] = [];
  const coverMatches: (string | null)[] = [];
  const foundFields = new Set<string>();
  const identityFields = new Set<string>();
  const valid =
    Array.isArray(rows) &&
    rows.length <= 500 &&
    (envelope.result === undefined || envelope.result === 1) &&
    (envelope.status_code === undefined || envelope.status_code === 0) &&
    envelope.success !== false &&
    (typeof envelope.code !== 'number' || envelope.code === 0);
  if (valid) {
    for (const row of rows) {
      const record = object(row);
      const photo = object(record.photo);
      const address = (fields: string[], observed: readonly string[]) =>
        fields.some((field) => {
          const entry = photo[field];
          if (entry !== undefined) foundFields.add(field);
          return (
            observed.length > 0 &&
            (Array.isArray(entry) ? entry.slice(0, 32) : [entry]).some((value) => {
              const url = mediaAddress(typeof value === 'string' ? value : object(value).url);
              return url !== null && observed.includes(url);
            })
          );
        });
      for (const field of ['photoId', 'photo_id', 'id'])
        if (photo[field] !== undefined) identityFields.add(field);
      const item = commentRequestItem(new URL(origin), {
        photoId: photo.photoId ?? photo.id ?? photo.photo_id,
        ...('photo_id' in photo ? { photo_id: photo.photo_id } : {}),
      });
      const matchingId =
        'id' in photo && commentRequestItem(new URL(origin), { photoId: photo.id }) !== item
          ? null
          : item;
      if (address(mediaFields, source ? [source] : [])) mediaMatches.push(matchingId);
      if (address(posterFields, covers)) coverMatches.push(matchingId);
    }
  }
  const matches = [...mediaMatches, ...coverMatches];
  // A shared cover, invalid identity or any disagreement does not authorize a work.
  const item =
    matches.length &&
    mediaMatches.length <= 1 &&
    coverMatches.length <= 1 &&
    matches[0] &&
    matches.every((id) => id === matches[0])
      ? matches[0]
      : null;
  return {
    item,
    shape: {
      list: key ?? 'unrecognized',
      rows: Array.isArray(rows) ? Math.min(500, rows.length) : null,
      photo_fields: [...foundFields].sort(),
      photo_ids: [...identityFields].sort(),
      source_hits: Math.min(mediaMatches.length, 2),
      cover_hits: Math.min(coverMatches.length, 2),
      card_addresses: covers.length,
    },
  };
}

async function readPlayer(runtime: ChainRuntime) {
  const href = runtime.page.url();
  const slides = await visibleSlides(runtime).evaluateAll((elements) =>
    elements.map((element) => [
      element.getAttribute('data-photo-id'),
      ...[
        ...element.querySelectorAll(
          '.main-area .video-container[data-photo-id], video[data-photo-id]',
        ),
      ]
        .filter(
          (media) =>
            media.getClientRects().length && getComputedStyle(media).visibility === 'visible',
        )
        .map((media) => media.getAttribute('data-photo-id')),
    ]),
  );
  return {
    href,
    count: slides.length,
    item: href === runtime.page.url() ? playerItem(href, slides) : null,
    anonymous:
      href === runtime.page.url() &&
      slides.length === 1 &&
      slides[0].every((value) => value === null),
  };
}

export function commentRequestItem(url: URL, post: Record<string, unknown>): string | null {
  const ids = new Set<string>();
  for (const key of ['photoId', 'photo_id']) {
    const values = [...url.searchParams.getAll(key), ...(key in post ? [post[key]] : [])];
    for (const value of values) {
      const id =
        typeof value === 'number' && Number.isSafeInteger(value) && value > 0
          ? String(value)
          : value;
      if (typeof id !== 'string' || !validId.test(id)) return null;
      ids.add(id);
    }
  }
  return ids.size === 1 ? [...ids][0] : null;
}

function commentPage(item: string, body: unknown) {
  const envelope = object(body);
  const data = object(envelope.data);
  const rows =
    envelope.rootCommentsV2 ??
    data.rootCommentsV2 ??
    envelope.rootComments ??
    data.rootComments ??
    envelope.comments;
  if (
    !Array.isArray(rows) ||
    (envelope.result !== undefined && envelope.result !== 1) ||
    (envelope.status_code !== undefined && envelope.status_code !== 0) ||
    envelope.success === false ||
    (typeof envelope.code === 'number' && envelope.code !== 0)
  )
    return null;
  const records = rows.map(object);
  for (const row of [envelope, data, ...records]) {
    for (const key of ['photoId', 'photo_id']) {
      if (key in row && commentRequestItem(new URL(origin), { [key]: row[key] }) !== item)
        return null;
    }
  }
  return { envelope, data, records };
}

function commentId(row: Record<string, unknown>): string | null {
  const id = row.commentId ?? row.comment_id ?? row.id;
  if (typeof id === 'string' && validId.test(id)) return id;
  if (typeof id === 'number' && Number.isSafeInteger(id) && id > 0) return String(id);
  return null;
}

export function visibleCommentProof(item: string, body: unknown, visibleIds: string[]): boolean {
  const page = commentPage(item, body);
  if (!page) return false;
  const seen = new Set(page.records.map(commentId));
  return new Set(visibleIds).size >= 2 && visibleIds.every((id) => seen.has(id));
}

const liveCursor = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= 4096 && value.trim() !== '' && value !== 'no_more';

export function commentRequestCursor(url: URL, post: Record<string, unknown>): string | null {
  if (url.origin !== origin || url.username || url.password || url.pathname !== commentEndpoint)
    return null;
  const cursors = [
    ...url.searchParams.getAll('pcursor'),
    ...('pcursor' in post ? [post.pcursor] : []),
  ];
  if (cursors.every((value) => value === '')) return '';
  const cursor = cursors[0];
  return liveCursor(cursor) && cursors.every((value) => value === cursor) ? cursor : null;
}

export function commentNextCursor(item: string, body: unknown): string | null {
  const page = commentPage(item, body);
  if (!page?.records.some(commentId)) return null;
  const cursor = commentResponseCursor(page.envelope, page.data);
  return liveCursor(cursor) ? cursor : null;
}

export function commentResponseCursor(
  envelope: Record<string, unknown>,
  data: Record<string, unknown>,
): string | null {
  // The current web response returns pcursorV2; the next request still sends pcursor.
  const cursors = [envelope, data].flatMap((value) =>
    ['pcursorV2', 'pcursor', 'cursor'].filter((key) => key in value).map((key) => value[key]),
  );
  const cursor = cursors[0];
  return typeof cursor === 'string' &&
    (cursor === '' || cursor === 'no_more' || liveCursor(cursor)) &&
    cursors.every((value) => value === cursor)
    ? cursor
    : null;
}

export function isPanelContinuation(
  first: { item: string; cursor: string; responseOrder: number },
  later: { item: string; cursor: string; order: number; afterControl: boolean },
  independentlyBound = false,
): boolean {
  return (
    (independentlyBound || later.afterControl) &&
    later.order > first.responseOrder &&
    later.item === first.item &&
    later.cursor === first.cursor
  );
}

function requestFields(request: Request): Record<string, unknown> | null {
  const raw = request.postData();
  if (raw === null) return {};
  if (Buffer.byteLength(raw) > 16384) return null;
  try {
    const parsed = request.postDataJSON();
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
  } catch {
    // Playwright also handles form encoded requests; unknown encodings prove nothing.
  }
  return null;
}

const buttons = (runtime: ChainRuntime) => {
  const scope = visibleSlides(runtime);
  const entries = scope.locator(runtime.release?.selectors.commentButton ?? commentControl).filter({ visible: true });
  return runtime.release
    ? entries.and(scope.locator('.photo-btns .commentPanel, [aria-label="评论"]'))
    : entries;
};

async function restoreList(runtime: ChainRuntime, list: string, check: () => Promise<void>) {
  const { page } = runtime;
  const slides = visibleSlides(runtime);
  await check();
  const close = slides.locator('.close.circle-btn').filter({ visible: true });
  if ((await close.count()) !== 1) throw invalid();
  runtime.signal.throwIfAborted();
  await close.click({ timeout: remaining(runtime, 2500) });
  await page.waitForURL((url) => url.href === list, { timeout: remaining(runtime, 2500) });
  await slides.first().waitFor({ state: 'hidden', timeout: remaining(runtime, 2500) });
  await runtime.check();
  if (page.url() !== list || (await slides.count()) !== 0) throw invalid();
}

async function retainPlayerMedia(runtime: ChainRuntime, slide: ElementHandle, href: string) {
  runtime.signal.throwIfAborted();
  const install = slide.evaluateHandle(
    (element, { active, href, comments }) => {
      if (!(element instanceof Element)) return null;
      const visible = (node: Element) =>
        node.getClientRects().length && getComputedStyle(node).visibility === 'visible';
      const videos = () =>
        [...element.querySelectorAll<HTMLVideoElement>('.main-area .video-container video')].filter(
          visible,
        );
      const activePlayer = () => {
        const slides = [...document.querySelectorAll(active)].filter(visible);
        return location.href === href && slides.length === 1 && slides[0] === element;
      };
      const players = videos();
      const media = players.length === 1 ? players[0] : undefined;
      const source = media?.currentSrc;
      if (!activePlayer() || !media || !source || media.ended) return null;
      let pauses = 0;
      let disposed = false;
      const inspect = () => {
        const current = videos();
        const valid =
          !disposed &&
          activePlayer() &&
          current.length === 1 &&
          current[0] === media &&
          media.currentSrc === source &&
          !media.ended;
        if (valid && !media.paused) {
          media.pause();
          pauses++;
        }
        return { valid, pauses };
      };
      const keepPaused = () => {
        inspect();
      };
      const scrollComments = () => {
        if (!inspect().valid) return null;
        const lists = [...element.querySelectorAll<HTMLElement>(comments)].filter(visible);
        if (lists.length !== 1) return null;
        // Some layouts put the overflow on a wrapper around the list. Stop
        // at the player boundary so the scroll cannot advance the carousel.
        let depth = 0;
        for (let node: HTMLElement | null = lists[0]; node && node !== element;) {
          if (node.contains(media)) break;
          const overflow = getComputedStyle(node).overflowY;
          const top = node.scrollTop;
          const bottom = node.scrollHeight - node.clientHeight;
          if (['auto', 'scroll', 'overlay'].includes(overflow) && bottom > 1) {
            node.scrollTo({ top: bottom, behavior: 'instant' });
            return { depth, top, bottom, after: node.scrollTop };
          }
          depth++;
          node = node.parentElement;
        }
        return { depth: -1, top: 0, bottom: 0, after: 0 };
      };
      const dispose = () => {
        if (disposed) return;
        disposed = true;
        media.removeEventListener('play', keepPaused);
        media.removeEventListener('playing', keepPaused);
        window.removeEventListener('pagehide', dispose);
      };
      media.addEventListener('play', keepPaused);
      media.addEventListener('playing', keepPaused);
      window.addEventListener('pagehide', dispose, { once: true });
      return { inspect, scrollComments, dispose, initial: inspect(), source, poster: media.poster };
    },
    { active: activeSlide, href, comments: commentList },
  );
  const cleanup = async (guard: Awaited<typeof install>) => {
    const done = guard
      .evaluate((state) => state?.dispose())
      .catch(() => {})
      .then(() => guard.dispose().catch(() => {}));
    await boundedOperation(done, 1000, 'PLATFORM_SOURCE_INVALID').catch(() => {});
  };
  const handle = await boundedOperation(
    install,
    remaining(runtime, 2000),
    'PLATFORM_SOURCE_INVALID',
    runtime.signal,
  ).catch((error: unknown) => {
    void install.then(cleanup).catch(() => {});
    throw error;
  });
  try {
    const initial = await boundedOperation(
      handle.evaluate((state) =>
        state ? { ...state.initial, source: state.source, poster: state.poster } : null,
      ),
      remaining(runtime, 2000),
      'PLATFORM_SOURCE_INVALID',
      runtime.signal,
    );
    if (!initial?.valid) {
      await cleanup(handle);
      return null;
    }
    console.info(
      'PLATFORM_KUAISHOU_KEYWORD_MEDIA_RETAINED',
      JSON.stringify({
        at: new Date().toISOString(),
        pauses: initial.pauses,
      }),
    );
    return {
      source: mediaAddress(initial.source) ?? '',
      poster: mediaAddress(initial.poster) ?? '',
      check: async () => {
        const status = await boundedOperation(
          handle.evaluate((state) => state?.inspect() ?? null),
          remaining(runtime, 2000),
          'PLATFORM_SOURCE_INVALID',
          runtime.signal,
        );
        return status?.valid === true;
      },
      scrollComments: async () => {
        const status = await boundedOperation(
          handle.evaluate((state) => state?.scrollComments() ?? null),
          remaining(runtime, 2000),
          'PLATFORM_COMMENT_UNCONFIRMED',
          runtime.signal,
        );
        if (!status) throw new Error('PLATFORM_COMMENT_UNCONFIRMED');
        console.info(
          'PLATFORM_KUAISHOU_KEYWORD_COMMENT_SCROLL',
          JSON.stringify({ at: new Date().toISOString(), ...status }),
        );
        return status.after > status.top;
      },
      dispose: () => cleanup(handle),
    };
  } catch (error) {
    await cleanup(handle);
    throw error;
  }
}

function watchFirstComments(runtime: ChainRuntime) {
  const { page } = runtime;
  type Observed = {
    item: string;
    cursor: string;
    order: number;
    afterControl: boolean;
    response?: Response;
    responseOrder?: number;
    body?: ReturnType<typeof readRecoveryBody>;
    readyAt?: number;
  };
  const requests = new Map<Request, Observed>();
  const counts = {
    early: 0,
    after_control: 0,
    native_rejected: 0,
    different_comment_path: 0,
    later_page: 0,
    later_after_control: 0,
    invalid_cursor: 0,
    invalid_identity: 0,
    response_rejected: 0,
  };
  let panelIds = 0;
  let prefetchBody = 'not-read';
  let continuationProof = false;
  let responseShapes: unknown[] | undefined;
  let afterControl = false;
  let order = 0;
  const start = (request: Request) => {
    const url = parseUrl(request.url());
    if (!url || url.origin !== origin || !url.pathname.startsWith('/rest/v/photo/comment/')) return;
    if (url.pathname !== commentEndpoint) {
      counts.different_comment_path++;
      return;
    }
    if (
      request.serviceWorker() ||
      request.redirectedFrom() ||
      !['fetch', 'xhr'].includes(request.resourceType()) ||
      request.frame() !== page.mainFrame()
    ) {
      counts.native_rejected++;
      return;
    }
    const fields = requestFields(request);
    const item = fields && commentRequestItem(url, fields);
    if (!item || !fields || requests.size >= 12) {
      counts.invalid_identity++;
      return;
    }
    const cursor = commentRequestCursor(url, fields);
    if (cursor === null) {
      counts.invalid_cursor++;
      return;
    }
    if (cursor === '') counts[afterControl ? 'after_control' : 'early']++;
    else {
      counts.later_page++;
      if (afterControl) counts.later_after_control++;
    }
    requests.set(request, { item, cursor, afterControl, order: ++order });
  };
  const receive = (response: Response) => {
    const observed = requests.get(response.request());
    if (!observed) return;
    if (response.fromServiceWorker() || response.status() !== 200) {
      counts.response_rejected++;
      requests.delete(response.request());
      return;
    }
    observed.response = response;
    observed.responseOrder = ++order;
    observed.readyAt = performance.now() + 350;
  };
  const stop = () => {
    page.off('request', start);
    page.off('response', receive);
  };
  const distinctItems = () => new Set([...requests.values()].map(({ item }) => item)).size;
  const unambiguous = () => counts.invalid_identity === 0 && distinctItems() === 1;
  page.on('request', start);
  page.on('response', receive);
  return {
    beginControl: () => {
      afterControl = true;
    },
    stop,
    unambiguous,
    takeContinuation: (request: Request | undefined) => {
      stop();
      if (!unambiguous() || (request && !requests.has(request))) throw invalid();
      return request ? { request, response: requests.get(request)?.response } : undefined;
    },
    diagnostic: () => ({
      ...counts,
      responses: [...requests.values()].filter((value) => value.cursor === '' && value.response)
        .length,
      distinct_items: Math.min(2, distinctItems()),
      panel_ids: panelIds,
      prefetch_body: prefetchBody,
      continuation_proof: continuationProof,
      comment_responses: responseShapes,
    }),
    inspect: async () => {
      responseShapes = await Promise.all(
        [...requests.values()]
          .filter((entry) => entry.response)
          .slice(0, 4)
          .map(async (entry) => {
            entry.body ??= readRecoveryBody(entry.response!, 2_000_000, remaining(runtime, 1200));
            const body = await entry.body;
            const envelope = object(body.value);
            const data = object(envelope.data);
            const rows = commentPage(entry.item, body.value)?.records;
            return {
              request_cursor:
                entry.cursor === '' ? 'empty' : entry.cursor === '0' ? 'zero' : 'other',
              status: body.result,
              success: envelope.result === 1,
              root: Object.fromEntries(
                [
                  'rootCommentsV2',
                  'rootComments',
                  'pcursor',
                  'cursor',
                  'hasMore',
                  'has_more',
                  'pageInfo',
                ].map((key) => [
                  key,
                  Array.isArray(envelope[key]) ? 'array' : typeof envelope[key],
                ]),
              ),
              nested: Object.fromEntries(
                [
                  'rootCommentsV2',
                  'rootComments',
                  'pcursor',
                  'cursor',
                  'hasMore',
                  'has_more',
                  'pageInfo',
                ].map((key) => [key, Array.isArray(data[key]) ? 'array' : typeof data[key]]),
              ),
              rows: rows ? Math.min(rows.length, 500) : null,
              ids: rows?.slice(0, 100).filter(commentId).length ?? 0,
              envelope_fields: Object.fromEntries(
                Object.entries(envelope)
                  .filter(([key]) => /^[a-z_][a-z_0-9]{0,31}$/i.test(key))
                  .slice(0, 25)
                  .map(([key, value]) => [key, Array.isArray(value) ? 'array' : typeof value]),
              ),
              request_cursor_kind:
                ['', '0', '1', '2', 'hot', 'un_hot', 'normal', 'new', 'latest'].find(
                  (known) => known === entry.cursor,
                ) ?? (entry.cursor.startsWith('{') ? 'object-string' : 'opaque'),
              request_cursor_size: entry.cursor.length,
              next_cursor_link: [...requests.values()]
                .filter(
                  (next) => next.item === entry.item && next.order > entry.order && next.cursor,
                )
                .map((next) => ({
                  id_match: rows?.some((row) => commentId(row) === next.cursor) ?? false,
                  fields: [envelope, data, ...(rows?.slice(-2) ?? [])].flatMap((record) =>
                    Object.entries(record)
                      .filter(
                        ([key, value]) =>
                          /^[a-z_][a-z_0-9]{0,31}$/i.test(key) &&
                          (typeof value === 'string' || typeof value === 'number') &&
                          String(value) === next.cursor,
                      )
                      .map(([key]) => key),
                  ),
                })),
              pagination_fields: Object.keys(envelope)
                .filter((key) => /^[a-z_]{1,32}$/i.test(key) && /cursor|more|page|next/i.test(key))
                .slice(0, 16),
              native_cursor_match: [...requests.values()].some(
                (next) =>
                  next.item === entry.item &&
                  next.order > entry.order &&
                  next.cursor !== '' &&
                  commentResponseCursor(envelope, data) === next.cursor,
              ),
              cursor:
                commentNextCursor(entry.item, body.value) !== null
                  ? 'next'
                  : commentResponseCursor(envelope, data) === 'no_more'
                    ? 'terminal'
                    : 'other',
            };
          }),
      );
    },
    confirmed: async (playerItem: string | null, visibleIds: string[]) => {
      panelIds = new Set(visibleIds.filter(Boolean)).size;
      if (!unambiguous()) return null;
      const observed = [...requests.values()];
      const candidates = observed.filter(
        (value) =>
          value.cursor === '' &&
          value.response &&
          (value.readyAt ?? Infinity) <= performance.now() &&
          (!playerItem || value.item === playerItem),
      );
      for (const value of candidates) {
        const response = value.response!;
        value.body ??= readRecoveryBody(response, 2_000_000, remaining(runtime, 1500));
        const body = await value.body;
        if (body.result !== 'json') {
          prefetchBody = body.result;
          continue;
        }
        if (!commentPage(value.item, body.value)) continue;
        const source =
          playerItem === value.item
            ? 'player-prefetch'
            : value.afterControl
              ? 'comment-click'
              : visibleCommentProof(value.item, body.value, visibleIds)
                ? 'panel-prefetch'
                : null;
        const cursor = commentNextCursor(value.item, body.value);
        prefetchBody = cursor ? 'next-cursor' : 'no-usable-cursor';
        if (cursor && value.responseOrder !== undefined) {
          // A later request proves the open panel used this prefetch only if
          // it follows both the response and the panel action with its exact cursor.
          const first = { item: value.item, cursor, responseOrder: value.responseOrder };
          const next = [...requests].find(([, later]) =>
            isPanelContinuation(first, later, source !== null),
          );
          if (next) {
            continuationProof = true;
            return {
              response,
              item: value.item,
              source: source ?? 'panel-continuation',
              next: next[0],
            };
          }
        }
        if (source) return { response, item: value.item, source };
      }
      return null;
    },
  };
}

async function readPanel(runtime: ChainRuntime) {
  return visibleSlides(runtime)
    .locator(commentList)
    .filter({ visible: true })
    .evaluateAll((lists) => ({
      count: Math.min(lists.length, 2),
      ids:
        lists.length === 1
          ? [...lists[0].querySelectorAll('[data-comment-id]')]
              .filter(
                (row) =>
                  row.getClientRects().length && getComputedStyle(row).visibility === 'visible',
              )
              .slice(0, 12)
              .map((row) => row.getAttribute('data-comment-id') ?? '')
              .filter(Boolean)
          : [],
    }));
}

async function ensureCommentPanel(
  runtime: ChainRuntime,
  slide: ElementHandle,
  check: () => Promise<unknown>,
  watch: ReturnType<typeof watchFirstComments>,
) {
  if ((await readPanel(runtime)).count === 1) return false;
  const control = buttons(runtime);
  await control.first().waitFor({ state: 'visible', timeout: remaining(runtime, 4000) });
  if ((await control.count()) !== 1) throw new Error('PLATFORM_SELECTOR_AMBIGUOUS');
  const handle = await control.elementHandle({ timeout: remaining(runtime, 1500) });
  try {
    await handle.click({ trial: true, timeout: remaining(runtime, 2000) });
    await check();
    if (!(await handle.evaluate((element, owner) => owner.contains(element), slide)))
      throw invalid();
    const expanded = await handle.getAttribute('aria-expanded');
    const panel = await readPanel(runtime);
    if (panel.count > 1) throw new Error('PLATFORM_SELECTOR_AMBIGUOUS');
    if (panel.count === 1 || expanded === 'true') return false;
    runtime.signal.throwIfAborted();
    watch.beginControl();
    await handle.click({ timeout: remaining(runtime, 2000) });
    return true;
  } finally {
    await handle.dispose().catch(() => {});
  }
}

async function openPlayerComments(
  runtime: ChainRuntime,
  list: string,
  snapshot: Awaited<ReturnType<typeof readPlayer>>,
  watch: ReturnType<typeof watchFirstComments>,
  searchResponse?: Response,
  covers: readonly string[] = [],
) {
  const slide = await visibleSlides(runtime).elementHandle({ timeout: remaining(runtime, 1500) });
  let media: Awaited<ReturnType<typeof retainPlayerMedia>>;
  const dispose = async () => {
    watch.stop();
    await media?.dispose();
    await slide.dispose().catch(() => {});
  };
  let panelCount = 0;
  let panelSeen = false;
  let clicked = false;
  let phase = 'player-media';
  try {
    media = await retainPlayerMedia(runtime, slide, snapshot.href);
    if (!media) {
      await dispose();
      return null;
    }
    let feedItem: string | null = null;
    if (searchResponse && !snapshot.item) {
      if (!feedBodies.has(searchResponse))
        feedBodies.set(
          searchResponse,
          readRecoveryBody(searchResponse, 2_000_000, remaining(runtime, 1500)),
        );
      const body = await feedBodies.get(searchResponse)!;
      const feed = feedMedia(
        body.value,
        media.source,
        media.poster ? [...covers, media.poster] : covers,
      );
      feedItem = feed.item;
      console.info(
        'PLATFORM_KUAISHOU_KEYWORD_FEED_MEDIA',
        JSON.stringify({ at: new Date().toISOString(), format: body.result, ...feed.shape }),
      );
    }
    const retainedMedia = media;
    const checkPlayer = async (item?: string) => {
      await runtime.check();
      const player = await readPlayer(runtime);
      phase = 'player-route';
      if (player.href !== list && (!player.item || detailItem(player.href) !== player.item))
        throw invalid();
      phase = 'player-identity';
      const required = item ?? snapshot.item ?? feedItem;
      if (
        player.count !== 1 ||
        (!player.anonymous && !player.item) ||
        (player.item && required && player.item !== required) ||
        (snapshot.item && !player.item)
      )
        throw invalid();
      phase = 'player-media';
      if (!(await retainedMedia.check()) || runtime.page.url() !== player.href) throw invalid();
      return player.item ?? feedItem;
    };
    await checkPlayer();
    phase = 'comment-control';
    clicked = await ensureCommentPanel(runtime, slide, checkPlayer, watch);
    const deadline = performance.now() + remaining(runtime, 6500);
    while (performance.now() < deadline && runtime.remaining() > 0) {
      const player = await checkPlayer();
      phase = 'comment-panel';
      const panel = await readPanel(runtime);
      panelCount = panel.count;
      panelSeen ||= panelCount === 1;
      if (panelCount > 1) throw new Error('PLATFORM_SELECTOR_AMBIGUOUS');
      if (panelCount === 1) {
        const first = await watch.confirmed(player, panel.ids);
        if (first) {
          await watch.inspect();
          console.info(
            'PLATFORM_KUAISHOU_KEYWORD_COMMENT_SOURCE',
            JSON.stringify({ at: new Date().toISOString(), ...watch.diagnostic() }),
          );
          const item = first.item;
          const check = async () => {
            await checkPlayer(item);
            if ((await readPanel(runtime)).count !== 1)
              throw new Error('PLATFORM_COMMENT_UNCONFIRMED');
          };
          await check();
          // The body check can await I/O; reject new conflicting observations before reuse.
          if (!watch.unambiguous()) throw invalid();
          return {
            url: canonicalVideo(item),
            initialComments: first.response,
            takeCommentContinuation: () => watch.takeContinuation(first.next),
            source: first.source,
            retainedContinuation: first.next !== undefined,
            check,
            scrollComments: async () => {
              await check();
              runtime.signal.throwIfAborted();
              return retainedMedia.scrollComments();
            },
            openComments: async () => false,
            restore: () =>
              restoreList(runtime, list, async () => {
                await checkPlayer(item);
              }),
            dispose,
          };
        }
      }
      await delay(120, undefined, { signal: runtime.signal });
    }
    await watch.inspect();
    throw new Error('PLATFORM_COMMENT_UNCONFIRMED');
  } catch (error) {
    console.info(
      'PLATFORM_KUAISHOU_KEYWORD_COMMENT_UNCONFIRMED',
      JSON.stringify({
        at: new Date().toISOString(),
        phase,
        panel_clicked: clicked,
        panel_seen: panelSeen,
        panel_count: panelCount,
        ...watch.diagnostic(),
      }),
    );
    await dispose();
    throw error;
  }
}

export async function openUnlinkedKeywordCard(
  runtime: ChainRuntime,
  card: Locator,
  searchResponse?: Response,
) {
  const { page, signal } = runtime;
  const list = page.url();
  const slides = visibleSlides(runtime);
  await runtime.check();
  const listUrl = parseUrl(list);
  if (
    listUrl?.origin !== origin ||
    listUrl.username ||
    listUrl.password ||
    detailItem(list) ||
    (await slides.count()) !== 0
  )
    throw invalid();
  // Pin the clicked element: a locator index can change while search results rerender.
  const handle = await card.elementHandle({ timeout: remaining(runtime, 1500) });
  let watch: ReturnType<typeof watchFirstComments> | undefined;
  let handedOff = false;
  try {
    let title: string;
    let covers: string[];
    try {
      title = (await handle.innerText()).trim();
      await handle.click({ trial: true, timeout: remaining(runtime, 2000) });
      await runtime.check();
      if (page.url() !== list || (await slides.count()) !== 0) throw invalid();
      covers = (
        await handle.evaluate((element) => {
          const urls = new Set<string>();
          for (const node of [element, ...[...element.querySelectorAll('*')].slice(0, 80)]) {
            const { width, height } = node.getBoundingClientRect();
            const style = getComputedStyle(node);
            if (width < 80 || height < 60 || style.visibility !== 'visible') continue;
            if (node instanceof HTMLImageElement && node.complete && node.naturalWidth > 0)
              urls.add(node.currentSrc);
            const background = style.backgroundImage.match(/^url\("([^"]+)"\)$/)?.[1];
            if (background) urls.add(background);
          }
          return [...urls].slice(0, 12);
        })
      )
        .map(mediaAddress)
        .filter((url): url is string => url !== null);
      signal.throwIfAborted();
      watch = watchFirstComments(runtime);
      await handle.click({ timeout: remaining(runtime, 3000) });
    } finally {
      await handle.dispose().catch(() => {});
    }
    const deadline = performance.now() + remaining(runtime, 5000);
    let previous: Awaited<ReturnType<typeof readPlayer>> | undefined;
    while (performance.now() < deadline && runtime.remaining() > 0) {
      await runtime.check();
      const snapshot = await readPlayer(runtime);
      const route = detailItem(snapshot.href);
      const allowed =
        snapshot.count === 1 &&
        (snapshot.href === list
          ? snapshot.item || snapshot.anonymous
          : route && snapshot.item === route);
      if (
        allowed &&
        previous?.count === 1 &&
        snapshot.href === previous.href &&
        snapshot.item === previous.item &&
        snapshot.anonymous === previous.anonymous
      ) {
        const opened = await openPlayerComments(
          runtime,
          list,
          snapshot,
          watch,
          searchResponse,
          covers,
        );
        if (opened) {
          console.info(
            'PLATFORM_KUAISHOU_KEYWORD_PLAYER_CONFIRMED',
            JSON.stringify({
              at: new Date().toISOString(),
              detail_route: route !== null,
              source: opened.source,
              retained_continuation: opened.retainedContinuation,
            }),
          );
          handedOff = true;
          return { ...opened, title };
        }
      }
      previous = snapshot;
      await delay(150, undefined, { signal });
    }
    console.info(
      'PLATFORM_KUAISHOU_KEYWORD_PLAYER_UNCONFIRMED',
      JSON.stringify({
        at: new Date().toISOString(),
        active_players: Math.min(previous?.count ?? 0, 2),
        detail_route: previous ? detailItem(previous.href) !== null : false,
        ...watch.diagnostic(),
      }),
    );
    throw invalid();
  } finally {
    if (!handedOff) watch?.stop();
  }
}
