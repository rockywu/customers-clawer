import type { Page, Response } from 'playwright';
import type { AcquisitionPlatform } from 'playwright-tools/runtime';
import {
  identityFromSelfResponse,
  permittedPlatformUrl,
  type PlatformIdentity,
} from './identity.js';

type Cookie = { name: string; value: string; domain: string; expires: number };
type Observation = { identity: PlatformIdentity; webUserId?: string };
const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const text = (value: unknown, limit = 256): string | null =>
  typeof value === 'string' && value.trim() && value.length <= limit ? value : null;
function liveCookies(cookies: Cookie[], domain: string): Cookie[] {
  return cookies.filter(
    (c) =>
      (c.domain === domain || c.domain === `.${domain}` || c.domain.endsWith(`.${domain}`)) &&
      c.value &&
      (c.expires === -1 || c.expires * 1000 > Date.now()),
  );
}
export function kuaishouSelfIdentity(
  body: unknown,
  cookies: Cookie[],
  target: string | null,
): Observation | null {
  const root = record(body);
  if (root.result !== 1 || root.success === false || (root.code !== undefined && root.code !== 0))
    return null;
  const active = liveCookies(cookies, 'kuaishou.com');
  // The successful self endpoint is the authentication evidence. Current Web login does not
  // necessarily set web_st/web_ph cookies; userId still binds this response to the local account.
  const cookieId = active.find((c) => c.name === 'userId')?.value;
  if (target && target !== cookieId) return null;
  const data = record(root.data);
  const user = record(
    root.userProfile ?? data.userProfile ?? root.user ?? data.user ?? root.data ?? root,
  );
  const current = record(user.profile ?? user.user ?? user);
  const rawId = current.userId ?? current.user_id ?? current.id;
  const internalId =
    text(rawId) ?? (Number.isSafeInteger(rawId) && Number(rawId) > 0 ? String(rawId) : null);
  if (!cookieId || !internalId || cookieId !== internalId) return null;
  // eid is the Web account identity used by both references; never infer a live-room identity.
  const id = text(current.eid);
  const name = text(current.userName ?? current.user_name ?? current.nickname, 200);
  if (!id || !name || current.guest || current.is_guest) return null;
  return {
    identity: { web_id: id, display_name: name, live_id: null, verified_same_owner: null },
    webUserId: internalId,
  };
}

/** Runs only on the actual Douyin self page. Return account fields, never storage/cookie contents. */
export function readDouyinSelfPage(): unknown {
  if (location.origin !== 'https://www.douyin.com' || location.pathname !== '/user/self')
    return null;
  const pace = (globalThis as unknown as { __pace_f?: unknown[][] }).__pace_f;
  const raw = pace?.at(-1)?.[1];
  if (typeof raw !== 'string' || raw.length > 65536) return null;
  const pick = (entry: unknown) => {
    if (!entry || typeof entry !== 'object') return null;
    const user = (entry as { user?: { user?: unknown; info?: unknown } }).user;
    return user?.user ?? user?.info ?? null;
  };
  let user: unknown;
  try {
    const parsed: unknown = JSON.parse(raw.replace(/^\d+:/, '').replace(/\n+/g, ''));
    user = Array.isArray(parsed) ? parsed.flat(1).map(pick).find(Boolean) : pick(parsed);
  } catch {
    try {
      user = JSON.parse(decodeURIComponent(raw))?.app?.user?.info;
    } catch {
      return null;
    }
  }
  if (!user || typeof user !== 'object') return null;
  const value = user as Record<string, unknown>;
  if (value.guest || value.is_guest) return null;
  return {
    uid: value.uid ?? value.user_id,
    nickname: value.nickname,
    avatar: value.avatar ?? value.avatarUrl ?? value.avatar_url,
  };
}

