import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { applyRelease, type ReleaseFrame } from './release.js';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium, type BrowserContext, type Page } from 'playwright';
import { collectChain, type AcquisitionPlatform, type AcquisitionMode } from 'playwright-tools/runtime';
import { authorizationUrls } from './identity.js';
import { LocalPlatformLoginProbe } from './local-login.js';
import { observeLiveOwner } from './kuaishou-live-owner.js';
import { PlatformRiskGuard } from './risk-guard.js';
import { recheckSearch } from './search-recheck.js';
import { crawlers } from './platforms.mjs';

const [directory, job] = process.argv.slice(2);
const db = new DatabaseSync(join(directory, 'collection.sqlite'));
db.exec('PRAGMA busy_timeout = 3000');
const row = db
  .prepare("SELECT platform, config, owner, account_id FROM jobs WHERE id=? AND state='running'")
  .get(job);
if (!row || !(row.platform === 'douyin' || row.platform === 'kuaishou')) throw Error('INVALID_JOB');
const platform: AcquisitionPlatform = row.platform;
const expectedOwner = row.owner;
const account = String(row.account_id);
const legacy = account === 'legacy-' + platform;
if (!legacy && !/^[0-9a-f]{32}$/.test(account)) throw Error('INVALID_JOB');
type Config = {
  platform: AcquisitionPlatform;
  mode: AcquisitionMode;
  channel: string;
  source: string;
  target: number;
  keywords: string[];
};
const task: Config | null = row.config ? JSON.parse(String(row.config)) : null;
const controller = new AbortController();
const { signal } = controller;
let browser: BrowserContext | undefined;
let guard: PlatformRiskGuard | undefined;
let closing: Promise<void> | undefined;
let finishing = false;
function closeBrowser() {
  if (browser) closing ??= browser.close();
  return closing;
}
function abort(reason: Error) {
  controller.abort(reason);
  void closeBrowser()?.catch(() => {
    process.exitCode = 1;
  });
}
const messages = createInterface({ input: process.stdin, crlfDelay: Infinity });
let lease: ReturnType<typeof setTimeout> | undefined;
let leaseWall = 0;
let leaseMono = 0;
type LoginFrame = {
  op: 'authorize';
  scriptVersion: number;
  leaseMs: number;
  scripts: { steps: {op: string; timeoutMs: number}[] };
};
let resolveRelease: (frame: ReleaseFrame | LoginFrame) => void;
let rejectRelease: (reason: Error) => void;
const releaseReady = new Promise<ReleaseFrame | LoginFrame>((resolve, reject) => {
  resolveRelease = resolve;
  rejectRelease = reject;
});
let received = false;
function setLease(ms: unknown) {
  if (typeof ms !== 'number' || !Number.isSafeInteger(ms) || ms <= 0 || ms > 90_000 ||
      (received && (Date.now() >= leaseWall || performance.now() >= leaseMono))) {
    abort(Error('SCRIPT_EXPIRED'));
    return false;
  }
  clearTimeout(lease);
  leaseWall = Date.now() + ms;
  leaseMono = performance.now() + ms;
  lease = setTimeout(() => abort(Error('SCRIPT_EXPIRED')), ms);
  return true;
}
signal.addEventListener('abort', () => rejectRelease(signal.reason), { once: true });
messages.on('line', (line) => {
  if (line === 'stop') return abort(Error('STOP'));
  try {
    if (line.length > 16_384 || signal.aborted) throw Error('SCRIPT_INVALID');
    const frame = JSON.parse(line);
    if (frame.op === 'start' && !received && task && setLease(frame.leaseMs)) {
      received = true;
      resolveRelease(frame);
    } else if (frame.op === 'authorize' && !received && !task && Number.isSafeInteger(frame.leaseMs) &&
               frame.leaseMs > 0 && frame.leaseMs <= 90_000) {
      received = true;
      resolveRelease(frame);
    } else if (frame.op === 'lease' && received && task) setLease(frame.leaseMs);
    else throw Error('SCRIPT_INVALID');
  } catch {
    abort(Error('SCRIPT_INVALID'));
  }
});
messages.on('close', () => {
  if (!finishing) abort(Error('STOP'));
});
process.on('SIGTERM', () => abort(Error('STOP')));
const status = db.prepare(
  "UPDATE jobs SET stage=?, reads=max(reads,?) WHERE id=? AND state='running'",
);
function report(stage: string, count = 0) {
  signal.throwIfAborted();
  if (!status.run(stage, count, job).changes) throw Error('STOP');
}
async function login(page: Page, timeoutMs = 300_000, openTimeout = 30_000) {
  const probe = new LocalPlatformLoginProbe(platform, page, () => signal.throwIfAborted());
  const deadline = Date.now() + timeoutMs;
  const navigate = () =>
    page.goto(authorizationUrls[platform], { waitUntil: 'domcontentloaded', timeout: Math.max(1, Math.min(openTimeout, deadline - Date.now())) });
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
        if (error instanceof Error && error.message.includes('Execution context was destroyed'))
          return null;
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
            (await page.context().cookies(authorizationUrls[platform])).some(
              (c) => c.name === 'userId',
            ))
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
async function run() {
  if (task && (task.platform !== platform || task.channel !== 'manual')) throw Error('INVALID_JOB');
  const frame = await releaseReady;
  const release = task && frame.op === 'start' ? applyRelease(crawlers[platform].chain(task.mode), frame) : null;
  let loginTimeout = release?.timeout('account.verify');
  let openTimeout: number | undefined;
  if (frame.op === 'authorize') {
    const steps = frame.scripts?.steps;
    if (!Number.isSafeInteger(frame.scriptVersion) || frame.scriptVersion < 1 || !Array.isArray(steps) ||
        steps.length !== 2 || steps[0]?.op !== 'account.open_official_login' || steps[1]?.op !== 'account.verify' ||
        !Number.isInteger(steps[0].timeoutMs) || steps[0].timeoutMs < 1_000 || steps[0].timeoutMs > 30_000 ||
        !Number.isInteger(steps[1].timeoutMs) || steps[1].timeoutMs < 1_000 || steps[1].timeoutMs > 300_000) {
      throw Error('SCRIPT_INVALID');
    }
    openTimeout = steps[0].timeoutMs;
    loginTimeout = steps[1].timeoutMs;
  }
  signal.throwIfAborted();
  const profile = legacy ? join(directory, 'profiles', platform) : join(directory, 'profiles', platform, account);
  mkdirSync(profile, { recursive: true, mode: 0o700 });
  report('正在启动 Chrome');
  browser = await chromium
    .launchPersistentContext(profile, {
      channel: 'chrome',
      headless: false,
      chromiumSandbox: true,
      ignoreDefaultArgs: ['--use-mock-keychain', '--password-store=basic'],
      args: ['--no-first-run', '--no-default-browser-check', '--disable-sync'],
      viewport: { width: 1280, height: 720 },
      timeout: 30000,
    })
    .catch(() => {
      throw Error('CHROME');
    });
  browser.on('close', () => {
    if (!finishing) controller.abort(Error('CLOSED'));
  });
  signal.throwIfAborted();
  const page = browser.pages()[0] ?? (await browser.newPage());
  const { identity, webUserId } = await login(page, loginTimeout, openTimeout);
  signal.throwIfAborted();
  if (expectedOwner && expectedOwner !== identity.web_id) throw Error('CHANGED');
  const session = async () => {
    const cookies = await page.context().cookies(authorizationUrls[platform]);
    if (platform === 'kuaishou') return cookies.find((c) => c.name === 'userId')?.value;
    return (
      cookies.find((c) => c.name === 'sessionid')?.value ??
      cookies.find((c) => c.name === 'sessionid_ss')?.value
    );
  };
  const initial = await session();
  if (!initial || (platform === 'kuaishou' && initial !== webUserId))
    throw Error('PLATFORM_LOGIN_REQUIRED');
  report('已核验账号');
  db.exec('BEGIN IMMEDIATE');
  try {
    const duplicate = db.prepare('SELECT id FROM platform_accounts WHERE platform=? AND owner=? AND removed=0').get(platform, identity.web_id);
    if (duplicate && duplicate.id !== account) throw Error('ACCOUNT_EXISTS');
    if (!db.prepare("UPDATE jobs SET owner=?, nickname=?, verified=1 WHERE id=? AND state='running'")
      .run(identity.web_id, identity.display_name, job).changes) throw Error('STOP');
    if (!db.prepare('UPDATE platform_accounts SET owner=?,nickname=?,verified_at=unixepoch() WHERE id=? AND removed=0')
      .run(identity.web_id,identity.display_name,account).changes) throw Error('STOP');
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  if (!task || !release) return;

  if (platform === 'douyin' && task.mode === 'keyword') {
    const previous = db
      .prepare(
        `SELECT stage FROM jobs WHERE account_id=? AND owner=? AND id<?
      AND json_extract(config,'$.mode')='keyword' AND state IN ('done','failed')
      AND (state='done' OR stage LIKE '平台要求验证%') ORDER BY id DESC LIMIT 1`,
      )
      .get(account, identity.web_id, job);
    if (String(previous?.stage).startsWith('平台要求验证')) {
      await recheckSearch(page, task.source, signal, report, release.chain.search);
      const fresh = await login(page, loginTimeout, openTimeout);
      if (fresh.identity.web_id !== identity.web_id || (await session()) !== initial)
        throw Error('CHANGED');
    }
  }
  guard = new PlatformRiskGuard(
    browser,
    async (reason) => {
      abort(reason);
    },
    { stopOnKuaishouLogin: platform === 'kuaishou' },
  );
  const deadline = Date.now() + 3600000;
  async function check() {
    signal.throwIfAborted();
    if (Date.now() >= leaseWall || performance.now() >= leaseMono) {
      abort(Error('SCRIPT_EXPIRED'));
      signal.throwIfAborted();
    }
    if (Date.now() >= deadline) throw Error('TIMEOUT');
    await guard!.check();
    signal.throwIfAborted();
  }
  await check();
  if (platform === 'kuaishou' && task.mode === 'live') {
    if (!webUserId || !(await observeLiveOwner(page, identity.web_id, webUserId, check)))
      throw Error('LIVE_OWNER');
  }
  const insert =
    db.prepare(`INSERT INTO leads(job, subject, name, comment, profile, source, comment_id, published)
    VALUES (?,?,?,?,?,?,?,?)
    ON CONFLICT(job,subject) DO NOTHING`);
  const stages: Record<string, string> = {
    search: '正在搜索',
    list: '正在读取作品',
    comments: '正在读取评论',
    submit: '正在保存线索',
    live: '正在读取直播间',
  };
  report(task.mode === 'keyword' ? stages.search : '正在打开来源');
  const result = await collectChain(
    release.chain,
    {
      page,
      signal,
      check,
      remaining: () => Math.max(0, Math.min(30_000, deadline - Date.now(), leaseWall - Date.now(), leaseMono - performance.now())),
      release: { timeout: release.timeout, waits: release.waits, selectors: release.chain },
    },
    task.source,
    {
      untilTarget: true,
      actions: 0,
      scans: 0,
      target: task.target,
      commentKeywords: task.keywords,
    },
    { items: [], scanned: 0, confirmed: 0, events: [] },
    async (candidate, source) => {
      await check();
      if ((await session()) !== initial) throw Error('CHANGED');
      signal.throwIfAborted();
      if (
        candidate.uid === identity.web_id ||
        candidate.subject === identity.web_id ||
        (webUserId && candidate.uid === webUserId)
      )
        return { event: randomUUID(), added: false };
      db.exec('BEGIN IMMEDIATE');
      try {
        report(stages.submit);
        const added =
          insert.run(
            job,
            candidate.subject,
            candidate.name,
            candidate.text,
            source.subject.profile_url,
            source.content.url,
            candidate.id,
            candidate.published,
          ).changes > 0;
        db.exec('COMMIT');
        return { event: randomUUID(), added };
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    async (progress) => report(stages[progress.stage ?? ''] ?? '正在采集', progress.readCount),
  );
  if (result.confirmed !== task.target) throw Error('INSUFFICIENT');
}
const errors: Record<string, string> = {
  CHROME: '无法打开 Chrome，请检查是否已安装或该平台窗口仍被占用',
  CLOSED: '浏览器已关闭',
  LOGIN_TIMEOUT: '登录超时，请重新授权',
  ACCOUNT_EXISTS: '这个平台账号已添加，请使用原账号。',
  CHANGED: '登录账号或会话发生变化，请重新授权',
  PLATFORM_LOGIN_REQUIRED: '登录已失效，请重新授权',
  LIVE_OWNER: '未能核验快手直播账号归属',
  PLATFORM_VERIFICATION_REQUIRED:
    platform === 'douyin' && task?.mode === 'keyword'
      ? '平台要求验证，任务已中断。下次开始获客时请在 Chrome 手动验证'
      : '平台要求验证，任务已中断',
  RECHECK_TIMEOUT: '平台要求验证，未能确认搜索结果，请重试',
  TIMEOUT: '任务超时',
  INSUFFICIENT: '可用线索不足',
  STOP: '已停止',
  SCRIPT_INVALID: '服务端脚本无效，任务已停止',
  SCRIPT_EXPIRED: '服务端脚本授权已到期',
};
let state = 'done',
  message = task ? '已完成' : '授权成功';
try {
  await run();
  signal.throwIfAborted();
} catch (err) {
  const reason = signal.reason ?? err;
  const code = reason instanceof Error ? reason.message : '';
  state = code === 'STOP' || code === 'SCRIPT_EXPIRED' ? 'stopped' : 'failed';
  message =
    errors[code] ??
    (/^PLATFORM_[A-Z_]+$/.test(code)
      ? '采集中断 · ' + code
      : reason?.name === 'TimeoutError'
        ? '页面响应超时，请重试'
        : '页面或本地存储异常，请重试');
} finally {
  finishing = true;
  try {
    await guard?.dispose();
  } finally {
    await closeBrowser();
  }
  db.prepare("UPDATE jobs SET state=?, stage=? WHERE id=? AND state='running'").run(
    state,
    message,
    job,
  );
  db.close();
  clearTimeout(lease);
  messages.close();
  process.stdin.destroy();
}
