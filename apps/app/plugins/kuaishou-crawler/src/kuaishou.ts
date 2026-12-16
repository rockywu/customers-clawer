import { hostedComments } from 'playwright-tools/runtime';
import {
  bounded,
  identifier,
  object as obj,
  published,
  string as str,
  type Candidate,
  type ChainDefinition,
} from 'playwright-tools/runtime';
import {
  activeSlide,
  canonicalVideo,
  commentList,
  commentRequestCursor,
  commentRequestItem,
  commentResponseCursor,
  detailItem,
  keywordVideoContext,
  openUnlinkedKeywordCard,
} from './keyword-player.js';
// A rounded JSON number cannot be used to identify a person or comment.
const id = (...values: unknown[]): string =>
  identifier(
    ...values.map((value) =>
      typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? String(value) : value,
    ),
  );
function user(value: unknown, fallback: unknown = '') {
  const u = obj(value),
    subject = id(u.user_id, u.userId, u.principalId, fallback);
  return {
    subject,
    name: str(u.user_name, u.userName, u.nickname, u.name),
    profile: `https://www.kuaishou.com/profile/${subject}`,
    subjectKind: 'user_id' as const,
    ...(str(u.headurl, u.avatar) ? { avatar: str(u.headurl, u.avatar) } : {}),
  };
}
export function parseKuaishouComments(body: unknown, item: string): Candidate[] {
  const b = obj(body),
    d = obj(b.data),
    rows = b.rootCommentsV2 ?? d.rootCommentsV2 ?? b.rootComments ?? d.rootComments ?? b.comments;
  if (!Array.isArray(rows)) return [];
  const out: Candidate[] = [];
  const add = (value: unknown, root: string | null) => {
    const c = obj(value),
      u = user(c.author ?? c.user, c.authorId ?? c.author_id),
      itemId = id(c.photoId, c.photo_id) || item;
    const name = u.name || str(c.authorName, c.author_name);
    const cid = id(c.commentId, c.comment_id, c.id);
    if (u.subject && itemId === item)
      out.push({
        ...u,
        name,
        id: cid,
        item: itemId,
        text: str(c.content),
        parent: id(c.replyToCommentId, c.parentCommentId) || root,
        root,
        published: published(c.timestamp),
      });
    return cid;
  };
  for (const row of rows) {
    const root = add(row, null),
      children = obj(row).subComments ?? obj(row).subCommentsV2;
    if (Array.isArray(children)) for (const child of children) add(child, root || null);
  }
  return bounded(out);
}
export function parseKuaishouLive(body: unknown, room: string): Candidate[] {
  const b = obj(body),
    p = obj(b.payload),
    rows = p.commentFeeds ?? b.commentFeeds;
  if ((b.type !== undefined && b.type !== 'SC_FEED_PUSH') || !Array.isArray(rows)) return [];
  return bounded(
    rows.flatMap((value) => {
      const c = obj(value),
        u = user(c.user),
        uid = id(obj(c.user).principalId),
        message = id(c.id, c.commentId);
      if (!message || !uid) return [];
      return [
        {
          ...u,
          subject: uid,
          subjectKind: 'principal_id' as const,
          profile: `https://live.kuaishou.com/profile/${uid}`,
          id: message,
          item: room,
          text: str(c.content),
          parent: null,
          root: null,
          published: published(c.time),
        },
      ];
    }),
  );
}
const hostedOptions = {
  endpoint: '/rest/v/photo/comment/list',
  cursor: 'pcursor',
  first: '',
  title: '.short-video-info .title',
  description: '.short-video-info .caption',
  topics: '.short-video-info a[href*="tag"]',
  list: commentList,
  item: detailItem,
} as const;
const base: Omit<ChainDefinition, 'id' | 'mode' | 'cards'> = {
  platform: 'kuaishou',
  hostedComments: hostedComments(hostedOptions),
  subjectKind: 'user_id',
  requestHosts: ['www.kuaishou.com'],
  commentList: (envelope, data) =>
    envelope.rootCommentsV2 ??
    data.rootCommentsV2 ??
    envelope.rootComments ??
    data.rootComments ??
    envelope.comments,
  acceptCommentEnvelope: (envelope) => envelope.result === undefined || envelope.result === 1,
  observeCommentWait: true,
  search: 'input[placeholder="搜索你感兴趣的内容"].input',
  searchEndpoint: '/rest/v/search/feed',
  commentButton: '.photo-btns .commentPanel',
  comments: ['/rest/v/photo/comment/list', '/rest/v/photo/comment/sublist'],
  item: (value) => id(new URL(value).pathname.match(/^\/short-video\/([A-Za-z0-9_-]+)/)?.[1]),
  canonicalItem: (item) => `https://www.kuaishou.com/short-video/${item}`,
  // The rendered card can be a clickable div with no anchor. Never pair cards
  // and feed responses by index: virtualised lists can reorder during a click.
  cardSource: async (card) => {
    const inspection = await card.evaluate((element) => {
      const ids = new Set<string>();
      let linkCount = 0;
      const add = (value: unknown) => {
        if (typeof value === 'string' && /^[A-Za-z0-9_-]{1,256}$/.test(value)) ids.add(value);
      };
      for (const link of element.querySelectorAll<HTMLAnchorElement>('a[href]')) {
        linkCount++;
        const url = new URL(link.href);
        if (url.origin === 'https://www.kuaishou.com' && !url.username && !url.password) {
          add(url.pathname.match(/^\/short-video\/([A-Za-z0-9_-]+)\/?$/)?.[1]);
        }
      }
      const linkCandidates = ids.size;
      const dataPhoto = element.getAttribute('data-photo-id');
      add(dataPhoto);
      const own = element as Element & {
        __vue__?: { $el?: Element; $props?: Record<string, unknown> };
        __vueParentComponent?: { vnode?: { el?: Element }; props?: Record<string, unknown> };
      };
      const props =
        own.__vue__?.$el === element
          ? own.__vue__.$props
          : own.__vueParentComponent?.vnode?.el === element
            ? own.__vueParentComponent.props
            : null;
      const propShape: Record<string, boolean> = {};
      if (props) {
        propShape.photo_id_present = props.photoId !== undefined;
        add(props.photoId);
        for (const key of ['photo', 'feed', 'photoInfo', 'video']) {
          const value = props[key] as { photoId?: unknown; id?: unknown } | null;
          propShape[key + '_present'] = value !== undefined && value !== null;
          propShape[key + '_photo_id_present'] = value?.photoId !== undefined;
          propShape[key + '_id_present'] = value?.id !== undefined;
          add(value?.photoId ?? value?.id);
        }
      }
      // Inspect only this card's bounded descendants. These observations never
      // authorize a work: a matching field name alone does not prove its meaning.
      const descendantShape: Record<string, number | boolean | string> = {};
      if (ids.size !== 1) {
        const descendants = element.querySelectorAll('*');
        const limit = 200;
        const descendantIds = new Set<string>();
        const descendantDataIds = new Set<string>();
        const descendantPropsIds = new Set<string>();
        const addDescendant = (value: unknown, source: Set<string>) => {
          if (typeof value === 'string' && /^[A-Za-z0-9_-]{1,256}$/.test(value)) {
            descendantIds.add(value);
            source.add(value);
          }
        };
        const increment = (key: string) => {
          descendantShape[key] = Number(descendantShape[key] ?? 0) + 1;
        };
        descendantShape.card_tag = ['DIV', 'A', 'ARTICLE', 'LI', 'SECTION'].includes(
          element.tagName,
        )
          ? element.tagName.toLowerCase()
          : 'other';
        descendantShape.card_anchor = element.matches('a[href]');
        descendantShape.descendant_count = Math.min(descendants.length, 1000);
        descendantShape.descendant_inspected = Math.min(descendants.length, limit);
        descendantShape.descendant_truncated = descendants.length > limit;
        for (const key of [
          'data_photo_present',
          'vue2_present',
          'vue2_owned',
          'vue2_owned_visible',
          'vue3_present',
          'vue3_owned',
          'vue3_owned_visible',
          'props_present',
          'photo_id_present',
        ])
          descendantShape['descendant_' + key] = 0;
        for (const key of ['photo', 'feed', 'photoInfo', 'video']) {
          descendantShape['descendant_' + key + '_present'] = 0;
          descendantShape['descendant_' + key + '_photo_id_present'] = 0;
          descendantShape['descendant_' + key + '_id_present'] = 0;
        }
        for (let index = 0; index < Math.min(descendants.length, limit); index++) {
          const descendant = descendants[index] as typeof own;
          const data = descendant.getAttribute('data-photo-id');
          if (data !== null) increment('descendant_data_photo_present');
          addDescendant(data, descendantDataIds);
          if (descendant.__vue__) increment('descendant_vue2_present');
          if (descendant.__vueParentComponent) increment('descendant_vue3_present');
          const vue2Owned = descendant.__vue__?.$el === descendant;
          const vue3Owned = descendant.__vueParentComponent?.vnode?.el === descendant;
          if (vue2Owned) increment('descendant_vue2_owned');
          if (vue3Owned) increment('descendant_vue3_owned');
          const visible =
            descendant.getClientRects().length > 0 &&
            getComputedStyle(descendant).visibility !== 'hidden';
          if (vue2Owned && visible) increment('descendant_vue2_owned_visible');
          if (vue3Owned && visible) increment('descendant_vue3_owned_visible');
          const descendantProps = vue2Owned
            ? descendant.__vue__?.$props
            : vue3Owned
              ? descendant.__vueParentComponent?.props
              : null;
          if (!descendantProps) continue;
          increment('descendant_props_present');
          if (descendantProps.photoId !== undefined) increment('descendant_photo_id_present');
          addDescendant(descendantProps.photoId, descendantPropsIds);
          for (const key of ['photo', 'feed', 'photoInfo', 'video']) {
            const value = descendantProps[key] as { photoId?: unknown; id?: unknown } | null;
            if (value !== undefined && value !== null) increment('descendant_' + key + '_present');
            if (value?.photoId !== undefined) increment('descendant_' + key + '_photo_id_present');
            if (value?.id !== undefined) increment('descendant_' + key + '_id_present');
            addDescendant(value?.photoId ?? value?.id, descendantPropsIds);
          }
        }
        descendantShape.descendant_candidate_count = Math.min(descendantIds.size, 1000);
        descendantShape.descendant_data_candidate_count = Math.min(descendantDataIds.size, 1000);
        descendantShape.descendant_props_candidate_count = Math.min(descendantPropsIds.size, 1000);
      }
      return {
        photo: ids.size === 1 ? [...ids][0] : null,
        diagnostic: {
          connected: element.isConnected,
          visible: element.getClientRects().length > 0,
          link_count: Math.min(linkCount, 1000),
          link_candidates: Math.min(linkCandidates, 1000),
          data_photo_present: dataPhoto !== null,
          vue2_present: !!own.__vue__,
          vue2_owned: own.__vue__?.$el === element,
          vue3_present: !!own.__vueParentComponent,
          vue3_owned: own.__vueParentComponent?.vnode?.el === element,
          props_present: !!props,
          ...propShape,
          ...descendantShape,
          candidate_count: Math.min(ids.size, 1000),
        },
      };
    });
    if (!inspection.photo)
      console.info(
        'PLATFORM_KUAISHOU_CARD_SOURCE_DIAGNOSTIC',
        JSON.stringify({ at: new Date().toISOString(), ...inspection.diagnostic }),
      );
    if (inspection.diagnostic.candidate_count > 1) throw new Error('PLATFORM_SOURCE_INVALID');
    return inspection.photo ? 'https://www.kuaishou.com/short-video/' + inspection.photo : null;
  },
  openItem: async (runtime, _url, _item, card) => {
    await runtime.check();
    await card.click({ timeout: 4000 });
    return async () => {
      const close = runtime.page
        .locator('.player-pop-mask .swiper-slide-active .close.circle-btn')
        .filter({ visible: true });
      await runtime.check();
      if ((await close.count()) === 1) await close.click({ timeout: 3000 });
      else await runtime.page.keyboard.press('Escape');
      await runtime.check();
    };
  },
  openComments: async (runtime) => {
    const buttons = runtime.page.locator('.photo-btns .commentPanel').filter({ visible: true });
    await buttons.first().waitFor({ state: 'visible', timeout: 4000 });
    await runtime.check();
    if ((await buttons.count()) !== 1) throw new Error('PLATFORM_SELECTOR_AMBIGUOUS');
    await buttons.click({ timeout: 2000 });
    return true;
  },
  parse: parseKuaishouComments,
  liveRows: '[data-comment-id], [data-feed-id]',
  liveText: '.comment-content, .content',
  liveUser: 'a[href*="/profile/"]',
  liveIdAttributes: ['data-comment-id', 'data-feed-id'],
  liveEndpoints: ['/live_api/'],
  // Read a decoded feed only when attached to its own rendered chat row.
  // The binary socket protocol and the reference's remote script are not needed.
  renderedLive: async (page, rows) =>
    page
      .locator(
        rows ?? '[data-comment-id], [data-feed-id], .chat-info, .chat-item, .comment-item, .chat-message',
      )
      .evaluateAll((elements) => {
        const messages: unknown[] = [];
        let rows = 0;
        for (const element of elements.slice(-200)) {
          if (!element.getClientRects().length || getComputedStyle(element).visibility === 'hidden')
            continue;
          rows++;
          const own = element as Element & {
            __vue__?: { $el?: Element; $props?: Record<string, unknown> };
            __vueParentComponent?: { vnode?: { el?: Element }; props?: Record<string, unknown> };
          };
          const props =
            own.__vue__?.$el === element
              ? own.__vue__.$props
              : own.__vueParentComponent?.vnode?.el === element
                ? own.__vueParentComponent.props
                : null;
          if (!props) continue;
          const text = element.textContent ?? '';
          const valid = (v: unknown): v is string =>
            typeof v === 'string' && /^[A-Za-z0-9_-]{1,256}$/.test(v);
          const found = new Map<string, unknown>();
          for (const raw of [props, props.feed, props.comment, props.message, props.item]) {
            if (!raw || typeof raw !== 'object') continue;
            const feed = raw as Record<string, unknown>;
            const user = feed.user as Record<string, unknown> | undefined;
            const message = feed.id ?? feed.commentId,
              subject = user?.principalId,
              name = user?.userName ?? user?.name,
              content = feed.content;
            if (
              !valid(message) ||
              !valid(subject) ||
              typeof name !== 'string' ||
              !name.trim() ||
              name.length > 200 ||
              typeof content !== 'string' ||
              !content.trim() ||
              content.length > 2000 ||
              !text.includes(name.trim()) ||
              !text.includes(content.trim())
            )
              continue;
            found.set(message + ':' + subject, {
              type: 'SC_FEED_PUSH',
              payload: {
                commentFeeds: [
                  { id: message, content, user: { principalId: subject, userName: name } },
                ],
              },
            });
          }
          if (found.size === 1) messages.push([...found.values()][0]);
        }
        return { rows, messages };
      }),
  parseLive: parseKuaishouLive,
  room: (value) => {
    const u = new URL(value);
    return u.hostname === 'live.kuaishou.com'
      ? id(u.pathname.match(/^\/u\/([^/]+)$/)?.[1], u.searchParams.get('liveStreamId'))
      : null;
  },
  replyRow: '.comment-root, .comment-list-item',
  replyControl: '.comment-item-reply, .reply-btn',
  replyInput: '.comment-input textarea, .comment-input [contenteditable="true"]',
  replySend: '.comment-input button:has-text("发送")',
  publishEndpoint: '/rest/v/photo/comment/add',
  dmButton: 'button:has-text("私信")',
  dmInput: '.message-input textarea, .message-input [contenteditable="true"]',
  dmSend: 'button:has-text("发送")',
  dmEndpoint: '/rest/v/im/message/send',
  profileId: (value) => {
    const u = new URL(value);
    return ['www.kuaishou.com', 'live.kuaishou.com'].includes(u.hostname)
      ? id(u.pathname.match(/^\/profile\/([^/]+)$/)?.[1])
      : null;
  },
  accepted: (body, kind) => {
    const b = obj(body),
      d = obj(b.data);
    return b.result === 1
      ? id(
          kind === 'comment' ? b.commentId : b.messageId,
          kind === 'comment' ? d.commentId : d.messageId,
        ) || null
      : null;
  },
};
export const kuaishouKeyword: ChainDefinition = {
  ...base,
  id: 'kuaishou.keyword',
  mode: 'keyword',
  cards: '.search-content .video-list .cards > .card-container',
  commentRequestItem,
  openUnlinkedItem: async (runtime, card, searchResponse) => {
    const opened = await openUnlinkedKeywordCard(runtime, card, searchResponse);
    const comments = hostedComments({
      ...hostedOptions,
      scope: activeSlide,
      scroll: opened.scrollComments,
      currentItem: async () => {
        await opened.check();
        return detailItem(opened.url);
      },
      canonicalItem: canonicalVideo,
    });
    return {
      ...opened,
      hostedComments: {
        ...comments,
        context: async (current, item, work) => {
          const video = await comments.context(current, item, work);
          if ('skipReason' in video) return video;
          // The pinned card was captured before the click; the player and comment
          // ownership checks above still run before its text can enter AI input.
          return keywordVideoContext(video, opened.url, opened.title);
        },
        cursor: (url, post) => commentRequestCursor(url, post) ?? '__invalid_cursor__',
        next: (envelope, data) => {
          const cursor = commentResponseCursor(envelope, data);
          return cursor === null ? null : { cursor, more: cursor !== 'no_more' && cursor !== '' };
        },
      },
    };
  },
};
export const kuaishouPeer: ChainDefinition = {
  ...base,
  id: 'kuaishou.peer',
  mode: 'peer',
  cards: '.profile-view .cards > .card-container',
};
export const kuaishouLive: ChainDefinition = {
  ...base,
  subjectKind: 'principal_id',
  liveProfileOrigin: 'https://live.kuaishou.com',
  id: 'kuaishou.live',
  mode: 'live',
  cards: '',
};
