import { setTimeout as delay } from 'node:timers/promises';
import type { ChainRuntime } from 'playwright-tools/runtime';
import { boundedOperation } from 'playwright-tools/runtime';
import { douyinGuideWork } from './douyin-guide.js';

/** Executed in the owned document. No platform globals or stored preferences change. */
function retainMedia(input: { href: string; item: string; standalone: boolean }) {
  let root: Element | undefined;
  let failure: string | null = null;
  let released = false;
  let pauses = 0;
  let ended = 0;
  let mediaCount = 0;
  const visible = (node: Element) => {
    const rect = node.getBoundingClientRect();
    const style = getComputedStyle(node);
    return (
      rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none'
    );
  };
  const matches = () => {
    // The initial URL passed both strict source checks. Recheck atomically
    // inside every callback, including before touching an event's media node.
    const url = new URL(location.href);
    const original = new URL(input.href);
    const modal = url.searchParams.getAll('modal_id');
    return (
      !url.username &&
      !url.password &&
      url.origin === original.origin &&
      url.pathname === original.pathname &&
      modal.length <= 1 &&
      (!modal.length || modal[0] === input.item) &&
      (input.standalone || modal[0] === input.item)
    );
  };
  const observeRoot = () => {
    if (!matches()) {
      failure = 'PLATFORM_SOURCE_INVALID';
      return undefined;
    }
    const active = [...document.querySelectorAll('[data-e2e="feed-active-video"]')].filter(visible);
    const details = [
      ...document.querySelectorAll('[data-e2e="video-detail"], [data-e2e="note-detail"]'),
    ].filter(visible);
    if (active.length > 1 || details.length > 1) {
      failure = 'PLATFORM_SELECTOR_AMBIGUOUS';
      return undefined;
    }
    if (
      active[0] &&
      details[0] &&
      !active[0].contains(details[0]) &&
      !details[0].contains(active[0])
    ) {
      failure = 'PLATFORM_SOURCE_INVALID';
      return undefined;
    }
    // A related detail/active wrapper may hydrate later for the same work.
    // Keep the original root only while it remains one of the unique roots.
    if (root?.isConnected && (root === active[0] || root === details[0])) return root;
    return active[0] ?? details[0];
  };
  const pause = (media: HTMLMediaElement) => {
    if (!matches() || !root?.isConnected || !root.contains(media)) return;
    if (media.ended) ended++;
    if (!media.paused) {
      media.pause();
      pauses++;
    }
  };
  const observer = new MutationObserver((changes) => {
    if (released || failure) return;
    // Comment rows change frequently. Only media insertions need a refresh.
    if (
      changes.some((change) =>
        [...change.addedNodes].some(
          (node) =>
            node instanceof Element &&
            (node.matches('video, audio') || node.querySelector('video, audio')),
        ),
      )
    )
      refresh();
  });
  const refresh = () => {
    if (released || failure) return false;
    const current = observeRoot();
    if (!current) return false;
    if (root && current !== root) {
      // A new root cannot inherit ownership merely because the old URL lingers.
      failure = 'PLATFORM_SOURCE_INVALID';
      return false;
    }
    if (!root) {
      root = current;
      observer.observe(root, { childList: true, subtree: true });
    }
    const media = [...root.querySelectorAll('video, audio')].filter(
      (node): node is HTMLMediaElement => node instanceof HTMLMediaElement,
    );
    mediaCount = media.length;
    for (const node of media) pause(node);
    return true;
  };
  const playing = (event: Event) => {
    if (released || failure || !(event.target instanceof HTMLMediaElement)) return;
    // This listener observes events only; refresh/pause may touch the selected
    // root alone, even when another player emits an event in this document.
    if (!root?.contains(event.target)) return;
    if (refresh()) pause(event.target);
  };
  const dispose = () => {
    if (released) return;
    released = true;
    observer.disconnect();
    document.removeEventListener('play', playing, true);
    document.removeEventListener('playing', playing, true);
    window.removeEventListener('pagehide', dispose);
    root = undefined;
  };
  document.addEventListener('play', playing, true);
  document.addEventListener('playing', playing, true);
  window.addEventListener('pagehide', dispose, { once: true });
  refresh();
  const snapshot = () => ({ failure, released, media_count: mediaCount, pauses, ended });
  return {
    inspect() {
      const ready = refresh();
      return { ready, ...snapshot() };
    },
    dispose() {
      dispose();
      return snapshot();
    },
  };
}

