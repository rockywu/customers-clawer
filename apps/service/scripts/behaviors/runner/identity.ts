import type { AcquisitionPlatform } from 'playwright-tools/runtime';
import { permittedPlatformUrl } from 'playwright-tools/runtime';
export { permittedPlatformUrl };

export const PLATFORM_AUTH_ADAPTER_VERSION = 'd3-auth-v1';

export const authorizationUrls: Record<AcquisitionPlatform, string> = {
  xhs: 'https://www.xiaohongshu.com/explore',
  douyin: 'https://www.douyin.com/user/self?from_tab_name=main',
  kuaishou: 'https://www.kuaishou.com/new-reco',
};
export interface PlatformIdentity {
  web_id: string;
  live_id: string | null;
  verified_same_owner: boolean | null;
  display_name: string;
}
function object(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}
function text(value: unknown, max: number): value is string {
  return (
    typeof value === 'string' && value.length > 0 && value.length <= max && value.trim().length > 0
  );
}
/** Only authenticated self responses qualify. A viewed profile, nickname or numeric ID never does. */
export function identityFromSelfResponse(
  platform: AcquisitionPlatform,
  value: string,
  body: unknown,
): PlatformIdentity | null {
  if (!permittedPlatformUrl(platform, value)) return null;
  const url = new URL(value),
    payload = object(body);
  if (!payload) return null;
  let id: unknown, name: unknown;
  if (
    platform === 'douyin' &&
    url.hostname === 'www.douyin.com' &&
    url.pathname === '/aweme/v1/web/user/profile/self/' &&
    payload.status_code === 0
  ) {
    const user = object(payload.user);
    if (user?.guest || user?.is_guest) return null;
    id = user?.uid;
    name = user?.nickname;
  } else if (
    platform === 'xhs' &&
    ['edith.xiaohongshu.com', 'www.xiaohongshu.com'].includes(url.hostname) &&
    ['/api/sns/web/v1/user/selfinfo', '/api/sns/web/v2/user/me'].includes(url.pathname) &&
    (payload.success === true ||
      (url.pathname === '/api/sns/web/v2/user/me' && payload.success !== false)) &&
    payload.code === 0
  ) {
    const user = object(payload.data);
    id = user?.user_id;
    name = user?.nickname;
    if (user?.guest || user?.is_guest) return null;
  }
  // Kuaishou requires an observed web/live ownership mapping; no invented equivalence.
  if (id === '0' || !text(id, 256) || !text(name, 200)) return null;
  return { web_id: id, live_id: null, verified_same_owner: null, display_name: name };
}
