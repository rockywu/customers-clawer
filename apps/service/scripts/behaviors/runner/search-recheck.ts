import { setTimeout as delay } from 'node:timers/promises';
import type { Page } from 'playwright';
import type { Host } from './account.js';

// Submit one ordinary search before collection. Verification is handled by the user.
export async function recheckSearch(
  page: Page,
  keyword: string,
  signal: AbortSignal,
  report: (stage: string) => void,
  searchSelector: string,
  guard: ReturnType<Host['observer']>,
) {
  const input = page.locator(searchSelector).filter({ visible: true });
  // The initial tab is 综合. Only the collector, after selecting 视频, can require video cards.
  const results = page.locator('#search-result-container');
  const deadline = Date.now() + 300000;
  let submitted = false;
  let clearSince = 0;
  let revision = -1;
  let last = '';
  let blocked = 'RECHECK_INPUT_UNAVAILABLE';
  try {
    for (;;) {
      signal.throwIfAborted();
      if (Date.now() > deadline) throw Error(blocked);
      if (page.isClosed()) throw Error('CLOSED');
      const state = await guard.observe();
      const stage = state.present
        ? '请在 Chrome 手动完成抖音安全验证'
        : submitted
          ? '等待抖音显示搜索结果，若页面提示重试请在 Chrome 中操作'
          : '正在核验抖音搜索页';
      if (last !== stage) {
        report(stage);
        last = stage;
      }
      if (state.revision !== revision) {
        revision = state.revision;
        clearSince = 0;
      }
      if (state.present) {
        blocked = 'RECHECK_VERIFICATION_PENDING';
        clearSince = 0;
      } else if (new URL(page.url()).origin !== 'https://www.douyin.com') {
        blocked = 'RECHECK_PAGE_CHANGED';
        clearSince = 0;
      } else {
        blocked = 'RECHECK_INPUT_UNAVAILABLE';
        if (!submitted && (await input.count()) === 1 && (await input.isEditable()) &&
            await input.evaluate((element) => element instanceof HTMLInputElement &&
              ['text','search'].includes(element.type) && element.autocomplete !== 'one-time-code' &&
              !element.form?.querySelector('input[type=password]'))) {
          await input.fill(keyword, { timeout: 3000 });
          const observation = await guard.observe();
          const matches = !observation.present && (await input.inputValue({ timeout: 1000 })) === keyword;
          blocked = observation.present ? 'RECHECK_VERIFICATION_PENDING' : 'RECHECK_QUERY_CHANGED';
          if (matches) {
            signal.throwIfAborted();
            await input.press('Enter', { timeout: 3000 });
            submitted = true;
            blocked = 'RECHECK_RESULTS_MISSING';
          }
        } else if (submitted) {
          if (!(await input.isVisible())) blocked = 'RECHECK_INPUT_UNAVAILABLE';
          else if ((await input.inputValue({ timeout: 1000 })) !== keyword) blocked = 'RECHECK_QUERY_CHANGED';
          else {
            const count = await results.count();
            blocked = count === 0 ? 'RECHECK_RESULTS_MISSING'
              : count > 1 ? 'RECHECK_RESULTS_AMBIGUOUS'
              : !(await results.isVisible()) ? 'RECHECK_RESULTS_HIDDEN'
              : 'RECHECK_RESULTS_UNSTABLE';
          }
          if (blocked !== 'RECHECK_RESULTS_UNSTABLE') {
            clearSince = 0;
            await delay(500, undefined, { signal });
            continue;
          }
          clearSince ||= Date.now();
          if (
            Date.now() - clearSince >= 2000 &&
            !(await guard.observe()).present &&
            guard.state().revision === revision
          )
            return;
        } else clearSince = 0;
      }
      await delay(500, undefined, { signal });
    }
  } finally {
    await guard.dispose();
  }
}