export async function retainDouyinItem(runtime: ChainRuntime, item: string) {
  const { page, signal } = runtime;
  signal.throwIfAborted();
  const href = page.url();
  if (!douyinGuideWork(href, item)) throw new Error('PLATFORM_SOURCE_INVALID');
  const installation = page.evaluateHandle(retainMedia, {
    href,
    item,
    standalone: /^\/(?:video|note)\/\d+\/?$/.test(new URL(href).pathname),
  });
  const cleanup = async (handle: Awaited<typeof installation>) => {
    // No runtime.check here: cancellation/verification must not block cleanup.
    const pending = handle
      .evaluate((guard) => guard.dispose())
      .then((state) => {
        console.info(
          'PLATFORM_COLLECTION_MEDIA_DIAGNOSTIC',
          JSON.stringify({
            at: new Date().toISOString(),
            phase: 'released',
            ...state,
          }),
        );
      })
      .catch(() => {})
      .then(() => handle.dispose().catch(() => {}));
    // The pending cleanup remains attached even when the renderer is stalled.
    await boundedOperation(pending, 1000, 'PLATFORM_SOURCE_INVALID').catch(() => {});
  };
  const budget = () => Math.max(1, Math.min(2000, runtime.remaining()));
  const handle = await boundedOperation(
    installation,
    budget(),
    'PLATFORM_SOURCE_INVALID',
    signal,
  ).catch((error: unknown) => {
    // A raced timeout does not cancel injection. Retain its late disposer.
    void installation.then(cleanup).catch(() => {});
    signal.throwIfAborted();
    if (error instanceof Error && error.message === 'PLATFORM_SELECTOR_AMBIGUOUS') throw error;
    throw new Error('PLATFORM_SOURCE_INVALID');
  });
  let disposed = false;
  const dispose = async () => {
    if (disposed) return;
    disposed = true;
    await cleanup(handle);
  };
  const inspect = async () => {
    try {
      return await boundedOperation(
        handle.evaluate((guard) => guard.inspect()),
        budget(),
        'PLATFORM_SOURCE_INVALID',
        signal,
      );
    } catch {
      signal.throwIfAborted();
      // A destroyed document/handle cannot prove ownership of the old work.
      throw new Error('PLATFORM_SOURCE_INVALID');
    }
  };
  const check = async () => {
    signal.throwIfAborted();
    if (!douyinGuideWork(page.url(), item)) throw new Error('PLATFORM_SOURCE_INVALID');
    const state = await inspect();
    signal.throwIfAborted();
    if (state.failure) throw new Error(state.failure);
    if (disposed || state.released || !state.ready) throw new Error('PLATFORM_SOURCE_INVALID');
  };
  try {
    const deadline = performance.now() + Math.max(1, Math.min(2000, runtime.remaining()));
    for (;;) {
      signal.throwIfAborted();
      const state = await inspect();
      if (!douyinGuideWork(page.url(), item) || state.released)
        throw new Error('PLATFORM_SOURCE_INVALID');
      if (state.failure) throw new Error(state.failure);
      if (state.ready) {
        signal.throwIfAborted();
        console.info(
          'PLATFORM_COLLECTION_MEDIA_DIAGNOSTIC',
          JSON.stringify({
            at: new Date().toISOString(),
            phase: 'retained',
            ...state,
          }),
        );
        return { check, dispose };
      }
      if (performance.now() >= deadline) throw new Error('PLATFORM_SOURCE_INVALID');
      await delay(100, undefined, { signal });
    }
  } catch (error) {
    await dispose();
    throw error;
  }
}
