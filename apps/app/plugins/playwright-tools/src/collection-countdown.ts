import { randomUUID } from 'node:crypto';
import type { Page } from 'playwright';
import { browserOverlayAppearance, renderBrowserWaiting } from './browser-waiting.js';

export type CollectionWaitPhase =
  | '准备搜索'
  | '切换视频前'
  | '读取作品列表前'
  | '作品已打开'
  | '读取评论前'
  | '已返回列表'
  | '加载评论'
  | '填写回复前'
  | '发送前'
  | '发送间隔'
  | '打开私信前'
  | '私信已打开'
  | '填写私信前'
  | '发送后停留'
  | '正在打开私信';

/** Cosmetic only: browser rendering must never gate the task's actual timer. */
export function showCollectionCountdown(
  page: Page,
  until: number | null,
  phase: CollectionWaitPhase,
): () => void {
  const id = `aaas-collection-wait-${randomUUID()}`;
  const url = page.url();
  const render = Promise.resolve()
    .then(() =>
      page.evaluate(renderBrowserWaiting, {
        id,
        hostId: id,
        deadline: until,
        collectionUrl: url,
        label: phase,
        appearance: browserOverlayAppearance,
      }),
    )
    .catch(() => {});
  return () => {
    // Queue after this instance's insertion, including cancellation during insertion.
    // If the page has gone away its own timer and document are already gone.
    void render
      .then(() =>
        page.evaluate(
          (id) => document.getElementById(id)?.dispatchEvent(new Event('aaas-wait-ended')),
          id,
        ),
      )
      .catch(() => {});
  };
}
