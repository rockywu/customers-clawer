import type { ChainRuntime } from 'playwright-tools/runtime';
import type { Locator } from 'playwright';
import { douyinGuideWork } from './douyin-guide.js';

export const douyinCommentButton = '[data-e2e="feed-comment-icon"], [data-e2e="comment-icon"]';
export const douyinCommentRows = '[data-e2e="comment-item"], [data-e2e="comment-reply-item"]';

async function standaloneEmptyCommentPanel(
  page: ChainRuntime['page'],
  href: string,
  item: string,
): Promise<boolean> {
  if (new URL(href).pathname.match(/^\/(?:video|note)\/(\d+)\/?$/)?.[1] !== item) return false;

  const listSelector = '[data-e2e="comment-list"]';
  const list = page.locator(listSelector).filter({ visible: true });
  const detail = page
    .locator('[data-e2e="video-detail"], [data-e2e="note-detail"]')
    .filter({ visible: true });
  if ((await list.count()) !== 1 || (await detail.count()) !== 1) return false;
  const ownedList = detail.locator(listSelector).filter({ visible: true });
  const heading = detail.getByText(/^全部评论(?:\s*[（(]\s*0\s*[）)])?$/).filter({ visible: true });
  if ((await ownedList.count()) !== 1 || (await heading.count()) !== 1) return false;

  // The empty message can be inside the list or beside it in the same comment section.
  const section = detail.locator('[data-scroll="comment"]').filter({ visible: true, has: list });
  const scope = (await section.count()) === 1 ? section : ownedList;
  return (
    (await scope.getByText('暂无评论', { exact: true }).filter({ visible: true }).count()) === 1
  );
}

export function douyinCommentTabs(page: ChainRuntime['page']): Locator {
  return page
    .locator('div:has(> div:text-is("相关推荐")) > div')
    .filter({ hasText: /^评论\s*[（(]\s*\d+\s*[）)]$/, visible: true });
}

export function douyinCommentTabSelected(tab: Locator, requireZero = false): Promise<boolean> {
  return tab.evaluateAll((nodes, zero) => {
    if (nodes.length > 1) throw new Error('PLATFORM_SELECTOR_AMBIGUOUS');
    const node = nodes[0];
    return (
      !!node &&
      node.matches('[aria-selected="true"], .gIG1U3fs') &&
      (!zero || /^评论\s*[（(]\s*0\s*[）)]$/.test(node.textContent?.trim() ?? ''))
    );
  }, requireZero);
}

/** A primary first page may lack rows when the panel is empty; never infer zero from that alone. */
export function douyinEmptyResponseCompatible(
  url: URL,
  envelope: Record<string, unknown>,
  data: Record<string, unknown>,
): boolean {
  const cursor = url.searchParams.getAll('cursor');
  const fields = [envelope, data];
  return (
    url.pathname === '/aweme/v1/web/comment/list/' &&
    cursor.length === 1 &&
    cursor[0] === '0' &&
    fields.every(
      (value) =>
        (value.status_code === undefined || value.status_code === 0) &&
        (value.code === undefined || value.code === 0) &&
        (value.success === undefined || value.success === true) &&
        (value.comments == null ||
          (Array.isArray(value.comments) && value.comments.length === 0)) &&
        (value.total === undefined || value.total === 0) &&
        (value.has_more === undefined || value.has_more === 0 || value.has_more === false),
    ) &&
    // A successful JSON shell can coincide with a tab's initial zero placeholder.
    fields.some(
      (value) =>
        value.comments === null ||
        Array.isArray(value.comments) ||
        value.total === 0 ||
        value.has_more === 0 ||
        value.has_more === false,
    )
  );
}

/** Inspect only the selected work; a count label alone can be a loading placeholder. */
export async function douyinEmptyCommentPanel(
  runtime: ChainRuntime,
  item: string,
): Promise<boolean> {
  const { page, signal } = runtime;
  signal.throwIfAborted();
  const href = page.url();
  if (!douyinGuideWork(href, item)) return false;
  const active = page.locator('[data-e2e="feed-active-video"]').filter({ visible: true });
  const players = await active.count();
  if (players > 1) return false;
  const entry = active.locator(douyinCommentButton).filter({ visible: true });
  const first = entry.getByText('抢首评', { exact: true }).filter({ visible: true });
  const header = page.getByText(/^全部评论\s*[（(]\s*0\s*[）)]$/).filter({ visible: true });
  const feedEmpty =
    players === 1 &&
    (await entry.count()) === 1 &&
    (await first.count()) === 1 &&
    (await header.count()) === 1;
  // Standalone works can put comments in a tab alongside recommendations and
  // omit the feed button. Only an open, unambiguous tab can confirm its count.
  const tabs = douyinCommentTabs(page);
  const tabEmpty =
    !feedEmpty && (await tabs.count()) === 1 && (await douyinCommentTabSelected(tabs, true));
  const detailEmpty =
    !feedEmpty && !tabEmpty && (await standaloneEmptyCommentPanel(page, href, item));
  const noContradiction =
    (feedEmpty || tabEmpty || detailEmpty) &&
    (await page
      .getByText(/^全部评论\s*[（(]\s*[1-9]\d*\s*[）)]$/)
      .filter({ visible: true })
      .count()) === 0 &&
    (await page.locator(douyinCommentRows).filter({ visible: true }).count()) === 0;
  signal.throwIfAborted();
  return noContradiction && page.url() === href;
}
