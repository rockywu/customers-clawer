import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { Page, Request, Response } from 'playwright';
import { browserOverlayAppearance, renderBrowserWaiting } from 'playwright-tools/browser-waiting';
import { boundedOperation } from 'playwright-tools/runtime';

export type TargetPickerMode = 'peer' | 'live';

export function targetPickerDocumentError(status: number): string | null {
  if (status === 401) return 'PLATFORM_STATE_UNAVAILABLE';
  return status >= 400 ? 'NETWORK_ERROR' : null;
}

export function targetPickerTransientStatus(status: number): boolean {
  return status === 502 || status === 503 || status === 504;
}

type LiveReturnState = 'idle' | 'room' | 'restore';

/** Only a direct room-to-home departure restores this picker's search list. */
export function douyinLiveReturnState(previous: LiveReturnState, value: string): LiveReturnState {
  if (douyinPickerTarget('live', value)) return 'room';
  try {
    const url = new URL(value);
    if (
      previous !== 'idle' &&
      url.origin === 'https://www.douyin.com' &&
      !url.username &&
      !url.password &&
      url.pathname === '/' &&
      !url.searchParams.has('modal_id') &&
      !url.searchParams.has('vid')
    )
      return 'restore';
  } catch {
    // Other destinations discard the return intent instead of hijacking later navigation.
  }
  return 'idle';
}

export function targetPickerClosedError(error: unknown): boolean {
  return (
    error instanceof Error &&
    /Target page, context or browser has been closed|Target closed|Browser has been closed/.test(
      error.message,
    )
  );
}

/** Only an actual detail page qualifies; search, self and work overlays never do. */
export function douyinPickerTarget(mode: TargetPickerMode, value: string): string | null {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
    if (mode === 'peer' && url.hostname === 'www.douyin.com') {
      const id = url.pathname.match(/^\/user\/([A-Za-z0-9_-]{1,256})\/?$/)?.[1];
      if (!id || id === 'self' || url.searchParams.has('modal_id') || url.searchParams.has('vid'))
        return null;
      return `https://www.douyin.com/user/${id}`;
    }
    if (
      mode === 'live' &&
      url.hostname === 'live.douyin.com' &&
      /^\/\d{1,32}\/?$/.test(url.pathname) &&
      !url.searchParams.has('modal_id') && !url.searchParams.has('vid')
    )
      return `https://live.douyin.com/${url.pathname.split('/')[1]}`;
  } catch {
    // An unrecognised navigation is a candidate for browsing, never a selection.
  }
  return null;
}

/** A room-enter response must belong to this navigation and the displayed web room. */
export function douyinLiveAvailable(
  body: unknown,
  webRoom: string,
  requestedWebRoom: string,
): boolean {
  const root = body as { status_code?: unknown; data?: { data?: unknown[] } } | null;
  // The request's web_rid identifies the displayed room. Owner metadata is
  // not a reliable room identifier and can be absent from a valid response.
  // The caller additionally binds this response to its request and navigation.
  if (!/^\d{1,32}$/.test(webRoom) || requestedWebRoom !== webRoom) return false;
  if (root?.status_code !== 0 || !Array.isArray(root.data?.data) || root.data.data.length !== 1)
    return false;
  const room = root.data.data[0] as { status?: unknown } | null;
  return !!room && typeof room === 'object' && !Array.isArray(room) && room.status === 2;
}

interface PickerOptions {
  page: Page;
  mode: TargetPickerMode;
  searchUrl: string;
  offer(url: string, revision: number): boolean;
  signal: AbortSignal;
  check(): Promise<void>;
  verificationRevision(): number;
  selected(url: string): Promise<void>;
  diagnostic(state: string, detail?: Record<string, string | number | boolean>): void;
}

