import { douyinReplyControl } from './reply-control.js';
import { hostedComments } from 'playwright-tools/runtime';
import { scrollDouyinComments } from './comment-scroll.js';
import { readDouyinHostedContext } from './hosted-context.js';
import { observeDouyinWorkDetail } from './work-detail-observation.js';
import { observeDouyinProfileWorks } from './profile-work-observation.js';
import { observeDouyinList } from './douyin-list-observation.js';
import { readDouyinLiveMessages } from './douyin-live-observation.js';
import { douyinPeerEntry, resolveDouyinPeerEntry } from './douyin-peer-entry.js';
import { submitDouyinSearch } from './douyin-search-submission.js';
import { observeRecentDouyinResults } from './search-freshness.js';
import { dismissDouyinGuide, douyinGuideWork } from './douyin-guide.js';
import { retainDouyinItem } from './media-retention.js';
import {
  douyinCommentButton,
  douyinCommentRows,
  douyinCommentTabs,
  douyinCommentTabSelected,
  douyinEmptyCommentPanel,
  douyinEmptyResponseCompatible,
} from './empty-comments.js';
import { setTimeout as delay } from 'node:timers/promises';
import {
  bounded,
  identifier as id,
  object as obj,
  published,
  string as str,
  type Candidate,
  type ChainDefinition,
  type ChainRuntime,
} from 'playwright-tools/runtime';
import { permittedPlatformUrl } from 'playwright-tools/runtime';
import { platformExecutionDiagnostic } from 'playwright-tools/runtime';

function recordActionTimeout(
  action: 'item-open' | 'item-restore' | 'comments-open',
  confirmed: boolean,
  error: unknown,
) {
  console.warn(
    'PLATFORM_COLLECTION_ACTION_DIAGNOSTIC',
    JSON.stringify({
      at: new Date().toISOString(),
      platform: 'douyin',
      action,
      target_confirmed: confirmed,
      error: platformExecutionDiagnostic(error),
    }),
  );
}

