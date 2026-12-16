import type { AcquisitionPlatform } from './types.js';
import { permittedPlatformUrl } from './platform-url.js';

/** Use the same endpoint boundary for the single-submit guard and its receipt. */
export function matchesSendEndpoint(
  platform: AcquisitionPlatform,
  url: URL,
  endpoint: string,
): boolean {
  if (!permittedPlatformUrl(platform, url.href)) return false;
  if (url.pathname === endpoint) return true;
  // Douyin's web publisher also uses this exact path without the trailing slash.
  return (
    platform === 'douyin' &&
    endpoint === '/aweme/v1/web/comment/publish/' &&
    url.pathname === '/aweme/v1/web/comment/publish'
  );
}
