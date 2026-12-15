import { published } from 'playwright-tools/runtime';

const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/** One documented envelope, shared by native responses and the bounded fallback. */
export function parseDouyinWorkDetail(body: unknown, item: string) {
  const fail = (reason: string, code = 'PLATFORM_RESPONSE_READ_FAILED') => ({
    ok: false as const,
    reason,
    code,
  });
  if (!object(body)) return fail('body-type');
  if (typeof body.status_code !== 'number') return fail('status-type');
  if (body.status_code !== 0) return fail('status-nonzero');
  if (!object(body.aweme_detail)) return fail('detail-type');
  const detail = body.aweme_detail;
  if (typeof detail.aweme_id !== 'string' || detail.aweme_id !== item)
    return fail('work', 'PLATFORM_SOURCE_INVALID');
  if (
    (detail.item_title != null && typeof detail.item_title !== 'string') ||
    (detail.desc != null && typeof detail.desc !== 'string') ||
    (detail.text_extra != null && !Array.isArray(detail.text_extra))
  )
    return fail('metadata-shape');
  const title = typeof detail.item_title === 'string' ? detail.item_title.trim() : '';
  const description = typeof detail.desc === 'string' ? detail.desc.trim() : '';
  const extras = Array.isArray(detail.text_extra) ? detail.text_extra : [];
  if (extras.length > 1000)
    return fail('metadata-capacity', 'AI_COMMENT_CONTEXT_CAPACITY_EXCEEDED');
  const topics: string[] = [];
  for (const extra of extras) {
    if (!object(extra) || extra.hashtag_name == null) continue;
    if (typeof extra.hashtag_name !== 'string') return fail('topic-shape');
    const name = extra.hashtag_name.trim();
    if (name) topics.push(name.startsWith('#') ? name : '#' + name);
  }
  if (
    title.length > 2000 ||
    description.length > 6000 ||
    topics.length > 50 ||
    topics.some((topic) => topic.length > 200)
  )
    return fail('metadata-capacity', 'AI_COMMENT_CONTEXT_CAPACITY_EXCEEDED');
  // Missing is distinct from a present but invalid original timestamp.
  const publishedAt = published(detail.create_time);
  if (detail.create_time != null && !publishedAt)
    return fail('publication', 'CONTENT_TIME_INELIGIBLE');
  return { ok: true as const, title, description, topics: [...new Set(topics)], publishedAt };
}

// This policy is for reading one work's metadata only, not for page navigation or writes.
export const douyinWorkDetailEndpoint = {
  path: '/aweme/v1/web/aweme/detail/',
  origins: ['https://www.douyin.com', 'https://www-hj.douyin.com'],
};

export function isDouyinWorkDetailUrl(value: string, item: string): boolean {
  try {
    const url = new URL(value);
    const items = url.searchParams.getAll('aweme_id');
    return (
      douyinWorkDetailEndpoint.origins.includes(url.origin) &&
      !url.username &&
      !url.password &&
      !url.hash &&
      url.pathname === douyinWorkDetailEndpoint.path &&
      items.length === 1 &&
      items[0] === item
    );
  } catch {
    return false;
  }
}

/** Original publication is immutable: missing/late responses cannot erase evidence. */
export function retainDouyinWorkDetail(
  previous: ReturnType<typeof parseDouyinWorkDetail> | undefined,
  next: ReturnType<typeof parseDouyinWorkDetail>,
): ReturnType<typeof parseDouyinWorkDetail> | undefined {
  if (previous && !previous.ok) return previous;
  if (!next.ok)
    return ['CONTENT_TIME_INELIGIBLE', 'PLATFORM_SOURCE_INVALID'].includes(next.code)
      ? next
      : previous;
  if (previous?.publishedAt && next.publishedAt && previous.publishedAt !== next.publishedAt)
    return { ok: false, reason: 'publication-conflict', code: 'CONTENT_TIME_INELIGIBLE' };
  return {
    ...next,
    title: next.title || previous?.title || '',
    description: next.description || previous?.description || '',
    topics: next.topics.length ? next.topics : (previous?.topics ?? []),
    publishedAt: previous?.publishedAt ?? next.publishedAt,
  };
}
