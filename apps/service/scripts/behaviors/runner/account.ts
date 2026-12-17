import { setTimeout as delay } from 'node:timers/promises';
import type { Page } from 'playwright';
import type { AcquisitionPlatform, AcquisitionMode, Candidate, SourcePath } from 'playwright-tools/runtime';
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
    ai?: Settings;
    channel: 'manual' | 'comment_reply' | 'private_message';
  } | null;
  manualStart?: boolean;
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
  submit(
    candidate: Candidate,
    source: SourcePath,
    decision?: Decision,
  ): Promise<{ event: string; added: boolean }>;
};

export async function account(host: Host, timeoutMs: number, openTimeout: number) {
  const observation = await login(host, timeoutMs, openTimeout);
  await host.commitIdentity(observation.identity, observation.webUserId);
  return observation;
}

export async function login(
  { page, platform, signal, report }: Host,
  timeoutMs = 300_000,
  openTimeout = 30_000,
) {
  const probe = new LocalPlatformLoginProbe(platform, page, () => signal.throwIfAborted());
  const deadline = Date.now() + timeoutMs;
  const navigate = () =>
    page.goto(authorizationUrls[platform], {
      waitUntil: 'domcontentloaded',
      timeout: Math.max(1, Math.min(openTimeout, deadline - Date.now())),
    });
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
      if (account) return account;
      const result = probe.diagnostics().result;
      if (result !== lastReason) {
        lastReason = result;
        if (result === 'reading') report('请在 Chrome 官方页面确认设备');
        if (result === 'no-session') report('请在 Chrome 的抖音页面扫码登录');
        if (result === 'outside-platform') report('请返回官方登录页');
        if (platform === 'douyin' && ['no-identity', 'observation-invalidated'].includes(result))
          report('正在核对抖音本人资料');
      }
      if (result === 'no-identity' || result === 'observation-invalidated') {
        if (
          ++missing >= 10 &&
          attempts < 2 &&
          (platform === 'douyin' ||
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
  }
}