function user(value: unknown) {
  const u = obj(value),
    subject = id(u.sec_uid);
  return {
    subject,
    name: str(u.nickname),
    profile: `https://www.douyin.com/user/${subject}`,
    subjectKind: 'sec_uid' as const,
    ...(id(u.uid) ? { uid: id(u.uid) } : {}),
    ...(str(obj(u.avatar_thumb).url_list && (obj(u.avatar_thumb).url_list as unknown[])[0])
      ? { avatar: str((obj(u.avatar_thumb).url_list as unknown[])[0]) }
      : {}),
    ...(str(u.signature) ? { bio: str(u.signature).slice(0, 1000) } : {}),
  };
}
export function parseDouyinComments(body: unknown, item: string): Candidate[] {
  const b = obj(body),
    rows = b.comments ?? obj(b.data).comments;
  if (!Array.isArray(rows)) return [];
  return bounded(
    rows.flatMap((value) => {
      const c = obj(value),
        u = user(c.user),
        itemId = id(c.aweme_id) || item;
      if (!u.subject || itemId !== item) return [];
      return [
        {
          ...u,
          id: id(c.cid),
          item: itemId,
          text: str(c.text),
          parent: id(c.reply_id) && c.reply_id !== '0' ? id(c.reply_id) : null,
          root:
            id(c.reply_to_reply_id, c.root_comment_id) &&
            str(c.reply_to_reply_id, c.root_comment_id) !== '0'
              ? id(c.reply_to_reply_id, c.root_comment_id)
              : null,
          published: published(c.create_time),
          // Only the public label on this comment, never the author's country or the work's location.
          commentRegion: str(c.ip_label).trim(),
        },
      ];
    }),
  );
}
export function parseDouyinLive(body: unknown, room: string): Candidate[] {
  const b = obj(body);
  if (b.method !== 'WebcastChatMessage') return [];
  const p = obj(b.payload),
    u = user(p.user),
    message = id(b.msg_id, obj(p.common).msg_id);
  if (!message || !u.subject) return [];
  return bounded([
    {
      ...u,
      id: message,
      item: room,
      text: str(p.content),
      parent: null,
      root: null,
      published: published(obj(p.common).create_time),
    },
  ]);
}
const base: Omit<ChainDefinition, 'id' | 'mode' | 'cards'> = {
  observeItem: observeDouyinWorkDetail,
  retainItem: retainDouyinItem,
  platform: 'douyin',
  subjectKind: 'sec_uid',
  commentList: (envelope, data) => envelope.comments ?? data.comments,
  emptyCommentPanel: {
    compatibleResponse: douyinEmptyResponseCompatible,
    visible: douyinEmptyCommentPanel,
  },
  commentPagination: { endpoint: '/aweme/v1/web/comment/list/', scroll: scrollDouyinComments },
  hostedComments: {
    ...hostedComments({
      endpoint: '/aweme/v1/web/comment/list/',
      cursor: 'cursor',
      first: '0',
      scope: '[data-e2e="feed-active-video"]',
      title: '',
      description: '[data-e2e="video-desc"]',
      topics: '[data-e2e="video-desc"] a[href*="/search/"]',
      topicPrefix: '#',
      list: '[data-e2e="comment-list"]',
      scroll: scrollDouyinComments,
      item: (value) => {
        const u = new URL(value);
        return (
          u.searchParams.get('modal_id') ??
          u.pathname.match(/^\/(?:video|note)\/(\d+)/)?.[1] ??
          null
        );
      },
    }),
    context: readDouyinHostedContext,
  },
  itemStageBudgetMs: 20000,
  requiresPrivateMessageAdapter: true,
  search: 'input[data-e2e="searchbar-input"]',
  searchEndpoint: '/aweme/v1/web/search/item/',
  commentButton: douyinCommentButton,
  async openComments(runtime: ChainRuntime, item: string) {
    const { page, signal } = runtime;
    await dismissDouyinGuide(runtime, item);
    const deadline = performance.now() + Math.max(0, Math.min(8000, runtime.remaining() - 4500));
    let observation: {
      active_players: number;
      buttons: number;
      lists: number;
      tabs: number;
      entry?: 'icon' | 'tab';
    };
    let scope: 'active-player' | 'page' | 'ambiguous';
    do {
      signal.throwIfAborted();
      await runtime.check();
      if (!permittedPlatformUrl('douyin', page.url()) || base.item(page.url()) !== item)
        throw new Error('PLATFORM_SOURCE_INVALID');
      const active = page.locator('[data-e2e="feed-active-video"]').filter({ visible: true });
      const count = await active.count();
      scope = count === 1 ? 'active-player' : count > 1 ? 'ambiguous' : 'page';
      // Background players can expose visible comment buttons too. Never pick
      // the first page-wide match or toggle a comment panel that is already open.
      const root = count === 1 ? active : page;
      // The panel can be a sibling of the active player. Its presence only
      // prevents toggling; it never authorizes comments without a matching response.
      const lists = page.locator('[data-e2e="comment-list"]').filter({ visible: true });
      const candidates = root.locator(runtime.release?.selectors.commentButton ?? base.commentButton).filter({ visible: true });
      const buttons = runtime.release
        ? candidates.and(root.locator('[data-e2e="feed-comment-icon"], [data-e2e="comment-icon"], [aria-label="评论"]'))
        : candidates;
      // Image works may expose a sibling recommendations/comments tab strip
      // instead of either legacy icon. Match the complete count-bearing label.
      const tabs = douyinCommentTabs(page);
      observation = {
        active_players: count,
        buttons: await buttons.count(),
        lists: await lists.count(),
        tabs: await tabs.count(),
      };
      if (scope === 'ambiguous' || observation.lists > 1) {
        runtime.observeComments?.({ phase: 'panel-unavailable', scope, ...observation });
        throw new Error('PLATFORM_SELECTOR_AMBIGUOUS');
      }
      if (observation.lists === 1 || (await douyinEmptyCommentPanel(runtime, item))) {
        runtime.observeComments?.({ phase: 'panel-ready', scope, ...observation });
        return false;
      }
      if (observation.buttons > 1) throw new Error('PLATFORM_SELECTOR_AMBIGUOUS');
      const useTab = observation.buttons === 0 && douyinGuideWork(page.url(), item);
      observation.entry = useTab ? 'tab' : 'icon';
      if (useTab) scope = 'page';
      const entry = useTab ? tabs : buttons;
      const entries = await entry.count();
      if (entries > 1) throw new Error('PLATFORM_SELECTOR_AMBIGUOUS');
      if (observation.lists === 0 && entries === 1 && runtime.remaining() > 4500) {
        const tabSelected = () => douyinCommentTabSelected(entry);
        if (useTab && (await tabSelected())) break;
        try {
          // An actionability probe has no click side effect. Handle a guide that
          // mounted after openItem without retrying a real comment-panel toggle.
          await entry.click({
            trial: true,
            timeout: Math.max(1, Math.min(700, runtime.remaining() - 4500)),
          });
        } catch (error) {
          if (!(error instanceof Error) || error.name !== 'TimeoutError') throw error;
          await dismissDouyinGuide(runtime, item);
        }
        await runtime.check();
        if (!permittedPlatformUrl('douyin', page.url()) || base.item(page.url()) !== item)
          throw new Error('PLATFORM_SOURCE_INVALID');
        // The page may finish mounting the default-open panel during the safety check.
        const currentLists = await lists.count();
        if ((await active.count()) > 1 || currentLists > 1)
          throw new Error('PLATFORM_SELECTOR_AMBIGUOUS');
        if (currentLists === 1 || (await douyinEmptyCommentPanel(runtime, item))) {
          runtime.observeComments?.({
            phase: 'panel-ready',
            scope,
            ...observation,
            lists: currentLists,
          });
          return false;
        }
        const currentEntries = await entry.count();
        if (currentEntries > 1) throw new Error('PLATFORM_SELECTOR_AMBIGUOUS');
        // Hydration can replace the legacy icon with the final tab layout.
        // The trial has no side effect, so resolve the new layout before clicking.
        if (currentEntries === 0 || (useTab && (await buttons.count()) !== 0)) {
          await delay(100, undefined, { signal });
          continue;
        }
        if (useTab && !douyinGuideWork(page.url(), item))
          throw new Error('PLATFORM_SOURCE_INVALID');
        if (useTab && (await tabSelected())) break;
        signal.throwIfAborted();
        try {
          await entry.click({ timeout: Math.max(1, Math.min(1500, runtime.remaining() - 4500)) });
        } catch (error) {
          if (!(error instanceof Error) || error.name !== 'TimeoutError') throw error;
          await runtime.check();
          signal.throwIfAborted();
          // A click may take effect before its navigation/action wait times out.
          // Observe its result once; never toggle the panel a second time.
          const current = page.locator('[data-e2e="feed-active-video"]').filter({ visible: true });
          const confirmed =
            runtime.remaining() > 4500 &&
            permittedPlatformUrl('douyin', page.url()) &&
            base.item(page.url()) === item &&
            (!useTab || douyinGuideWork(page.url(), item)) &&
            (await current.count()) <= 1 &&
            ((await lists.count()) === 1 || (await douyinEmptyCommentPanel(runtime, item)));
          recordActionTimeout('comments-open', confirmed, error);
          if (!confirmed) throw error;
        }
        runtime.observeComments?.({ phase: 'panel-clicked', scope, ...observation });
        return true;
      }
      if (performance.now() >= deadline || runtime.remaining() <= 4500) break;
      await delay(Math.min(100, Math.max(1, deadline - performance.now())), undefined, { signal });
    } while (performance.now() < deadline);
    runtime.observeComments?.({ phase: 'panel-unavailable', scope, ...observation });
    return false;
  },
  comments: ['/aweme/v1/web/comment/list/', '/aweme/v1/web/comment/list/reply/'],
  item: (value) => {
    const u = new URL(value);
    return id(u.pathname.match(/^\/(?:video|note)\/(\d+)/)?.[1], u.searchParams.get('modal_id'));
  },
  canonicalItem: (item) => `https://www.douyin.com/video/${item}`,
  async openItem(runtime, url, item) {
    runtime.signal.throwIfAborted();
    const previous = runtime.page.url();
    // A profile has one owner page. Card links may open a second tab, which
    // cannot be adopted without weakening that ownership boundary.
    let navigationTimeout: Error | undefined;
    try {
      await runtime.page.goto(url, { waitUntil: 'domcontentloaded', timeout: 8000 });
    } catch (error) {
      if (!(error instanceof Error) || error.name !== 'TimeoutError') throw error;
      navigationTimeout = error;
    }
    await runtime.check();
    runtime.signal.throwIfAborted();
    if (navigationTimeout) {
      // Navigation may commit before its document wait expires. Continue on
      // this owned page only after observing the exact newly selected work.
      const confirmed =
        runtime.remaining() > 2000 &&
        !runtime.page.isClosed() &&
        base.item(previous) !== item &&
        permittedPlatformUrl('douyin', runtime.page.url()) &&
        base.item(runtime.page.url()) === item;
      recordActionTimeout('item-open', confirmed, navigationTimeout);
      if (!confirmed) throw navigationTimeout;
    }
    if (
      !permittedPlatformUrl('douyin', runtime.page.url()) ||
      base.item(runtime.page.url()) !== item
    )
      throw new Error('PLATFORM_SOURCE_INVALID');
    await dismissDouyinGuide(runtime, item, 800);
    return async () => {
      runtime.signal.throwIfAborted();
      const opened = runtime.page.url();
      let restoreTimeout: Error | undefined;
      try {
        await runtime.page.goto(previous, { waitUntil: 'domcontentloaded', timeout: 8000 });
      } catch (error) {
        if (!(error instanceof Error) || error.name !== 'TimeoutError') throw error;
        restoreTimeout = error;
      }
      await runtime.check();
      runtime.signal.throwIfAborted();
      const restored =
        permittedPlatformUrl('douyin', runtime.page.url()) && runtime.page.url() === previous;
      if (restoreTimeout) {
        const confirmed =
          runtime.remaining() > 2000 && !runtime.page.isClosed() && opened !== previous && restored;
        recordActionTimeout('item-restore', confirmed, restoreTimeout);
        if (!confirmed) throw restoreTimeout;
      }
      if (!restored) throw new Error('PLATFORM_SOURCE_INVALID');
    };
  },
  parse: parseDouyinComments,
  liveRows: '[data-e2e="chat-message"][data-message-id], [data-msg-id]',
  liveText: '[data-e2e="chat-message-text"], .webcast-chatroom___content-with-emoji-text',
  liveUser: 'a[href*="/user/"]',
  liveIdAttributes: ['data-message-id', 'data-msg-id'],
  liveEndpoints: ['/webcast/im/fetch/'],
  parseLive: parseDouyinLive,
  room: (value) => {
    const u = new URL(value);
    return u.hostname === 'live.douyin.com' ? id(u.pathname.split('/').filter(Boolean)[0]) : null;
  },
  replyRow: douyinCommentRows,
  replyList: '[data-e2e="comment-list"]',
  resolveReplyControl: douyinReplyControl,
  replyControl: '[data-e2e="comment-reply"], [data-e2e="comment-reply-btn"]',
  replyInput:
    '[data-e2e="comment-input"] [contenteditable="true"], [data-e2e="comment-input"][contenteditable="true"], #merge-all-comment-container .comment-input-container [contenteditable="true"], .comment-input-inner-container .richtext-container .public-DraftEditor-content[role="combobox"][contenteditable="true"]',
  // The reference flow submits the focused reply editor with one Enter keypress.
  replySend: '',
  publishEndpoint: '/aweme/v1/web/comment/publish/',
  dmButton: 'div#user_detail_element button:has-text("私信")',
  dmInput: 'div[data-e2e="msg-input"] [contenteditable="true"]',
  dmSend: '',
  dmEndpoint: '/v1/message/send',
  profileId: (value) => {
    const u = new URL(value);
    return u.origin === 'https://www.douyin.com'
      ? id(u.pathname.match(/^\/user\/([^/]+)$/)?.[1])
      : null;
  },
  accepted: (body, kind) => {
    const b = obj(body);
    return kind === 'comment' && b.status_code === 0 ? id(obj(b.comment).cid) || null : null;
  },
};
/** Search, peer and live are separate business routes; shared actions do not select a route. */
export const douyinKeyword: ChainDefinition = {
  observeList: observeDouyinList,
  observeCommentWait: true,
  submitSearch: submitDouyinSearch,
  observeSearchResults: observeRecentDouyinResults,
  ...base,
  id: 'douyin.keyword',
  mode: 'keyword',
  // Hidden layouts from another search tab must never be consumed.
  cards:
    '#search-result-container :is(a[href*="/video/"], a[href*="/note/"], a[href*="modal_id="], #waterFallScrollContainer div[id^="waterfall_item_"]):visible',
  async cardSource(card) {
    const waterfall = await card.getAttribute('id');
    if (waterfall?.startsWith('waterfall_item_')) {
      const item = waterfall.match(/^waterfall_item_(\d{1,32})$/)?.[1];
      return item ? base.canonicalItem(item) : null;
    }
    const links = await card.evaluate((element) =>
      (element.matches('a[href]') ? [element] : [...element.querySelectorAll('a[href]')]).map(
        (anchor) => (anchor as HTMLAnchorElement).href,
      ),
    );
    return links.find((url) => permittedPlatformUrl('douyin', url) && base.item(url)) ?? null;
  },
  async openItem(runtime, _url, item, card) {
    const { page } = runtime;
    const previous = page.url();
    const input = page.locator(runtime.release?.selectors.search ?? base.search);
    const query = await input.inputValue({ timeout: 2000 });
    await runtime.check();
    runtime.signal.throwIfAborted();
    // Match the reference: activate the search result in its existing document.
    // Navigating to its extracted URL loses the profile's search overlay.
    try {
      const waterfall = page.locator(
        `#search-result-container #waterFallScrollContainer [id="waterfall_item_${item}"]:visible`,
      );
      const row = card.locator('xpath=ancestor::li[ancestor::*[@id="search-result-container"]][1]');
      const waterfallCount = await waterfall.count();
      if (waterfallCount > 1) throw new Error('PLATFORM_SELECTOR_AMBIGUOUS');
      const target = waterfallCount === 1 ? waterfall : (await row.count()) === 1 ? row : card;
      runtime.signal.throwIfAborted();
      await target.click({ timeout: Math.max(1, Math.min(4000, runtime.remaining() - 2000)) });
    } catch (error) {
      if (!(error instanceof Error) || error.name !== 'TimeoutError') throw error;
      await runtime.check();
      runtime.signal.throwIfAborted();
      const confirmed =
        runtime.remaining() > 2000 &&
        base.item(previous) !== item &&
        permittedPlatformUrl('douyin', page.url()) &&
        base.item(page.url()) === item;
      recordActionTimeout('item-open', confirmed, error);
      if (!confirmed) throw new Error('PLATFORM_ITEM_OPEN_TIMEOUT', { cause: error });
    }
    try {
      await page.waitForURL(
        (opened) => permittedPlatformUrl('douyin', opened.href) && base.item(opened.href) === item,
        // Opening the viewer updates history in the same document. The comment
        // panel has its own readiness check; a new document load isn't required.
        { waitUntil: 'commit', timeout: Math.max(1, Math.min(10000, runtime.remaining() - 2000)) },
      );
    } catch (error) {
      if (!(error instanceof Error) || error.name !== 'TimeoutError') throw error;
      await runtime.check();
      runtime.signal.throwIfAborted();
      recordActionTimeout('item-open', false, error);
      throw new Error('PLATFORM_ITEM_OPEN_TIMEOUT', { cause: error });
    }
    await runtime.check();
    await dismissDouyinGuide(runtime, item, 800);
    return async () => {
      await runtime.check();
      runtime.signal.throwIfAborted();
      // Only close the site's viewer. Never go back or reload the search URL:
      // both can trigger verification or discard the original result context.
      await page.keyboard.press('Escape');
      try {
        await page.waitForURL(previous, {
          waitUntil: 'commit',
          timeout: Math.max(1, Math.min(10000, runtime.remaining() - 2000)),
        });
        await input.waitFor({ state: 'visible', timeout: 2000 });
        await page.locator('#search-result-container:visible').first().waitFor({
          state: 'visible',
          timeout: 2000,
        });
      } catch (error) {
        if (!(error instanceof Error) || error.name !== 'TimeoutError') throw error;
        await runtime.check();
        runtime.signal.throwIfAborted();
        recordActionTimeout('item-restore', false, error);
        throw new Error('PLATFORM_ITEM_RESTORE_TIMEOUT', { cause: error });
      }
      await runtime.check();
      runtime.signal.throwIfAborted();
      if (!permittedPlatformUrl('douyin', page.url())) throw new Error('PLATFORM_SOURCE_INVALID');
      const results = page.locator('#search-result-container:visible');
      if (
        page.url() !== previous ||
        (await input.count()) !== 1 ||
        (await input.inputValue({ timeout: 2000 })) !== query ||
        (await results.count()) !== 1
      )
        throw new Error('PLATFORM_SEARCH_CONTEXT_MISMATCH');
    };
  },
};
export const douyinPeer: ChainDefinition = {
  resolveEntry: resolveDouyinPeerEntry,
  validatePeerEntry: douyinPeerEntry,
  ...base,
  id: 'douyin.peer',
  mode: 'peer',
  observePeerWorks: observeDouyinProfileWorks,
  observeCommentWait: true,
  cards: '[data-e2e="user-post-list"] li',
};
export const douyinLive: ChainDefinition = {
  renderedLive: readDouyinLiveMessages,
  normalizeLiveEntry: (url) => {
    if (url.hostname === 'live.douyin.com')
      for (const key of ['enter_from_merge', 'enter_method', 'action_type', 'from'])
        url.searchParams.delete(key);
  },
  ...base,
  id: 'douyin.live',
  mode: 'live',
  cards: '',
};