/** Install on every owned document. No arbitrary popup or profile preference is enabled. */
function installPicker({
  key,
  mode,
  appearance,
}: {
  key: string;
  mode: TargetPickerMode;
  appearance: typeof browserOverlayAppearance;
}) {
  if (window !== window.top || !['https://www.douyin.com', 'https://live.douyin.com'].includes(location.origin)) return;
  const target = (value: string) => {
    try {
      const url = new URL(value, location.href);
      if (url.protocol !== 'https:' || url.username || url.password || url.port) return false;
      return mode === 'peer'
        ? url.hostname === 'www.douyin.com' &&
            /^\/user\/[A-Za-z0-9_-]{1,256}\/?$/.test(url.pathname)
        : url.hostname === 'live.douyin.com' && /^\/\d{1,32}\/?$/.test(url.pathname);
    } catch {
      return false;
    }
  };
  // Douyin cards use both anchors and window.open. Keep valid details in the
  // owned page; PlatformProfiles continues to reject all uncontrolled popups.
  const open = window.open;
  window.open = function (url, ...args) {
    if (url && target(String(url))) {
      location.assign(new URL(String(url), location.href).href);
      return null;
    }
    return open.call(window, url, ...args);
  };
  window.addEventListener(
    'click',
    (event) => {
      const anchor = event.target instanceof Element ? event.target.closest('a[href]') : null;
      if (!(anchor instanceof HTMLAnchorElement) || !target(anchor.href)) return;
      // The live search card can consume the click to play an embedded preview.
      // Its frame cannot prove which room the main document is showing.
      if (mode === 'live' && event.isTrusted && event.button === 0 &&
          location.origin === 'https://www.douyin.com' && location.pathname.startsWith('/search/') &&
          anchor.closest('#search-result-container') &&
          !(event.target instanceof Element && event.target.closest('button, [role="button"], input'))) {
        event.preventDefault();
        event.stopImmediatePropagation();
        location.assign(anchor.href);
        return;
      }
      anchor.target = '_self';
    },
    true,
  );
  let selected: string | null = null;
  let currentUrl = location.href;
  let available = false;
  let checking = false;
  let busySince = 0;
  let until = 0;
  let stopped = false;
  let ready = false;
  let host: HTMLDivElement | undefined;
  let title: HTMLDivElement;
  let spinner: HTMLSpanElement;
  let button: HTMLButtonElement;
  const state = {
    read: () => selected,
    reset: () => {
      selected = null;
      render();
    },
    suspend: () => {
      ready = false;
      selected = null;
      available = false;
      checking = false;
      render();
    },
    beginCheck: () => {
      syncNavigation();
      checking = true;
      render();
    },
    update: (value: { available: boolean; until: number }) => {
      ready = true;
      available = value.available;
      checking = false;
      until = value.until;
      render();
    },
    dispose: () => {
      stopped = true;
      window.clearInterval(timer);
      host?.remove();
      delete (window as unknown as Record<string, unknown>)[key];
    },
  };
  (window as unknown as Record<string, unknown>)[key] = state;
  function syncNavigation() {
    if (!until && currentUrl !== location.href) {
      currentUrl = location.href;
      selected = null;
      available = false;
      checking = false;
      busySince = 0;
    }
  }
  function render() {
    if (stopped || !document.documentElement) return;
    syncNavigation();
    if (!host) {
      host = document.createElement('div');
      host.style.cssText = appearance.hostStyle;
      const style = document.createElement('style');
      style.textContent = `${appearance.stylesheet}
        .select { margin-top:12px; pointer-events:auto; cursor:pointer; width:100%;
          padding:10px 12px; background:#fff; color:#0f172a; border:0; border-radius:8px;
          font:600 14px/1.4 system-ui,"Microsoft YaHei",sans-serif }
        .select:hover:not(:disabled) { background:#e2e8f0 }
        .select:focus-visible { outline:2px solid #93c5fd; outline-offset:3px }
        .select:disabled { cursor:default; opacity:.6 }
        .select[hidden] { display:none }
      `;
      const panel = document.createElement('div');
      panel.className = 'card';
      const row = document.createElement('div');
      row.className = 'row';
      spinner = document.createElement('span');
      spinner.className = 'spinner';
      spinner.setAttribute('aria-hidden', 'true');
      title = document.createElement('div');
      title.setAttribute('role', 'status');
      button = document.createElement('button');
      button.type = 'button';
      button.textContent = mode === 'peer' ? '选择此主页' : '选择此直播间';
      button.className = 'select';
      button.addEventListener('click', (event) => {
        if (!event.isTrusted || !ready || !available || selected || until) return;
        selected = location.href;
        button.disabled = true;
        render();
      });
      row.append(spinner, title);
      panel.append(row, button);
      host.attachShadow({ mode: 'closed' }).append(style, panel);
    }
    if (!host.isConnected) document.documentElement.append(host);
    host.hidden = !ready || !!until;
    const text = selected ? '正在回填链接…' :
      mode === 'peer' ? '请选择要采集的主页' : '请选择要采集的直播间';
    if (title.textContent !== text) title.textContent = text;
    // Reserve button space only on details while readiness changes. Loading
    // reflects work, never a list waiting for a choice.
    const url = new URL(location.href);
    const detail =
      target(location.href) &&
      url.pathname !== '/user/self' &&
      !url.searchParams.has('modal_id') &&
      !url.searchParams.has('vid');
    const busy =
      !until &&
      (selected || (detail && !available && (checking || document.readyState !== 'complete')));
    if (!busy) busySince = 0;
    else if (!busySince) busySince = Date.now();
    const loading = !!busySince && Date.now() - busySince >= 400;
    spinner.style.visibility = loading ? 'visible' : 'hidden';
    spinner.style.animationPlayState = loading ? 'running' : 'paused';
    button.hidden = !detail || !!until;
    button.disabled = !available || !!selected || !!until;
  }
  const timer = window.setInterval(render, 250);
  render();
}

