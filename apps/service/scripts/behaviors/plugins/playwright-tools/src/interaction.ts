import { setTimeout as delay } from 'node:timers/promises';
import { showCollectionCountdown, type CollectionWaitPhase } from './collection-countdown.js';
import type { ChainRuntime } from './types.js';

/** Allow the previous UI action to settle without blocking cancellation or task expiry. */
export async function pauseInteraction(
  runtime: Pick<ChainRuntime, 'signal' | 'check' | 'remaining'>,
  minimum = 500,
  maximum = 1500,
): Promise<void> {
  await waitInteraction(runtime, minimum, maximum);
}

export async function pauseCollectionInteraction(
  runtime: Pick<ChainRuntime, 'page' | 'signal' | 'check' | 'remaining'>,
  minimum: number,
  maximum: number,
  phase: CollectionWaitPhase,
): Promise<void> {
  await waitInteraction(runtime, minimum, maximum, (until) =>
    showCollectionCountdown(runtime.page, until, phase),
  );
}

async function waitInteraction(
  runtime: Pick<ChainRuntime, 'signal' | 'check' | 'remaining'>,
  minimum: number,
  maximum: number,
  display?: (until: number) => () => void,
): Promise<void> {
  await runtime.check();
  runtime.signal.throwIfAborted();
  const duration = minimum + Math.floor(Math.random() * (maximum - minimum + 1));
  if (runtime.remaining() <= duration) throw new Error('SEND_EXPIRED');
  const until = performance.timeOrigin + performance.now() + duration;
  const timer = delay(duration, undefined, { signal: runtime.signal });
  let clear: (() => void) | undefined;
  try {
    try {
      clear = display?.(until);
    } catch {
      // A detached or unsupported page must not interrupt a valid wait.
    }
    await timer;
  } finally {
    clear?.();
  }
  await runtime.check();
  runtime.signal.throwIfAborted();
  if (runtime.remaining() <= 0) throw new Error('SEND_EXPIRED');
}
