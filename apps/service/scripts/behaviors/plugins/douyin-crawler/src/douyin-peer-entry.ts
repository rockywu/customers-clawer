import { resolve4 } from 'node:dns/promises';
import { request } from 'node:https';
import { boundedOperation } from 'playwright-tools/runtime';
import type { ChainRuntime } from 'playwright-tools/runtime';

const invalid = () => new Error('PLATFORM_SOURCE_INVALID');
const identifier = /^[A-Za-z0-9_-]{1,256}$/;
const shareParameters = new Set([
  'sec_uid',
  'did',
  'iid',
  'with_sec_did',
  'u_code',
  '_d',
  'share_app_id',
  'share_link_id',
  'share_author_id',
  'timestamp',
  'from',
  'from_aid',
  'from_ssr',
  'previous_page',
  'previous_page_id',
  'enter_from',
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'modal_id',
  'from_tab_name',
  'vid',
]);

function hasUnsafeUrlCharacters(value: string): boolean {
  if (/[\s\\]/.test(value)) return true;
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code <= 31 || code === 127) return true;
  }
  return false;
}

/** Only this entry boundary accepts public share attribution; source URLs stay strict. */
export function douyinPeerUrl(value: string): { url: URL; canonical: string | null } {
  const address =
    /^https:\/\/(v\.douyin\.com|www\.douyin\.com|www\.iesdouyin\.com)(\/[^?#]*)?(?:\?[^#]*)?$/.exec(
      value,
    );
  if (
    value.length > 2048 ||
    hasUnsafeUrlCharacters(value) ||
    /%(?![A-Fa-f0-9]{2})/.test(value) ||
    !address
  )
    throw invalid();
  const url = new URL(value);
  if (url.username || url.password || url.port || url.hash || url.pathname !== (address[2] ?? '/'))
    throw invalid();
  const keys = [...url.searchParams.keys()];
  if (new Set(keys).size !== keys.length || keys.some((key) => !shareParameters.has(key)))
    throw invalid();
  if (url.hostname === 'v.douyin.com') {
    if (!/^\/[A-Za-z0-9_-]{1,128}\/?$/.test(url.pathname) || url.search) throw invalid();
    return { url, canonical: null };
  }
  const profile =
    url.hostname === 'www.douyin.com'
      ? url.pathname.match(/^\/user\/([A-Za-z0-9_-]{1,256})\/?$/)?.[1]
      : url.pathname.match(/^\/share\/user\/([A-Za-z0-9_-]{1,256})\/?$/)?.[1];
  if (!profile || !identifier.test(profile)) throw invalid();
  const queryProfile = url.searchParams.get('sec_uid');
  if (queryProfile !== null && queryProfile !== profile) throw invalid();
  // A browser can copy the owner's profile with a work viewer still open.
  // Retain that frozen input, but collect from the profile without the transient viewer.
  const modal = url.searchParams.get('modal_id');
  if (modal !== null && (url.hostname !== 'www.douyin.com' || !/^\d{1,32}$/.test(modal)))
    throw invalid();
  const video = url.searchParams.get('vid');
  if (video !== null && (url.hostname !== 'www.douyin.com' || !/^\d{1,32}$/.test(video)))
    throw invalid();
  const fromTab = url.searchParams.get('from_tab_name');
  if (
    fromTab !== null &&
    (url.hostname !== 'www.douyin.com' || !/^[A-Za-z0-9_-]{1,128}$/.test(fromTab))
  )
    throw invalid();
  return { url, canonical: `https://www.douyin.com/user/${profile}` };
}

/** Preserve the frozen input verbatim elsewhere; never use surrounding share text as a URL. */
export function douyinPeerEntry(value: string): ReturnType<typeof douyinPeerUrl> {
  if (!value.trim() || value.length > 2048) throw invalid();
  const links = value.match(/https?:\/\/[^\s<>"'“”‘’]+/g) ?? [];
  if (links.length !== 1) throw invalid();
  return douyinPeerUrl(links[0]!.replace(/[.,!?;:，。！？；：、）)\]】}>]+$/, ''));
}

function publicAddress(address: string): boolean {
  const parts = address.split('.').map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255))
    return false;
  const [a, b, c] = parts as [number, number, number, number];
  return !(
    a === 0 ||
    a === 10 ||
    a === 127 ||
    a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && (b === 168 || (b === 0 && (c === 0 || c === 2)) || (b === 88 && c === 99))) ||
    (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
    (a === 203 && b === 0 && c === 113)
  );
}

/** No browser cookies, response body, automatic redirects, proxy or second DNS lookup. */
async function redirectLocation(url: URL, signal: AbortSignal): Promise<string> {
  let addresses: string[];
  try {
    addresses = await boundedOperation(resolve4(url.hostname), 3000, 'NETWORK_DNS_TIMEOUT', signal);
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof Error && error.message === 'NETWORK_DNS_TIMEOUT') throw error;
    throw new Error('NETWORK_DNS_FAILURE', { cause: error });
  }
  signal.throwIfAborted();
  if (!addresses.length || addresses.some((address) => !publicAddress(address))) throw invalid();
  return new Promise<string>((resolve, reject) => {
    const req = request(
      {
        protocol: 'https:',
        hostname: addresses[0]!,
        servername: url.hostname,
        method: 'GET',
        path: url.pathname + url.search,
        headers: { Host: url.hostname, Accept: 'text/html' },
        agent: false,
        signal,
        maxHeaderSize: 16384,
      },
      (response) => {
        const location = response.headers.location;
        // Resolution only consumes bounded headers. Never download or parse share HTML.
        response.destroy();
        if (
          ![301, 302, 303, 307, 308].includes(response.statusCode ?? 0) ||
          !location ||
          location.length > 2048
        )
          reject(invalid());
        else resolve(location);
      },
    );
    req.once('error', reject);
    req.end();
  }).catch((error: unknown) => {
    signal.throwIfAborted();
    if (error instanceof Error && error.message === 'PLATFORM_SOURCE_INVALID') throw error;
    throw new Error('NETWORK_REQUEST_FAILURE', { cause: error });
  });
}

export async function resolveDouyinPeerEntry(
  value: string,
  runtime: ChainRuntime,
): Promise<string> {
  let current = douyinPeerEntry(value);
  if (current.canonical) return current.canonical;
  const budget = Math.floor(Math.min(10000, runtime.remaining() - 2000));
  if (budget <= 0) throw new Error('NETWORK_SHARE_TIMEOUT');
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), budget);
  const signal = AbortSignal.any([runtime.signal, timeout.signal]);
  const seen = new Set<string>();
  try {
    for (let hops = 0; hops < 5; hops++) {
      await boundedOperation(runtime.check(), budget, 'NETWORK_SHARE_TIMEOUT', signal);
      signal.throwIfAborted();
      if (seen.has(current.url.href)) throw invalid();
      seen.add(current.url.href);
      const location = await redirectLocation(current.url, signal);
      signal.throwIfAborted();
      // Resolve relatives, then validate every destination before any further request.
      if (hasUnsafeUrlCharacters(location)) throw invalid();
      current = douyinPeerUrl(
        location.startsWith('https:')
          ? location
          : location.startsWith('//')
            ? `https:${location}`
            : new URL(location, current.url).href,
      );
      if (current.canonical) return current.canonical;
    }
    throw invalid();
  } catch (error) {
    runtime.signal.throwIfAborted();
    if (timeout.signal.aborted) throw new Error('NETWORK_SHARE_TIMEOUT', { cause: error });
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