export async function chooseDouyinTarget(options: PickerOptions): Promise<void> {
  const { page, mode, signal } = options;
  const key = `__aaasPicker_${randomUUID().replaceAll('-', '')}`;
  let latestRoomRequest: Request | undefined;
  const live: { current: { url: string; revision: number } | null } = { current: null };
  const requests = new WeakMap<Request, { url: string; revision: number }>();
  let revision = 0;
  let active = true;
  let confirmationPaint: Promise<unknown> = Promise.resolve();
  let lastAvailability = '';
  let searchCategoryActive = false;
  let searchPageEpoch = 0;
  const liveReturn: { current: LiveReturnState } = { current: 'idle' };
  const listRestore: { current: { superseded: boolean } | null } = { current: null };
  let documentRequest: Request | undefined;
  let documentStatus = 0;
  let documentFailed = false;
  let ownedNavigation: { first?: Request; superseded: boolean } | undefined;
  const searchUrl = options.searchUrl;
  const searchPath = decodeURIComponent(new URL(searchUrl).pathname);
  const liveDiagnostic = (state: string, detail: Record<string, string | number | boolean>) => {
    if (mode === 'live') options.diagnostic(state, detail);
  };
  const isSearchPage = () => {
    try {
      const url = new URL(page.url());
      return (
        url.origin === 'https://www.douyin.com' &&
        decodeURIComponent(url.pathname) === searchPath
      );
    } catch {
      return false;
    }
  };
  const navigated = () => {
    revision++;
    options.offer('', revision);
    live.current = null;
    if (mode === 'live') liveReturn.current = douyinLiveReturnState(liveReturn.current, page.url());
    if (!isSearchPage()) {
      searchCategoryActive = false;
      searchPageEpoch++;
    }
    liveDiagnostic('navigation', {
      revision,
      detail_page: !!douyinPickerTarget('live', page.url()),
      search_page: isSearchPage(),
      restore_list: liveReturn.current === 'restore',
    });
  };
  const request = (value: Request) => {
    // Requests created before frame attachment (or by a worker) are not room evidence.
    let mainFrame: boolean;
    try {
      mainFrame = value.frame() === page.mainFrame();
    } catch {
      return;
    }
    if (mainFrame && value.isNavigationRequest()) {
      options.offer('', revision);
      documentRequest = value;
      documentStatus = 0;
      documentFailed = false;
      live.current = null;
      if (ownedNavigation) {
        if (!ownedNavigation.first) ownedNavigation.first = value;
        else if (!value.redirectedFrom()) ownedNavigation.superseded = true;
      }
      void page
        .evaluate((key) => {
          (window as unknown as Record<string, { suspend(): void }>)[key]?.suspend();
        }, key)
        .catch(() => {});
      searchCategoryActive = false;
      searchPageEpoch++;
      if (
        liveReturn.current === 'restore' &&
        douyinLiveReturnState('restore', value.url()) !== 'restore'
      )
        liveReturn.current = 'idle';
      if (listRestore.current && !value.redirectedFrom() && value.url() !== searchUrl)
        listRestore.current.superseded = true;
    }
    const url = douyinPickerTarget('live', page.url());
    const endpoint = new URL(value.url());
    if (mode === 'live' && endpoint.pathname === '/webcast/room/web/enter/')
      liveDiagnostic('room_request', {
        main_frame: mainFrame,
        expected_origin: endpoint.origin === 'https://live.douyin.com',
        detail_page: !!url,
        room_matches:
          !!url && endpoint.searchParams.get('web_rid') === new URL(url).pathname.slice(1),
        revision,
      });
    if (
      mode === 'live' &&
      url &&
      endpoint.origin === 'https://live.douyin.com' &&
      endpoint.pathname === '/webcast/room/web/enter/' &&
      mainFrame && value.method() === 'GET' && !value.redirectedFrom() &&
      endpoint.searchParams.getAll('web_rid').length === 1 &&
      endpoint.searchParams.get('web_rid') === new URL(url).pathname.slice(1)
    ) {
      live.current = null;
      latestRoomRequest = value;
      requests.set(value, { url, revision });
    }
  };
  const response = (value: Response) => {
    if (value.request() === documentRequest) {
      documentStatus = value.status();
      options.diagnostic('document_response', { status: documentStatus });
    }
    const captured = requests.get(value.request());
    void (async () => {
      const endpoint = new URL(value.url());
      const target = douyinPickerTarget('live', page.url());
      if (mode === 'live' && endpoint.pathname === '/webcast/room/web/enter/')
        liveDiagnostic('room_response', {
          captured: !!captured,
          same_navigation: captured?.revision === revision,
          same_room: !!captured && captured.url === target,
          expected_origin: endpoint.origin === 'https://live.douyin.com',
          status: value.status(),
        });
      if (
        !active ||
        !captured ||
        value.request() !== latestRoomRequest ||
        captured.revision !== revision ||
        captured.url !== target ||
        mode !== 'live' ||
        !target ||
        value.status() !== 200 || value.fromServiceWorker() ||
        endpoint.searchParams.getAll('web_rid').length !== 1 ||
        endpoint.origin !== 'https://live.douyin.com' ||
        endpoint.pathname !== '/webcast/room/web/enter/' ||
        value.request().frame() !== page.mainFrame() ||
        Number(value.headers()['content-length'] ?? 0) > 2 * 1024 * 1024
      )
        return;
      const room = new URL(target).pathname.slice(1);
      const requestedRoom = new URL(value.request().url()).searchParams.get('web_rid');
      if (endpoint.searchParams.get('web_rid') !== room || requestedRoom !== room) return;
      const bytes = await boundedOperation(value.body(), 5000, 'TARGET_RESPONSE_TIMEOUT');
      if (bytes.length > 2 * 1024 * 1024) return;
      const body = JSON.parse(bytes.toString('utf8'));
      const rooms: unknown[] = Array.isArray(body?.data?.data) ? body.data.data : [];
      liveDiagnostic('room_structure', {
        status_zero: body?.status_code === 0,
        data_array: Array.isArray(body?.data?.data),
        rooms: rooms.length,
        active_rooms: rooms.filter((room) => (room as { status?: unknown } | null)?.status === 2)
          .length,
        owner_matches: rooms.some(
          (item) => (item as { owner?: { web_rid?: unknown } } | null)?.owner?.web_rid === room,
        ),
        user_matches: body?.data?.user?.web_rid === room,
        available: douyinLiveAvailable(body, room, requestedRoom),
      });
      if (
        active &&
        value.request() === latestRoomRequest &&
        captured.revision === revision &&
        target === douyinPickerTarget('live', page.url())
      )
        live.current = douyinLiveAvailable(body, room, requestedRoom)
          ? { url: target, revision }
          : null;
    })().catch((error: unknown) => {
      if (captured && active)
        liveDiagnostic('room_read_failed', {
          same_navigation: captured.revision === revision,
          timeout: error instanceof Error && error.message === 'TARGET_RESPONSE_TIMEOUT',
        });
    });
  };
  const navigation = (frame: ReturnType<Page['mainFrame']>) => {
    if (frame === page.mainFrame()) navigated();
  };
  const requestFailed = (value: Request) => {
    if (value !== documentRequest) return;
    const aborted = value.failure()?.errorText === 'net::ERR_ABORTED';
    options.diagnostic('document_failed', { aborted });
    if (!aborted) documentFailed = true;
  };
  page.on('framenavigated', navigation);
  page.on('request', request);
  page.on('requestfailed', requestFailed);
  page.on('response', response);
  let verifiedAt = options.verificationRevision();
  let pauseMs = 0;
  const checkDocument = async () => {
    const started = performance.now();
    await options.check();
    if (verifiedAt !== options.verificationRevision()) {
      verifiedAt = options.verificationRevision();
      pauseMs += performance.now() - started;
      searchCategoryActive = false;
      await page.evaluate((key) => {
        (window as unknown as Record<string, { suspend(): void }>)[key]?.suspend();
      }, key);
    }
    const error = targetPickerDocumentError(documentStatus);
    if (error) throw new Error(error);
    if (documentFailed) throw new Error('NETWORK_ERROR');
  };
  const navigateSearch = async () => {
    const owned = { first: undefined as Request | undefined, superseded: false };
    const initialRequest = documentRequest;
    const initialRevision = revision;
    try {
      for (let retry = 0; retry <= 3; retry++) {
        await options.check();
        signal.throwIfAborted();
        if (retry === 0) {
          if (documentRequest !== initialRequest || revision !== initialRevision) return false;
          // Publish only after readiness yields; the first request must be our goto.
          ownedNavigation = owned;
        }
        if (owned.superseded) return false;
        owned.first = undefined;
        let status = 0;
        let networkFailed = false;
        try {
          const result = await page.goto(searchUrl, {
            waitUntil: 'domcontentloaded',
            timeout: 20000,
          });
          status = result?.status() ?? 0;
        } catch (error) {
          await options.check();
          signal.throwIfAborted();
          if (owned.superseded) return false;
          // Aborted or interrupted navigations belong to user navigation/cancellation.
          networkFailed =
            error instanceof Error &&
            /net::ERR_(?:CONNECTION_RESET|CONNECTION_CLOSED|CONNECTION_TIMED_OUT|TIMED_OUT|NAME_NOT_RESOLVED|INTERNET_DISCONNECTED)\b/.test(
              error.message,
            );
          if (!networkFailed) throw error;
        }
        await options.check();
        signal.throwIfAborted();
        if (owned.superseded) return false;
        options.diagnostic('search_document', { status, retry, network_failed: networkFailed });
        if (!networkFailed && !targetPickerDocumentError(status)) return true;
        if (retry === 3 || (!networkFailed && !targetPickerTransientStatus(status)))
          throw new Error(targetPickerDocumentError(status) ?? 'NETWORK_ERROR');
        await delay(750 * (retry + 1), undefined, { signal });
      }
      return false;
    } finally {
      if (ownedNavigation === owned) ownedNavigation = undefined;
    }
  };
  // Pair the room identity with a currently playing stream. An old room-enter
  // response alone never proves the room is still live when the user selects it.
  let playback: { url: string; revision: number; time: number; at?: number } | undefined;
  const availableTarget = async (target: string | null) => {
    if (!target) {
      if (lastAvailability !== 'no-detail') {
        lastAvailability = 'no-detail';
        liveDiagnostic('availability', { detail_page: false });
      }
      return false;
    }
    const dom = await boundedOperation(
      page.evaluate((mode) => {
        const visible = (e: Element) => e.getClientRects().length > 0;
        if (mode === 'peer')
          return !!Array.from(document.querySelectorAll('[data-e2e="user-info"] h1')).find(
            (e) => visible(e) && e.textContent?.trim(),
          );
        const ended = Array.from(document.querySelectorAll('div,span,p')).some(
          (e) =>
            e.children.length === 0 &&
            visible(e) &&
            /^(?:本场)?直播已结束|^主播(?:暂未|尚未)开播|^直播已关闭/.test(
              e.textContent?.trim() ?? '',
            ),
        );
        const videos = Array.from(document.querySelectorAll('video'));
        const video = videos.find(
          (e) =>
            visible(e) &&
            e.readyState >= 2 &&
            e.videoWidth > 0 &&
            !e.ended &&
            !e.paused &&
            e.duration > 0,
        );
        return {
          ended,
          videos: videos.length,
          visible: videos.filter(visible).length,
          ready: videos.some((e) => visible(e) && e.readyState >= 2),
          dimensions: videos.some((e) => visible(e) && e.videoWidth > 0),
          unpaused: videos.some((e) => visible(e) && !e.paused && !e.ended),
          duration: videos.some((e) => visible(e) && e.duration > 0),
          playing: !!video,
          time: !ended && video ? video.currentTime : false,
        };
      }, mode),
      3000,
      'TARGET_PAGE_TIMEOUT',
    );
    if (mode === 'peer') return dom === true;
    const snapshot = typeof dom === 'object' && dom !== null ? dom : null;
    const detail = {
      detail_page: !!target,
      room_evidence: live.current?.url === target && live.current?.revision === revision,
      ended: snapshot?.ended ?? false,
      videos: snapshot?.videos ?? 0,
      visible: snapshot?.visible ?? 0,
      ready: snapshot?.ready ?? false,
      dimensions: snapshot?.dimensions ?? false,
      unpaused: snapshot?.unpaused ?? false,
      duration: snapshot?.duration ?? false,
      playing: snapshot?.playing ?? false,
    };
    const signature = JSON.stringify(detail);
    if (signature !== lastAvailability) {
      lastAvailability = signature;
      liveDiagnostic('availability', detail);
    }
    const time = snapshot?.time;
    if (
      typeof time !== 'number' ||
      live.current?.url !== target ||
      live.current.revision !== revision
    ) {
      playback = undefined;
      return false;
    }
    if (!playback || playback.url !== target || playback.revision !== revision || time < playback.time) {
      playback = { url: target, revision, time };
      return false;
    }
    if (time > playback.time) {
      playback.time = time;
      playback.at = Date.now();
    }
    return playback.at !== undefined && Date.now() - playback.at < 5000;
  };
  const activateCategory = async () => {
    const now = () => performance.now() - pauseMs;
    const deadline = now() + 30000;
    let nextDiagnostic = 0;
    const tab = page
      .locator(`span[data-key="${mode === 'peer' ? 'user' : 'live'}"]:visible`)
      .filter({ hasText: mode === 'peer' ? /^\s*用户\s*$/ : /^\s*直播\s*$/ });
    while (now() < deadline) {
      await checkDocument();
      if (!isSearchPage()) return false;
      if (now() >= deadline) break;
      const remaining = () => Math.max(1, deadline - now());
      try {
        const count = await boundedOperation(
          tab.count(),
          Math.min(1500, remaining()),
          'TARGET_PAGE_TIMEOUT',
        );
        if (!isSearchPage()) return false;
        if (now() >= deadline) break;
        if (performance.now() >= nextDiagnostic) {
          const detail = await boundedOperation(
            page.evaluate((mode) => {
              const expected = mode === 'peer' ? 'user' : 'live';
              const nodes = Array.from(document.querySelectorAll(`span[data-key="${expected}"]`));
              const visible = (node: Element) => {
                const rect = node.getBoundingClientRect();
                const style = getComputedStyle(node);
                return (
                  rect.width > 0 &&
                  rect.height > 0 &&
                  style.visibility !== 'hidden' &&
                  style.display !== 'none'
                );
              };
              return {
                expected_nodes: nodes.length,
                expected_visible: nodes.filter(visible).length,
                video_present: !!document.querySelector('span[data-key="video"]'),
                user_present: !!document.querySelector('span[data-key="user"]'),
                live_present: !!document.querySelector('span[data-key="live"]'),
              };
            }, mode),
            Math.min(1500, remaining()),
            'TARGET_PAGE_TIMEOUT',
          );
          options.diagnostic('category_wait', { ...detail, exact_visible: count });
          nextDiagnostic = performance.now() + 5000;
        }
        if (!isSearchPage()) return false;
        if (count > 1) throw new Error('PLATFORM_SELECTOR_AMBIGUOUS');
        if (count === 1 && now() < deadline) {
          await options.check();
          if (!isSearchPage()) return false;
          if (now() >= deadline) break;
          const clickedEpoch = searchPageEpoch;
          await tab.click({ timeout: Math.min(3000, remaining()) });
          searchCategoryActive = isSearchPage() && clickedEpoch === searchPageEpoch;
          return searchCategoryActive;
        }
      } catch (error) {
        await options.check();
        if (isSearchPage() || page.isClosed()) throw error;
        return false;
      }
      await delay(Math.min(1000, remaining()), undefined, { signal });
    }
    await options.check();
    if (!isSearchPage()) return false;
    throw new Error('TARGET_SEARCH_CATEGORY_TIMEOUT');
  };
  try {
    await page.addInitScript(installPicker, { key, mode, appearance: browserOverlayAppearance });
    await options.check();
    // Explicitly activate the intended category; comprehensive results may be AI answers.
    const searched = await navigateSearch();
    if (searched) {
      await delay(2500, undefined, { signal });
      await checkDocument();
      if (await activateCategory()) options.diagnostic('search_ready');
    }
    while (!page.isClosed()) {
      await checkDocument();
      if (liveReturn.current === 'restore') {
        // Douyin can return a same-tab room to its home feed instead of search.
        // Consume once before navigating, then use the real category control below.
        // Never drive history.back() or carry a room's availability into the list.
        liveReturn.current = 'idle';
        const attempt = { superseded: false };
        listRestore.current = attempt;
        options.diagnostic('list_restore_started');
        try {
          if (!(await navigateSearch())) attempt.superseded = true;
        } catch (error) {
          await options.check();
          if (
            !attempt.superseded ||
            !(error instanceof Error) ||
            !/net::ERR_ABORTED|interrupted by another navigation/.test(error.message)
          )
            throw error;
        } finally {
          listRestore.current = null;
        }
        if (attempt.superseded) {
          options.diagnostic('list_restore_abandoned');
          continue;
        }
        await delay(2500, undefined, { signal });
        await options.check();
      }
      if (isSearchPage() && !searchCategoryActive) {
        if (await activateCategory()) options.diagnostic('category_restored');
      }
      const url = page.url();
      const target = douyinPickerTarget(mode, url);
      const capturedRevision = revision;
      const checkedAt = verifiedAt;
      const samePage = () =>
        page.url() === url &&
        revision === capturedRevision &&
        checkedAt === options.verificationRevision() &&
        douyinPickerTarget(mode, page.url()) === target;
      let available = false;
      let clicked: string | null = null;
      try {
        if (target) {
          await boundedOperation(
            page.evaluate((key) => {
              (window as unknown as Record<string, { beginCheck(): void }>)[key]?.beginCheck();
            }, key),
            3000,
            'TARGET_PAGE_TIMEOUT',
          );
        }
        available = await availableTarget(target);
        await checkDocument();
        if (!samePage()) continue;
        clicked = await boundedOperation(
          page.evaluate(
            ({ key, available }) => {
              const state = (
                window as unknown as Record<
                  string,
                  {
                    update(value: { available: boolean; until: number }): void;
                    read(): string | null;
                  }
                >
              )[key];
              state?.update({ available, until: 0 });
              return state?.read() ?? null;
            },
            { key, available },
          ),
          3000,
          'TARGET_PAGE_TIMEOUT',
        );
      } catch (error) {
        if (page.isClosed()) break;
        if (
          page.url() === url &&
          !(error instanceof Error && /Execution context was destroyed/.test(error.message))
        )
          throw error;
      }
      // Both confirmation buttons use this page's current navigation and
      // the same second readiness check. The desktop never supplies a URL.
      const offered = available && samePage() && target ? target : '';
      if (options.offer(offered, capturedRevision) && offered) clicked = url;
      if (clicked && (!available || clicked !== url || !target || !samePage())) {
        await boundedOperation(
          page.evaluate(
            (key) => (window as unknown as Record<string, { reset(): void }>)[key]?.reset(),
            key,
          ),
          3000,
          'TARGET_PAGE_TIMEOUT',
        ).catch(() => {});
        continue;
      }
      if (clicked && available && target) {
        await checkDocument();
        if (!samePage() || !(await availableTarget(target)) || !samePage()) {
          await boundedOperation(
            page.evaluate(
              (key) => (window as unknown as Record<string, { reset(): void }>)[key]?.reset(),
              key,
            ),
            3000,
            'TARGET_PAGE_TIMEOUT',
          ).catch(() => {});
          continue;
        }
        options.diagnostic('selected');
        // The renderer confirms it applied this exact result before closing starts.
        await options.selected(target);
        await options.check();
        const until = Date.now() + 3000;
        options.diagnostic('filled');
        while (Date.now() < until && !page.isClosed()) {
          await options.check();
          await boundedOperation(
            page.evaluate(
              ({ key, until }) => {
                const state = (
                  window as unknown as Record<
                    string,
                    { update(value: { available: boolean; until: number }): void }
                  >
                )[key];
                state?.update({ available: false, until });
              },
              { key, until },
            ),
            3000,
            'TARGET_PAGE_TIMEOUT',
          ).catch(() => {});
          // The common renderer owns the clock, progress and animation. Repaints
          // keep the original deadline; queue cleanup after every pending insertion.
          confirmationPaint = confirmationPaint
            .then(() =>
              page.evaluate(renderBrowserWaiting, {
                id: until,
                hostId: `${key}_waiting`,
                label: '链接已回填，即将关闭',
                deadline: until,
                removeAtDeadline: true,
                appearance: browserOverlayAppearance,
              }),
            )
            .catch(() => {});
          await delay(Math.min(200, Math.max(1, until - Date.now())), undefined, { signal });
        }
        return;
      }
      await delay(250, undefined, { signal });
    }
    await options.check();
    options.diagnostic('cancelled');
  } catch (error) {
    // User closure during navigation/category mounting is the same cancellation
    // as closure during browsing. Risk, cancellation and binding failures win.
    await options.check();
    if (!page.isClosed() || !targetPickerClosedError(error)) throw error;
    options.diagnostic('cancelled');
  } finally {
    active = false;
    page.off('framenavigated', navigation);
    page.off('request', request);
    page.off('requestfailed', requestFailed);
    page.off('response', response);
    void confirmationPaint
      .then(() =>
        page.evaluate((key) => {
          document.getElementById(`${key}_waiting`)?.dispatchEvent(new Event('aaas-wait-ended'));
        }, key),
      )
      .catch(() => {});
    await boundedOperation(
      page.evaluate((key) => {
        (window as unknown as Record<string, { dispose(): void }>)[key]?.dispose();
      }, key),
      3000,
      'TARGET_PAGE_TIMEOUT',
    ).catch(() => {});
  }
}
