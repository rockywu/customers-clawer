import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { Frame } from 'playwright';
import { browserOverlayAppearance, renderVerificationPause } from 'playwright-tools/runtime';
import { authorizationUrls } from './identity.js';
import { LocalPlatformLoginProbe } from './local-login.js';
import type { Host } from './account.js';

type Observation = { present: boolean; revision: number };
type Guard = {
  observe(): Promise<Observation>;
  observeChanges(): Promise<Observation>;
  readonly observationTimedOut: boolean;
  state(): Observation;
  enableTaskPause(change: (value: {present: boolean}) => void, checkpoint: () => Promise<void>): void;
  disableTaskPause(): void;
};
export type VerificationHost = Host & {
  startVerificationGuard(): Guard;
  recheckOwner(): Promise<void>;
  abortVerification(): void;
};

// Use a fresh official self page in this task's profile. Never navigate the collection page
// or trust a nickname, the previous login result, or JS supplied by the search document.
async function confirmOwner(host: VerificationHost, owner: string, guard: Guard, revision: number) {
  const tab = await host.page.context().newPage();
  const check = () => host.signal.throwIfAborted();
  const probe = new LocalPlatformLoginProbe(host.platform, tab, check);
  try {
    await tab.goto(authorizationUrls[host.platform], {waitUntil:'domcontentloaded', timeout:10000});
    const until = performance.now() + 5000;
    while (performance.now() < until) {
      check();
      if ((await guard.observe()).revision !== revision) return false;
      const account = await probe.read();
      if (account) {
        if (account.identity.web_id !== owner) throw Error('CHANGED');
        return true;
      }
      await delay(200, undefined, {signal:host.signal});
    }
    return false;
  } finally {
    probe.dispose();
    if (!tab.isClosed()) await tab.close();
  }
}

// AAAS BrowserVerificationPause: keep a latched pause even if the challenge
// disappears on its own. Only a trusted click in the current isolated world can resume.
async function manualResume(host: VerificationHost, guard: Guard, owner: string) {
  const {page, signal} = host;
  const id = 'aaas-outreach-pause-' + randomUUID();
  const binding = 'clawerResume_' + randomUUID().replaceAll('-', '');
  const session = await page.context().newCDPSession(page);
  let world: number | undefined;
  let wake: (() => void) | undefined;
  let navigation = 0;
  const notify = () => wake?.();
  const navigated = (frame: Frame) => {
    if (frame !== page.mainFrame()) return;
    navigation++;
    world = undefined;
    notify();
  };
  page.on('framenavigated', navigated);
  page.on('close', notify);
  signal.addEventListener('abort', notify);
  try {
    await session.send('Page.enable');
    await session.send('Runtime.enable');
    session.on('Runtime.bindingCalled', event => {
      if (event.name === binding && event.executionContextId === world && event.payload === id)
        notify();
    });
    while (true) {
      signal.throwIfAborted();
      if (page.isClosed()) throw Error('CLOSED');
      const stamp = navigation;
      try {
        if (world === undefined) {
          const {frameTree} = await session.send('Page.getFrameTree');
          const {executionContextId} = await session.send('Page.createIsolatedWorld', {
            frameId:frameTree.frame.id, worldName:id,
          });
          await session.send('Runtime.addBinding', {name:binding,executionContextId});
          if (navigation !== stamp) continue;
          world = executionContextId;
        }
        const click = Promise.withResolvers<void>();
        wake = click.resolve;
        const result = await session.send('Runtime.evaluate', {
          contextId:world,
          expression:'document.documentElement && ((' + renderVerificationPause.toString() + ')(' + JSON.stringify({
            id, binding, phase:'paused', appearance:browserOverlayAppearance,
          }) + '), true)',
        });
        if (result.exceptionDetails) throw Error('RISK_UNCONFIRMED');
        signal.throwIfAborted();
        if (page.isClosed()) throw Error('CLOSED');
        if (navigation !== stamp) continue;
        if (!result.result.value) {
          await delay(200, undefined, {signal});
          continue;
        }
        // No DOM polling or rendering during the user's drag. Only a click,
        // page change, browser close, stop, timeout or lease loss wakes this wait.
        await click.promise;
        wake = undefined;
        signal.throwIfAborted();
        if (page.isClosed()) throw Error('CLOSED');
        if (navigation !== stamp) continue;
        const first = await guard.observe();
        if (first.present) continue;
        await host.recheckOwner();
        if (!await confirmOwner(host,owner,guard,first.revision)) continue;
        await host.recheckOwner();
        const last = await guard.observe();
        if (last.present || last.revision !== first.revision || navigation !== stamp) continue;
        await session.send('Runtime.evaluate', {
          contextId:world, expression:'document.getElementById(' + JSON.stringify(id) + ')?.remove()',
        });
        if (navigation === stamp && guard.state().revision === first.revision) return;
      } catch (error) {
        signal.throwIfAborted();
        if (!(error instanceof Error)) throw error;
        if (/Cannot find context|Execution context was destroyed|execution context.*not found/i.test(error.message)) {
          world = undefined;
        } else if (error.name !== 'TimeoutError' && error.message !== 'PLATFORM_RISK_OBSERVATION_TIMEOUT') {
          throw error;
        }
        await delay(300, undefined, {signal});
      }
    }
  } finally {
    page.off('framenavigated', navigated);
    page.off('close', notify);
    signal.removeEventListener('abort', notify);
    if (!page.isClosed()) await session.detach();
  }
}

export function verificationWait(host: VerificationHost, owner: string, maxWaitMs: number) {
  const guard = host.startVerificationGuard();
  let revision = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let waiting: Promise<void> | undefined;
  function requireUser() {
    if (timer) return;
    revision++;
    timer = setTimeout(host.abortVerification, maxWaitMs);
  }
  async function checkpoint() {
    host.signal.throwIfAborted();
    if (!timer && (await guard.observeChanges()).present) requireUser();
    while (timer) {
      // Search and its timeout handler can reach the same checkpoint concurrently.
      if (!waiting) host.report(guard.observationTimedOut
        ? '页面检查较慢，已暂停操作，请在 Chrome 查看是否需要验证'
        : host.platform === 'xhs' ? '请在 Chrome 手动完成小红书安全验证' : host.platform === 'kuaishou' ? '请在 Chrome 手动完成快手安全验证' : '请在 Chrome 手动完成抖音安全验证');
      waiting ??= manualResume(host, guard, owner).then(() => {
        host.signal.throwIfAborted();
        if (guard.state().present) return;
        clearTimeout(timer);
        timer = undefined;
        host.report('已完成验证，正在继续采集');
      }).finally(() => { waiting = undefined; });
      await waiting;
      host.signal.throwIfAborted();
    }
  }
  guard.enableTaskPause(({present}) => { if (present) requireUser(); }, checkpoint);
  return {
    verificationPending: () => !!timer,
    verificationRevision: () => revision,
    dispose() {
      clearTimeout(timer);
      guard.disableTaskPause();
    },
  };
}
