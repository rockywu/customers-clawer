import { parseDouyinWorkDetail } from './work-detail-contract.js';

const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

export function isDouyinProfileWorksUrl(value: string, profile: string): boolean {
  try {
    const url = new URL(value);
    const profiles = url.searchParams.getAll('sec_user_id');
    return (
      url.origin === 'https://www.douyin.com' &&
      !url.username &&
      !url.password &&
      !url.hash &&
      url.pathname === '/aweme/v1/web/aweme/post/' &&
      profiles.length === 1 &&
      profiles[0] === profile
    );
  } catch {
    return false;
  }
}

/** Only the explicit native post-list contract; never search arbitrary nested objects. */
export function parseDouyinProfileWorks(body: unknown, profile: string) {
  if (!object(body) || body.status_code !== 0 || !Array.isArray(body.aweme_list)) return null;
  if (body.aweme_list.length > 1000) return null;
  const works = new Map<string, ReturnType<typeof parseDouyinWorkDetail>>();
  for (const row of body.aweme_list) {
    if (!object(row) || typeof row.aweme_id !== 'string' || !/^\d{1,32}$/.test(row.aweme_id))
      return null;
    const invalid = (reason: string, code = 'PLATFORM_SOURCE_INVALID') => ({
      ok: false as const,
      reason,
      code,
    });
    let detail: ReturnType<typeof parseDouyinWorkDetail>;
    if (works.has(row.aweme_id)) detail = invalid('duplicate-work');
    else if (!object(row.author) || row.author.sec_uid !== profile)
      detail = invalid('profile-author');
    else {
      detail = parseDouyinWorkDetail({ status_code: 0, aweme_detail: row }, row.aweme_id);
      // Unlike a detail response, a substitute list must positively supply original time.
      if (detail.ok && !detail.publishedAt)
        detail = invalid('publication-missing', 'PLATFORM_RESPONSE_READ_FAILED');
    }
    works.set(row.aweme_id, detail);
  }
  return works;
}
