import type { Page } from 'playwright';
import { boundedOperation } from 'playwright-tools/runtime';

/** Structural counts only: no text, URLs, attributes, search terms or work IDs leave the page. */
export async function observeDouyinList(page: Page, signal: AbortSignal, remainingMs: number) {
  signal.throwIfAborted();
  if (remainingMs <= 4500) return { status: 'skipped_budget' as const };
  try {
    return await boundedOperation(
      page.evaluate(() => {
        const count = (selector: string) =>
          Math.min(10000, document.querySelectorAll(selector).length);
        return {
          status: 'observed' as const,
          search_page: /^\/search(?:\/|$)/.test(location.pathname),
          document_complete: document.readyState === 'complete',
          result_roots: count('#search-result-container'),
          layout_result_roots: [...document.querySelectorAll('#search-result-container')].filter(
            (element) => element.getClientRects().length > 0,
          ).length,
          legacy_lists: count('#search-result-container ul[data-e2e="scroll-list"]'),
          legacy_cards: count('#search-result-container ul[data-e2e="scroll-list"] li'),
          result_lists: count('#search-result-container ul'),
          result_list_items: count('#search-result-container li'),
          waterfall_roots: count('#search-result-container #waterFallScrollContainer'),
          waterfall_cards: count(
            '#search-result-container #waterFallScrollContainer div[id^="waterfall_item_"]',
          ),
          page_waterfall_cards: count('div[id^="waterfall_item_"]'),
          result_work_links: count(
            '#search-result-container a[href*="/video/"], #search-result-container a[href*="/note/"], #search-result-container a[href*="modal_id="]',
          ),
          page_legacy_lists: count('ul[data-e2e="scroll-list"]'),
          page_work_links: count('a[href*="/video/"], a[href*="/note/"], a[href*="modal_id="]'),
        };
      }),
      Math.max(1, Math.min(250, remainingMs - 4500)),
      'LIST_OBSERVATION_UNAVAILABLE',
      signal,
    );
  } catch {
    signal.throwIfAborted();
    // Diagnostic failure must neither authorize collection nor replace its outcome.
    return { status: 'unavailable' as const };
  }
}

export type DouyinListObservation = Awaited<ReturnType<typeof observeDouyinList>>;
