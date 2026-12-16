import {
  pauseInteraction,
  permittedPlatformUrl,
  type ChainRuntime,
} from 'playwright-tools/runtime';

/** Only a guide on the selected work may be dismissed, never a login or challenge page. */
export function douyinGuideWork(url: string, item: string): boolean {
  if (!/^\d{1,32}$/.test(item) || !permittedPlatformUrl('douyin', url)) return false;
  const parsed = new URL(url);
  if (parsed.origin !== 'https://www.douyin.com') return false;
  const pathItem = parsed.pathname.match(/^\/(?:video|note)\/(\d+)\/?$/)?.[1];
  const modal = parsed.searchParams.getAll('modal_id');
  if (modal.length > 1 || (modal.length === 1 && modal[0] !== item)) return false;
  // Searching from a profile keeps /user/<id>/search/<query> as the viewer host.
  // It still needs exactly one modal ID matching the selected search result.
  const modalPage = /^\/(?:$|search\/[^/]+\/?$|user\/[^/]+(?:\/search\/[^/]+)?\/?$)/.test(
    parsed.pathname,
  );
  return pathItem === item || (modalPage && modal[0] === item);
}

/** Close only the reference implementation's exact guide using its own acknowledgement. */
export async function dismissDouyinGuide(
  runtime: ChainRuntime,
  item: string,
  waitMs = 0,
): Promise<boolean> {
  const { page, signal } = runtime;
  const now = () => runtime.activeNow?.() ?? performance.now();
  const started = now();
  let checkElapsed = 0;
  let stage: 'inspect' | 'button' | 'pause' | 'click' | 'confirm' = 'inspect';
  let clickAttempted = false;
  const uiElapsed = () => Math.max(0, now() - started - checkElapsed);
  const remaining = () => {
    signal.throwIfAborted();
    const budget = Math.min(3500 - uiElapsed(), runtime.remaining() - 4500);
    if (budget <= 0) throw new Error('PLATFORM_GUIDE_UNCONFIRMED');
    return budget;
  };
  const check = async () => {
    signal.throwIfAborted();
    const checkStarted = now();
    try {
      // Risk/ownership checks may await manual verification. Neither they nor
      // their normal cost consume the short guide interaction allowance.
      await runtime.check();
    } finally {
      checkElapsed += Math.max(0, now() - checkStarted);
    }
    signal.throwIfAborted();
    if (runtime.remaining() <= 0) throw new Error('SEND_EXPIRED');
    if (!douyinGuideWork(page.url(), item)) throw new Error('PLATFORM_SOURCE_IDENTITY_MISMATCH');
  };
  const masks = page.locator('[data-e2e="recommend-guide-mask"]').filter({ visible: true });
  const buttons = masks
    .getByRole('button', { name: '我知道了', exact: true })
    .filter({ visible: true });
  let maskCount = 0;
  let buttonCount = 0;
  const closed = async () => {
    signal.throwIfAborted();
    maskCount = await masks.count();
    // A click can already have taken effect when its action wait expires.
    // Recheck ownership and the page after any manual verification before
    // accepting that fact; an exhausted guide timer is not a task failure.
    await check();
    maskCount = await masks.count();
    if (maskCount !== 0) return false;
    buttonCount = 0;
    return true;
  };
  const observe = (phase: 'guide-detected' | 'guide-dismissed' | 'guide-unavailable') => {
    try {
      runtime.observeComments?.({ phase, guide_masks: maskCount, guide_buttons: buttonCount });
    } catch {
      // Observations never authorize the click or replace its failure.
    }
  };
  const diagnostic = (phase: 'dismissed' | 'unavailable', error?: unknown) => {
    console.info(
      'PLATFORM_GUIDE_DIAGNOSTIC',
      JSON.stringify({
        at: new Date().toISOString(),
        phase,
        stage,
        ui_elapsed_ms: Math.round(uiElapsed()),
        check_elapsed_ms: Math.round(checkElapsed),
        guide_masks: maskCount,
        guide_buttons: buttonCount,
        click_attempted: clickAttempted,
        code:
          error instanceof Error && /^[A-Z_]{1,80}$/.test(error.message)
            ? error.message
            : error instanceof Error && error.name === 'TimeoutError'
              ? 'UI_TIMEOUT'
              : error === undefined
                ? undefined
                : 'OPERATION_FAILED',
      }),
    );
  };
  try {
    signal.throwIfAborted();
    // Do not turn a harmless absent guide into a failure near the item deadline.
    if (runtime.remaining() <= 4500 && (await masks.count()) === 0) return false;
    await check();
    if (waitMs > 0 && (await masks.count()) === 0) {
      try {
        await masks.first().waitFor({ state: 'visible', timeout: Math.min(waitMs, remaining()) });
      } catch (error) {
        if (!(error instanceof Error) || error.name !== 'TimeoutError') throw error;
      }
    }
    maskCount = await masks.count();
    if (maskCount === 0) return false;
    await check();
    buttonCount = await buttons.count();
    observe('guide-detected');
    stage = 'button';
    if (maskCount === 1 && buttonCount === 0) {
      try {
        await buttons.first().waitFor({ state: 'visible', timeout: Math.min(700, remaining()) });
      } catch (error) {
        if (!(error instanceof Error) || error.name !== 'TimeoutError') throw error;
      }
      await check();
      maskCount = await masks.count();
      if (maskCount === 0) return false;
      buttonCount = await buttons.count();
    }
    if (maskCount !== 1 || buttonCount !== 1) throw new Error('PLATFORM_GUIDE_UNCONFIRMED');
    stage = 'pause';
    remaining();
    await pauseInteraction({ ...runtime, check }, 500, 800);
    await check();
    // The guide can disappear on its own during the pause. Never click a replacement dialog.
    if ((await masks.count()) === 0) return false;
    if ((await masks.count()) !== 1 || (await buttons.count()) !== 1)
      throw new Error('PLATFORM_GUIDE_UNCONFIRMED');
    try {
      stage = 'click';
      const clickBudget = remaining();
      clickAttempted = true;
      // Await Playwright's own action timeout so no click remains pending
      // when the read-only confirmation or the next task action starts.
      await buttons.click({ timeout: Math.min(1200, clickBudget) });
    } catch (error) {
      // A click can take effect before its action wait times out. Never click twice.
      stage = 'confirm';
      if (!(await closed())) throw error;
    }
    stage = 'confirm';
    if (!(await closed())) {
      try {
        await masks.first().waitFor({ state: 'hidden', timeout: Math.min(1200, remaining()) });
      } catch (error) {
        if (!(await closed())) throw error;
      }
      if (!(await closed())) throw new Error('PLATFORM_GUIDE_UNCONFIRMED');
    }
    observe('guide-dismissed');
    diagnostic('dismissed');
    return true;
  } catch (error) {
    observe('guide-unavailable');
    diagnostic('unavailable', error);
    throw error;
  }
}
