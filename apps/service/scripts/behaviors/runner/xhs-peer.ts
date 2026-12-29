import { hostedComments } from 'playwright-tools/runtime';
import {
  bounded,
  identifier as id,
  object as obj,
  published,
  string as str,
  type Candidate,
  type ChainDefinition,
} from 'playwright-tools/runtime';
function user(value: unknown) {
  const u = obj(value),
    subject = id(u.user_id, u.userId);
  return {
    subject,
    name: str(u.nickname, u.nick_name, u.nickName),
    profile: `https://www.xiaohongshu.com/user/profile/${subject}`,
    subjectKind: 'user_id' as const,
    ...(str(u.image, u.avatar) ? { avatar: str(u.image, u.avatar) } : {}),
    ...(str(u.desc) ? { bio: str(u.desc).slice(0, 1000) } : {}),
  };
}
export function parseXhsComments(body: unknown, item: string): Candidate[] {
  const b = obj(body),
    rows = obj(b.data).comments ?? b.comments;
  if (!Array.isArray(rows)) return [];
  const out: Candidate[] = [];
  const add = (value: unknown, root: string | null) => {
    const c = obj(value),
      u = user(c.user_info),
      cid = id(c.id, c.comment_id),
      note = id(c.note_id) || item;
    if (u.subject && note === item)
      out.push({
        ...u,
        id: cid,
        item: note,
        text: str(c.content),
        parent: id(obj(c.target_comment).id, c.parent_comment_id) || root,
        root,
        published: published(c.create_time),
      });
    return cid;
  };
  for (const row of rows) {
    const root = add(row, null),
      sub = obj(row).sub_comments;
    if (Array.isArray(sub)) for (const child of sub) add(child, root || null);
  }
  return bounded(out);
}
/** Card routes differ between search and a peer's profile. Keep the navigation proof. */
export function xhsCardUrl(value: string): string | null {
  if (!URL.canParse(value)) return null;
  const url = new URL(value);
  if (url.origin !== 'https://www.xiaohongshu.com' || url.username || url.password || url.hash)
    return null;
  const note = url.pathname.match(
    /^\/(?:explore|discovery\/item|search_result|user\/profile\/[A-Za-z0-9_-]+)\/([A-Za-z0-9]+)\/?$/,
  )?.[1];
  if (!note) return null;
  url.pathname = '/explore/' + note;
  return url.href;
}
// Only peer collection is offered. Search, live and delivery require separate acceptance.
export const xhsPeer: ChainDefinition = {
  id: 'xhs.peer',
  mode: 'peer',
  cards: 'section.note-item a.cover, section.note-item a.mask',
  platform: 'xhs',
  subjectKind: 'user_id',
  requestHosts: ['www.xiaohongshu.com', 'edith.xiaohongshu.com'],
  commentList: (envelope, data) => data.comments ?? envelope.comments,
  hostedComments: hostedComments({
    endpoint: '/api/sns/web/v2/comment/page',
    cursor: 'cursor',
    first: '',
    title: '.note-detail-mask #detail-title',
    description: '.note-detail-mask #detail-desc',
    topics: '.note-detail-mask #detail-desc .tag',
    list: '.note-detail-mask .comments-container',
    item: (value) => {
      const u = xhsCardUrl(value);
      return u ? new URL(u).pathname.split('/').pop()! : null;
    },
  }),
  observeCommentWait: true,
  search: '#search-input',
  searchEndpoint: '/api/sns/web/v2/search/notes',
  searchPaths: ['/api/sns/web/v1/search/notes', '/api/sns/web/v2/search/notes'],
  // Notes show their comment list on open. Wait for it without clicking.
  commentButton: '.note-detail-mask .comments-container',
  openComments: async () => false,
  comments: ['/api/sns/web/v2/comment/page', '/api/sns/web/v2/comment/sub/page'],
  item: (value) =>
    id(new URL(value).pathname.match(/^\/(?:explore|discovery\/item)\/([A-Za-z0-9]+)/)?.[1]),
  canonicalItem: (item) => `https://www.xiaohongshu.com/explore/${item}`,
  cardSource: async (card) => xhsCardUrl(await card.evaluate((e) => (e as HTMLAnchorElement).href)),
  openItem: async (runtime, url, _item, card) => {
    await runtime.check();
    if ((await card.getAttribute('target')) === '_blank') {
      await runtime.page.goto(url, { waitUntil: 'domcontentloaded', timeout: 7500 });
      return async () => {
        await runtime.check();
        await runtime.page.goBack({ waitUntil: 'domcontentloaded', timeout: 7500 });
      };
    }
    await card.click({ timeout: 4000 });
    return async () => {
      await runtime.check();
      const close = runtime.page.locator('.note-detail-mask .close').filter({ visible: true });
      if ((await close.count()) === 1) await close.click({ timeout: 3000 });
      else await runtime.page.keyboard.press('Escape');
      await runtime.check();
    };
  },
  parse: parseXhsComments,
  liveRows: '', liveText: '', liveUser: '', liveIdAttributes: [], liveEndpoints: [],
  parseLive: () => [], room: () => null,
  replyRow: '', replyControl: '', replyInput: '', replySend: '', publishEndpoint: '',
  dmButton: '', dmInput: '', dmSend: '', dmEndpoint: '',
  profileId: (value) => {
    const u = new URL(value);
    return u.origin === 'https://www.xiaohongshu.com'
      ? id(u.pathname.match(/^\/user\/profile\/([^/]+)$/)?.[1])
      : null;
  },
  accepted: () => null,
};
