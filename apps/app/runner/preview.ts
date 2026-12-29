import type { CDPSession, Page } from 'playwright';

// One Chrome screencast per visible task. Sampling never changes device metrics,
// the viewport or page focus. The desktop consumes only the newest frame.
export function taskPreview(page: Page, platform: 'douyin' | 'kuaishou' | 'xhs', active: () => boolean) {
  let stream: CDPSession | undefined;
  let pending: Promise<void> | undefined;
  let expiry: NodeJS.Timeout | undefined;
  let blocked = false;
  let lastSent = -Infinity;
  let latest: string | undefined;
  const available = () => active() && !page.isClosed() && (
    platform === 'xhs' ? page.url().startsWith('https://www.xiaohongshu.com/') :
    page.url().startsWith('https://www.' + platform + '.com/') ||
    page.url().startsWith('https://live.' + platform + '.com/')
  );

  function send(data: string) {
    if (blocked) return;
    blocked = !process.stdout.write(data + '\n');
    if (blocked) process.stdout.once('drain', () => { blocked = false; });
  }

  function stop() {
    clearTimeout(expiry);
    expiry = undefined;
    latest = undefined;
    const session = stream;
    stream = undefined;
    if (!session) return;
    // A later subscription must wait for stop, but acquisition never waits for it.
    pending = session.send('Page.stopScreencast').catch(() => undefined)
      .then(() => session.detach()).catch(() => undefined)
      .finally(() => { pending = undefined; });
  }

  function failed(session: CDPSession) {
    if (session !== stream) return;
    send('frame-error');
    stop();
  }

  async function start() {
    const session = await page.context().newCDPSession(page);
    if (!expiry || !available()) {
      await session.detach();
      return;
    }
    stream = session;
    session.on('Page.screencastFrame', ({ data, sessionId }) => {
      // Always release Chrome's buffer, including frames discarded by the sampler.
      void session.send('Page.screencastFrameAck', { sessionId }).catch(() => failed(session));
      if (stream !== session) return;
      if (!available() || data.length > 700_000) return failed(session);
      latest = data;
    });
    await session.send('Page.startScreencast', {
      format: 'jpeg', quality: 55, maxWidth: 640, maxHeight: 480, everyNthFrame: 2,
    });
  }

  page.once('close', stop);
  return (operation: 'focus' | 'preview' | 'preview-off') => {
    if (operation === 'preview-off') return stop();
    if (!available()) {
      send(operation === 'focus' ? 'focus-error' : 'frame-error');
      return stop();
    }
    if (operation === 'focus') {
      void page.bringToFront().catch(() => send('focus-error'));
      return;
    }
    // A lost window or a stalled renderer cannot leave a stream running.
    clearTimeout(expiry);
    expiry = setTimeout(stop, 1800).unref();
    if (!stream && !pending) {
      const request = start();
      pending = request;
      void request.catch(() => {
        send('frame-error');
        stop();
      }).finally(() => { if (pending === request) pending = undefined; });
    }
    const now = performance.now();
    if (latest && !blocked && now - lastSent >= 240) {
      send('jpeg:' + latest);
      latest = undefined;
      lastSent = now;
    }
  };
}
