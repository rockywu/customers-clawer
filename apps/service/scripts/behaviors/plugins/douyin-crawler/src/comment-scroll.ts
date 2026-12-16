import {
  permittedPlatformUrl,
  platformExecutionDiagnostic,
  type ChainRuntime,
} from 'playwright-tools/runtime';
import { douyinGuideWork } from './douyin-guide.js';

/** Scroll the current comment panel or the comments below a standalone work. */
export async function scrollDouyinComments(runtime: ChainRuntime, item: string): Promise<boolean> {
  let phase: 'pre-check' | 'identity' | 'evaluate' | 'post-check' = 'pre-check';
  let source: Record<string, boolean | string> | null = null;
  try {
    await runtime.check();
    runtime.signal.throwIfAborted();
    phase = 'identity';
    source = { url_parse_ok: false };
    const url = new URL(runtime.page.url());
    const pathItem = url.pathname.match(/^\/(?:video|note)\/(\d+)/)?.[1];
    const modalItems = url.searchParams.getAll('modal_id');
    source = {
      url_parse_ok: true,
      permitted: permittedPlatformUrl('douyin', url.href),
      route_kind: /^\/video(?:\/|$)/.test(url.pathname)
        ? 'video'
        : /^\/note(?:\/|$)/.test(url.pathname)
          ? 'note'
          : /^\/search(?:\/|$)/.test(url.pathname)
            ? 'search'
            : /^\/user(?:\/|$)/.test(url.pathname)
              ? 'user'
              : url.pathname === '/'
                ? 'root'
                : 'other',
      path_has_item: !!pathItem,
      path_matches_selected: pathItem === item,
      modal_present: modalItems.length > 0,
      modal_multiple: modalItems.length > 1,
      modal_matches_selected: modalItems.length > 0 && modalItems.every((value) => value === item),
      path_modal_agree:
        !!pathItem && modalItems.length > 0 && modalItems.every((value) => value === pathItem),
    };
    if (!douyinGuideWork(url.href, item)) throw new Error('PLATFORM_SOURCE_INVALID');
    phase = 'evaluate';
    const observation = await runtime.page
      .locator('[data-e2e="comment-list"]')
      .filter({ visible: true })
      .evaluateAll(async (lists, expectedItem) => {
        if (lists.length > 1) throw new Error('PLATFORM_SELECTOR_AMBIGUOUS');
        const list = lists[0];
        if (!(list instanceof HTMLElement)) return { status: 'list-missing', moved: false };
        // A matching response may have preloaded while the panel was still hidden.
        // Only an exact standalone work and its unique detail region authorize
        // scrolling an ancestor that also contains the player.
        const url = new URL(location.href);
        const modal = url.searchParams.getAll('modal_id');
        const pathItem = url.pathname.match(/^\/(?:video|note)\/(\d+)\/?$/)?.[1];
        const modalPage = /^\/(?:$|search\/[^/]+\/?$|user\/[^/]+(?:\/search\/[^/]+)?\/?$)/.test(
          url.pathname,
        );
        if (
          url.origin !== 'https://www.douyin.com' ||
          url.username ||
          url.password ||
          modal.length > 1 ||
          (modal.length === 1 && modal[0] !== expectedItem) ||
          !(pathItem === expectedItem || (modalPage && modal[0] === expectedItem))
        )
          throw new Error('PLATFORM_SOURCE_INVALID');
        const standalone =
          /^\/(?:video|note)\/\d+\/?$/.test(url.pathname) &&
          url.pathname.match(/\/(\d+)\/?$/)?.[1] === expectedItem &&
          (!url.searchParams.has('modal_id') || url.searchParams.get('modal_id') === expectedItem);
        const details = Array.from(
          document.querySelectorAll('[data-e2e="video-detail"], [data-e2e="note-detail"]'),
        ).filter((node) => {
          const rect = node.getBoundingClientRect();
          return (
            rect.width > 0 && rect.height > 0 && getComputedStyle(node).visibility !== 'hidden'
          );
        });
        const detail = standalone && details.length === 1 && details[0]!.contains(list);
        const scrollable = (node: HTMLElement) =>
          node.clientHeight > 0 &&
          node.scrollHeight > node.clientHeight + 1 &&
          /auto|scroll/.test(getComputedStyle(node).overflowY);
        // Image/sidebar layouts normally scroll the list itself. Standalone videos
        // place it below the player, several levels inside the route scroll owner.
        let target: HTMLElement | null = list;
        let level = 0;
        for (; target; level++, target = target.parentElement) {
          if (target === document.body || target === document.documentElement) break;
          if (target.querySelector('[data-e2e="user-post-list"], #search-result-container')) break;
          if (
            !detail &&
            (target.matches('[data-e2e="feed-active-video"]') ||
              target.querySelector('video, [data-e2e="feed-active-video"]'))
          )
            break;
          if (scrollable(target)) {
            const before = target.scrollTop;
            const maximum = target.scrollHeight - target.clientHeight;
            // Do not scroll to the route's end: recommendations may extend beyond
            // the comments. Bring the comment list's bottom into this viewport.
            const requested = Math.max(
              before,
              Math.min(
                maximum,
                target === list
                  ? maximum
                  : before +
                      list.getBoundingClientRect().bottom -
                      (target.getBoundingClientRect().top +
                        target.clientTop +
                        target.clientHeight) +
                      64,
              ),
            );
            target.scrollTo({ top: requested, behavior: 'smooth' });
            // Read actual displacement after smooth scrolling has had time to run.
            // The caller still keeps its regular 5–6 second response/loading wait.
            await new Promise((resolve) => setTimeout(resolve, 1000));
            if (location.href !== url.href) throw new Error('PLATFORM_SOURCE_INVALID');
            const after = target.scrollTop;
            return {
              status: target.isConnected ? 'observed' : 'detached',
              container:
                target === list ? 'comment-list' : detail ? 'work-ancestor' : 'comment-panel',
              level,
              before: Math.round(before),
              requested: Math.round(requested),
              after: Math.round(after),
              client_height: target.clientHeight,
              scroll_height: target.scrollHeight,
              moved: target.isConnected && after > before + 1,
            };
          }
        }
        return { status: 'container-missing', moved: false };
      }, item);
    phase = 'post-check';
    runtime.signal.throwIfAborted();
    await runtime.check();
    console.info(
      'PLATFORM_COLLECTION_SCROLL_DIAGNOSTIC',
      JSON.stringify({
        at: new Date().toISOString(),
        item,
        ...observation,
      }),
    );
    return observation.moved;
  } catch (error) {
    try {
      console.info(
        'PLATFORM_COLLECTION_SCROLL_FAILURE_DIAGNOSTIC',
        JSON.stringify({
          at: new Date().toISOString(),
          phase,
          source,
          error: platformExecutionDiagnostic(error),
        }),
      );
    } catch {
      /* Diagnostics must preserve the original failure. */
    }
    throw error;
  }
}
