import { setTimeout as delay } from 'node:timers/promises';
import type { Locator } from 'playwright';
import type { ChainDefinition, ChainRuntime } from './types.js';
import { CommentUnavailable } from './comment-fallback.js';

/** The reply click can mount the composer asynchronously. Never pick an arbitrary editor. */
export async function replyInput(
  runtime: ChainRuntime,
  chain: ChainDefinition,
  list?: Locator,
): Promise<Locator> {
  const visibleInput = runtime.page.locator(chain.replyInput).filter({ visible: true });
  // Editors can be siblings of the list in both the side card and bottom panel.
  // Use the nearest common container; never fall back to the whole document.
  const root = list
    ?.locator('xpath=ancestor-or-self::*[not(self::body) and not(self::html)]')
    .filter({ has: visibleInput })
    .last();
  const input = root ? root.locator(chain.replyInput).filter({ visible: true }) : visibleInput;
  const deadline = performance.now() + Math.min(3000, runtime.remaining());
  do {
    await runtime.check();
    runtime.signal.throwIfAborted();
    if (runtime.remaining() <= 0) throw new Error('SEND_EXPIRED');
    if (list && (await list.count()) !== 1) throw new Error('PLATFORM_SELECTOR_AMBIGUOUS');
    if (
      root &&
      chain.replyList &&
      (await root.locator(chain.replyList).filter({ visible: true }).count()) > 1
    )
      throw new Error('PLATFORM_SELECTOR_AMBIGUOUS');
    const count = await input.count();
    if (count > 1) throw new Error('PLATFORM_SELECTOR_AMBIGUOUS');
    if (count === 1 && (await input.isEditable())) return input;
    if (performance.now() >= deadline) break;
    await delay(100, undefined, { signal: runtime.signal });
  } while (performance.now() < deadline);
  await runtime.check();
  runtime.signal.throwIfAborted();
  if (runtime.remaining() <= 0) throw new Error('SEND_EXPIRED');
  if ((await input.count()) > 1) throw new Error('PLATFORM_SELECTOR_AMBIGUOUS');
  throw new CommentUnavailable('input');
}