/** Only current self responses and a current authenticated self page can confirm login. */
export class LocalPlatformLoginProbe {
  private diagnostic = {
    self_responses: 0,
    self_accepted: 0,
    self_rejected: 0,
    self_stale: 0,
    self_http_status: null as number | null,
    reads: 0,
    result: 'not-read' as
      | 'not-read'
      | 'reading'
      | 'closed'
      | 'outside-platform'
      | 'no-session'
      | 'no-identity'
      | 'observation-invalidated'
      | 'identity-ready',
    source: 'none' as 'none' | 'self-response' | 'self-page',
  };
  /** Classification and counters only; never return URLs, account fields or cookie values. */
  diagnostics() {
    return { ...this.diagnostic };
  }
  private observedSession?: string;
  private found: Observation | null = null;
  private revision = 0;
  private responseSequence = 0;
  private completedResponseSequence = 0;
  private closed = false;
  private loginOpened = false;
  private readonly onNavigation = (frame: ReturnType<Page['mainFrame']>) => {
    if (frame === this.page.mainFrame()) {
      this.revision++;
      this.found = null;
    }
  };
  private readonly onResponse = (response: Response) => {
    void this.capture(response).catch(() => {
      this.diagnostic.self_rejected++;
    });
  };
  constructor(
    private platform: AcquisitionPlatform,
    private page: Page,
    private check: () => void,
  ) {
    page.on('framenavigated', this.onNavigation);
    page.on('response', this.onResponse);
  }
  invalidate(): void {
    this.revision++;
    this.found = null;
    this.responseSequence = 0;
    this.completedResponseSequence = 0;
  }
  private async capture(response: Response): Promise<void> {
    const url = new URL(response.url());
    if (!permittedPlatformUrl(this.platform, url.href)) return;
    const isSelfEndpoint =
      this.platform === 'douyin'
        ? url.hostname === 'www.douyin.com' && url.pathname === '/aweme/v1/web/user/profile/self/'
        : this.platform === 'xhs'
          ? ['www.xiaohongshu.com', 'edith.xiaohongshu.com'].includes(url.hostname) &&
            ['/api/sns/web/v1/user/selfinfo', '/api/sns/web/v2/user/me'].includes(url.pathname)
          : url.hostname === 'www.kuaishou.com' && url.pathname === '/rest/v/profile/get';
    if (!isSelfEndpoint) return;
    this.diagnostic.self_responses++;
    this.diagnostic.self_http_status = response.status();
    const sequence = ++this.responseSequence;
    const revision = this.revision;
    this.found = null;
    if (response.status() !== 200 || Number(response.headers()['content-length'] ?? 0) > 65536) {
      this.diagnostic.self_rejected++;
      return;
    }
    const observedSession = this.platform === 'xhs' ? await this.xhsSession() : undefined;
    const bytes = await response.body();
    if (bytes.length > 65536) {
      this.diagnostic.self_rejected++;
      return;
    }
    const body: unknown = JSON.parse(bytes.toString('utf8'));
    let found: Observation | null = null;
    if (
      this.platform === 'kuaishou' &&
      url.hostname === 'www.kuaishou.com' &&
      url.pathname === '/rest/v/profile/get'
    ) {
      const pageUrl = new URL(this.page.url());
      if (
        pageUrl.origin !== 'https://www.kuaishou.com' ||
        !['/', '/new-reco'].includes(pageUrl.pathname)
      )
        return;
      const request = response.request();
      // Only the current top-level self request can establish the account identity.
      try {
        if (request.frame() !== this.page.mainFrame()) return;
      } catch {
        return;
      }
      const raw = request.postData();
      if (raw && raw.length > 8192) return;
      let fields: Record<string, unknown> = {};
      if (raw) {
        try {
          fields = record(JSON.parse(raw));
        } catch {
          fields = Object.fromEntries(new URLSearchParams(raw));
        }
      }
      const targets = ['userId', 'user_id', 'eid', 'principalId'].flatMap((key) =>
        [url.searchParams.get(key), fields[key]].filter((v) => v !== null && v !== undefined),
      );
      if (targets.some((v) => typeof v !== 'string') || new Set(targets).size > 1) return;
      found = kuaishouSelfIdentity(
        body,
        await this.page.context().cookies('https://www.kuaishou.com/'),
        (targets[0] as string) ?? null,
      );
    } else {
      const identity = identityFromSelfResponse(this.platform, url.href, body);
      if (identity && response.request().frame() === this.page.mainFrame()) found = { identity };
    }
    if (
      this.closed ||
      revision !== this.revision ||
      sequence !== this.responseSequence ||
      !permittedPlatformUrl(this.platform, this.page.url())
    ) {
      this.diagnostic.self_stale++;
      return;
    }
    this.check();
    this.observedSession = observedSession;
    this.found = found;
    this.completedResponseSequence = sequence;
    if (found) this.diagnostic.self_accepted++;
    else this.diagnostic.self_rejected++;
  }
  private async xhsSession() {
    const cookies = await this.page.context().cookies('https://www.xiaohongshu.com/');
    return liveCookies(cookies, 'xiaohongshu.com').find(c => c.name === 'web_session')?.value;
  }
  async read(): Promise<Observation | null> {
    this.diagnostic.reads++;
    this.diagnostic.result = 'reading';
    this.diagnostic.source = 'none';
    this.check();
    if (this.closed || this.page.isClosed()) {
      this.diagnostic.result = 'closed';
      return null;
    }
    if (!permittedPlatformUrl(this.platform, this.page.url())) {
      this.diagnostic.result = 'outside-platform';
      return null;
    }
    if (this.platform === 'douyin') {
      const revision = this.revision;
      // Trust-device choices belong to the person signing in.
      if (await this.page.locator('#trust-logout-dialog').isVisible()) return null;
      const cookies = liveCookies(
        await this.page.context().cookies('https://www.douyin.com/'),
        'douyin.com',
      );
      if (!cookies.some((c) => ['sessionid', 'sessionid_ss'].includes(c.name))) {
        this.diagnostic.result = 'no-session';
        return null;
      }
      const user = record(await this.page.evaluate(readDouyinSelfPage));
      this.check();
      const id = text(user.uid),
        name = text(user.nickname, 200);
      const observation =
        this.found ??
        (id && id !== '0' && name
          ? {
              identity: {
                web_id: id,
                display_name: name,
                live_id: null,
                verified_same_owner: null,
              },
            }
          : null);
      if (!observation) {
        this.diagnostic.result = 'no-identity';
        return null;
      }
      this.diagnostic.source = this.found ? 'self-response' : 'self-page';
      this.check();
      if (
        this.closed ||
        this.page.isClosed() ||
        revision !== this.revision ||
        this.completedResponseSequence !== this.responseSequence ||
        !permittedPlatformUrl(this.platform, this.page.url())
      ) {
        this.diagnostic.result = 'observation-invalidated';
        return null;
      }
      // Never reuse the old observation or
      // accept an unfinished, guest or failed replacement response.
      const current = this.responseSequence > 0 ? this.found : observation;
      if (!current) {
        this.diagnostic.result = 'observation-invalidated';
        return null;
      }
      if (this.responseSequence > 0) this.diagnostic.source = 'self-response';
      this.diagnostic.result = 'identity-ready';
      return current;
    }
    if (this.platform === 'xhs') {
      const session = await this.xhsSession();
      this.check();
      if (!session) {
        this.diagnostic.result = 'no-session';
        return null;
      }
      if (session !== this.observedSession || this.closed || this.completedResponseSequence !== this.responseSequence ||
          new URL(this.page.url()).origin !== 'https://www.xiaohongshu.com') {
        this.diagnostic.result = 'observation-invalidated';
        return null;
      }
    }
    if (this.found) {
      this.diagnostic.source = 'self-response';
      this.diagnostic.result = 'identity-ready';
      return this.found;
    }
    if (this.platform === 'kuaishou' && !this.loginOpened) {
      const button = this.page.locator(
        '#app div.login span.sidebar-login-button span.btn-main-box.btn-primary',
      );
      if (await button.isVisible()) {
        await button.click({ timeout: 1000 });
        this.loginOpened = true;
      }
    }
    this.diagnostic.result = 'no-identity';
    return null;
  }
  dispose(): void {
    this.closed = true;
    this.page.off('response', this.onResponse);
    this.page.off('framenavigated', this.onNavigation);
  }
}
