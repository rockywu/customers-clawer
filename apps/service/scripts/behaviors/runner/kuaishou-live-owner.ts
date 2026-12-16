import type { Page } from 'playwright';
import { object, identifier } from 'playwright-tools/runtime';
import { readRecoveryBody } from 'playwright-tools/runtime';

const id = (value: unknown): string =>
  identifier(value) ||
  (typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? String(value) : '');

/** Compare explicit account identifiers across the two authenticated self endpoints.
 * Neither a matching nickname nor sharing a persistent browser proves ownership. */
export function matchedLiveOwner(body: unknown, webEid: string, webUserId: string): string | null {
  const envelope = object(body);
  if (
    envelope.result !== 1 ||
    envelope.success === false ||
    (envelope.code !== undefined && envelope.code !== 0)
  )
    return null;
  const owner = object(envelope.ownerInfo ?? object(envelope.data).ownerInfo);
  const live = id(owner.id);
  if (!live || owner.guest || owner.isGuest || owner.is_guest || !webEid || !webUserId) return null;
  const eid = id(owner.eid);
  const user = id(owner.userId ?? owner.user_id);
  if (
    (owner.eid !== undefined && eid !== webEid) ||
    ((owner.userId !== undefined || owner.user_id !== undefined) && user !== webUserId)
  )
    return null;
  return eid === webEid || user === webUserId || live === webUserId ? live : null;
}

/** Observe only the live site's own request during guarded navigation in the
 * same profile. An unavailable live mapping leaves Web-only tasks usable. */
export async function observeLiveOwner(
  page: Page,
  webEid: string,
  webUserId: string,
  check: () => Promise<void>,
): Promise<string | null> {
  await check();
  const origin = 'https://live.kuaishou.com';
  const before = new WeakSet<import('playwright').Request>();
  const started = (req: import('playwright').Request) => {
    before.add(req);
  };
  page.on('request', started);
  const result = page.waitForResponse(
    (res) => {
      const req = res.request(),
        url = new URL(res.url());
      if (
        url.origin !== origin ||
        url.pathname !== '/live_api/baseuser/userinfo' ||
        url.search ||
        res.status() !== 200 ||
        res.fromServiceWorker() ||
        req.redirectedFrom() ||
        !before.has(req) ||
        !['fetch', 'xhr'].includes(req.resourceType()) ||
        req.frame() !== page.mainFrame() ||
        new URL(page.url()).origin !== origin
      )
        return false;
      const data = req.postData()?.trim();
      return !data || data === '{}';
    },
    { timeout: 6000 },
  );
  void result.catch(() => {});
  try {
    await page.goto(origin + '/', { waitUntil: 'domcontentloaded', timeout: 6000 });
    const res = await result;
    const data = await readRecoveryBody(res, 65536, 1500);
    await check();
    if (new URL(page.url()).origin !== origin || data.result !== 'json') return null;
    return matchedLiveOwner(data.value, webEid, webUserId);
  } catch (error) {
    await check();
    // Refuse a missing/failed second-domain proof without revoking the web identity.
    if (
      !page.isClosed() &&
      error instanceof Error &&
      (error.name === 'TimeoutError' || error.message.startsWith('page.goto: net::ERR_'))
    )
      return null;
    throw error;
  } finally {
    page.off('request', started);
  }
}
