import { setTimeout as delay } from 'node:timers/promises';
import type { Page } from 'playwright';
import type { AcquisitionPlatform, AcquisitionMode, Candidate, OpenVideoComments, SourcePath } from 'playwright-tools/runtime';
import { authorizationUrls, type PlatformIdentity } from './identity.js';
import { LocalPlatformLoginProbe } from './local-login.js';

import type { Settings, Decision } from './identify.js';
export type Host = {
  platform: AcquisitionPlatform;
  page: Page;
  signal: AbortSignal;
  report(stage: string, count?: number): void;
  commitIdentity(identity: PlatformIdentity, webUserId?: string): Promise<void>;
  task: {
    mode: AcquisitionMode;
    source: string;
    keywords: string[];
    target: number;
    perVideo: number;
    ai: Settings;
    channel: 'manual' | 'comment_reply' | 'private_message';
  } | null;
  manualStart?: boolean;
  openVideoComments?: OpenVideoComments;
  previousVerification(): boolean;
  check(): Promise<void>;
  startGuard(): void;
  observer(): {
    observe(): Promise<{ present: boolean; revision: number }>;
    state(): { present: boolean; revision: number };
    dispose(): Promise<void>;
  };
  remaining(): number;
  eligible(candidate: Candidate): boolean;
  recordTerm(term: string): void;
  ai(op: 'search' | 'analyze' | 'reply', input: object): Promise<any>;
  draft(candidate: Candidate, text: string): Promise<void>;
  reserve(candidate: Candidate, text: string): Promise<void>;
  verify(candidate: Candidate, receipt: string): void;
  recordOutbound?(event: {conversationId: string; peer: string; clientId: string; serverId: string | null;
    result: 'unknown' | 'confirmed' | 'rejected'}): void;
  submit(
    candidate: Candidate,
    source: SourcePath,
    decision: Decision,
    confirmSource?: () => void,
  ): Promise<{ event: string; added: boolean }>;
};

export async function account(host: Host, timeoutMs: number, openTimeout: number) {
  const observation = await login(host, timeoutMs, openTimeout);
  await host.commitIdentity(observation.identity, observation.webUserId);
  return observation;
}

export async function login(
  host: Host,
  timeoutMs = 300_000,
  openTimeout = 30_000,
) {
  const { page, platform, signal, report } = host;
  const probe = new LocalPlatformLoginProbe(platform, page, () => signal.throwIfAborted());
  const deadline = Date.now() + timeoutMs;
  const navigate = async () => {
    // Only wait longer after Chrome has committed the official page. A
    // timeout before that must not accept a previous page's ready state.
    const until = Math.min(Date.now() + openTimeout, deadline);
    await page.goto(authorizationUrls[platform], {
      waitUntil: 'commit', timeout: Math.max(1, until - Date.now()),
    });
    signal.throwIfAborted();
    try {
      await page.waitForLoadState('domcontentloaded', { timeout: Math.max(1, until - Date.now()) });
    } catch (error) {
      signal.throwIfAborted();
      if (!(error instanceof Error) || error.name !== 'TimeoutError' || page.isClosed() ||
          Date.now() >= deadline || new URL(page.url()).origin !== new URL(authorizationUrls[platform]).origin)
        throw error;
      report('官方页面加载较慢，正在等待原页面');
      await page.waitForLoadState('domcontentloaded', { timeout: Math.max(1, Math.min(10000, deadline - Date.now())) });
    }
  };
  // The self endpoint may need a retry, but a navigation would destroy an
  // outstanding QR or device challenge. Keep this observer separate from
  // collection, which requires a committed identity before it can resume.
  const observer = host.task ? host.observer() : undefined;
  try {
    report('正在打开官方页面');
    await navigate();
    let attempts = 0,
      missing = 0;
    report('请在 Chrome 官方页面登录并确认设备');
    let lastReason = '';
    while (Date.now() < deadline) {
      signal.throwIfAborted();
      if (page.isClosed()) throw Error('CLOSED');
      const account = await probe.read().catch((error) => {
        if (error instanceof Error && error.message.includes('Execution context was destroyed')) return null;
        throw error;
      });
      if (observer && (account || missing >= 9 || observer.state().present)) {
        if ((await observer.observe()).present) {
          if (lastReason !== 'challenge') report('请在 Chrome 官方页面确认设备');
          lastReason = 'challenge';
          await delay(700, undefined, { signal });
          continue;
        }
      }
      if (account) return account;
      const result = probe.diagnostics().result;
      if (result !== lastReason) {
        lastReason = result;
        if (result === 'reading') report('请在 Chrome 官方页面确认设备');
        if (result === 'no-session') report(platform === 'xhs' ? '请在 Chrome 的小红书页面扫码登录' : platform === 'kuaishou' ? '请在 Chrome 的快手页面扫码登录' : '请在 Chrome 的抖音页面扫码登录');
        if (result === 'outside-platform') report('请返回官方登录页');
        if (platform === 'douyin' && ['no-identity', 'observation-invalidated'].includes(result))
          report('正在核对抖音本人资料');
      }
      if (result === 'no-identity' || result === 'observation-invalidated') {
        if (
          ++missing >= 10 &&
          attempts < 2 &&
          (platform !== 'kuaishou' ||
            (await page.context().cookies(authorizationUrls[platform])).some((c) => c.name === 'userId'))
        ) {
          attempts++;
          missing = 0;
          probe.invalidate();
          await navigate();
        }
      } else missing = 0;
      await delay(700, undefined, { signal });
    }
    throw Error('LOGIN_TIMEOUT');
  } finally {
    probe.dispose();
    await observer?.dispose();
  }
}
