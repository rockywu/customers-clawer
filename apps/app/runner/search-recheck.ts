import { setTimeout as delay } from 'node:timers/promises';
import type { Page } from 'playwright';
import { PlatformRiskGuard } from './risk-guard.js';

// A separate, read-only check before collection. No challenge interactions or retries.
export async function recheckSearch(
  page: Page,
  keyword: string,
  signal: AbortSignal,
  report: (stage: string) => void,
  searchSelector: string,
) {
  const input = page.locator(searchSelector).filter({ visible: true });
  // The initial tab is 综合. Only the collector, after selecting 视频, can require video cards.
  const results = page.locator('#search-result-container');
  const guard = new PlatformRiskGuard(
    page.context(),
    async (reason) => {
      throw reason;
    },
    { mode: 'manual-recheck' },
  );
  const deadline = Date.now() + 300000;
  let submitted = false;
  let clearSince = 0;
  let revision = -1;
  let last = '';
  try {
    for (;;) {
      signal.throwIfAborted();
      if (Date.now() > deadline) throw Error('RECHECK_TIMEOUT');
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
      if (!state.present && new URL(page.url()).origin === 'https://www.douyin.com') {
        if (!submitted && (await input.count()) === 1 && (await input.isEditable()) &&
            await input.evaluate((element) => element instanceof HTMLInputElement &&
              ['text','search'].includes(element.type) && element.autocomplete !== 'one-time-code' &&
              !element.form?.querySelector('input[type=password]'))) {
          await input.fill(keyword, { timeout: 3000 });
          if (
            !(await guard.observe()).present &&
            (await input.inputValue({ timeout: 1000 })) === keyword
          ) {
            signal.throwIfAborted();
            await input.press('Enter', { timeout: 3000 });
            submitted = true;
          }
        } else if (
          submitted &&
          (await input.isVisible()) &&
          (await input.inputValue({ timeout: 1000 })) === keyword &&
          (await results.count()) === 1 &&
          (await results.isVisible())
        ) {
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
