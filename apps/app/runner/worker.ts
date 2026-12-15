import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium, type BrowserContext, type Page } from 'playwright';
import type { AcquisitionPlatform, AcquisitionMode } from 'playwright-tools/runtime';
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
  .prepare("SELECT platform, config, owner FROM jobs WHERE id=? AND state='running'")
  .get(job);
if (!row || !(row.platform === 'douyin' || row.platform === 'kuaishou')) throw Error('INVALID_JOB');
const platform: AcquisitionPlatform = row.platform;
const expectedOwner = row.owner;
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
process.stdin.once('data', () => abort(Error('STOP')));
process.stdin.once('end', () => abort(Error('STOP')));
process.stdin.resume();
process.on('SIGTERM', () => abort(Error('STOP')));
const status = db.prepare(
  "UPDATE jobs SET stage=?, reads=max(reads,?) WHERE id=? AND state='running'",
);
function report(stage: string, count = 0) {
  signal.throwIfAborted();
  if (!status.run(stage, count, job).changes) throw Error('STOP');
}
async function login(page: Page) {
  const probe = new LocalPlatformLoginProbe(platform, page, () => signal.throwIfAborted());
  const navigate = () =>
    page.goto(authorizationUrls[platform], { waitUntil: 'domcontentloaded', timeout: 30000 });
  try {
    report('正在打开官方页面');
    await navigate();
    const deadline = Date.now() + 300000;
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
  const profile = join(directory, 'profiles', platform);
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
  const { identity, webUserId } = await login(page);
  signal.throwIfAborted();
  if (task && expectedOwner && expectedOwner !== identity.web_id) throw Error('CHANGED');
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
  if (
    !db
      .prepare("UPDATE jobs SET owner=?, nickname=?, verified=1 WHERE id=? AND state='running'")
      .run(identity.web_id, identity.display_name, job).changes
  )
    throw Error('STOP');
  if (!task) return;

  if (platform === 'douyin' && task.mode === 'keyword') {
    const previous = db
      .prepare(
        `SELECT stage FROM jobs WHERE platform=? AND owner=? AND id<?
      AND json_extract(config,'$.mode')='keyword' AND state IN ('done','failed')
      AND (state='done' OR stage LIKE '平台要求验证%') ORDER BY id DESC LIMIT 1`,
      )
      .get(platform, identity.web_id, job);
    if (String(previous?.stage).startsWith('平台要求验证')) {
      await recheckSearch(page, task.source, signal, report);
      const fresh = await login(page);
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
  const result = await crawlers[platform].collect(
    task.mode,
    {
      page,
      signal,
      check,
      remaining: () => Math.max(0, Math.min(30000, deadline - Date.now())),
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
};
let state = 'done',
  message = task ? '已完成' : '授权成功';
try {
  await run();
  signal.throwIfAborted();
} catch (err) {
  const reason = signal.reason ?? err;
  const code = reason instanceof Error ? reason.message : '';
  state = code === 'STOP' ? 'stopped' : 'failed';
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
  process.stdin.destroy();
}
