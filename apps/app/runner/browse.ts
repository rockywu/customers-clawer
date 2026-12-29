import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { Page } from 'playwright';

export type Destination = { mode: 'peer' | 'live' | 'profile'; url: string };

// Each new page (even a reload of the same URL) gets a new offer. The
// desktop can request or acknowledge that offer, never supply a destination.
export function pickerBridge(write: (line: string) => void) {
  let current = { url: '', token: '', selected: false };
  let navigation = -1;
  let requested = false;
  let applied = false;
  function publish() {
    write('picker:' + JSON.stringify(current) + '\n');
  }
  return {
    command(line: string) {
      if (!current.token) return;
      if (line === 'pick:' + current.token && !current.selected) requested = true;
      if (line === 'applied:' + current.token && current.selected) applied = true;
    },
    offer(url: string, revision: number) {
      if (current.selected) return false;
      if (url !== current.url || navigation !== revision) {
        navigation = revision;
        current = { url, token: url ? randomUUID() : '', selected: false };
        requested = false;
        publish();
      }
      const click = requested;
      requested = false;
      return click;
    },
    async confirm(url: string, check: () => Promise<void>, signal: AbortSignal) {
      if (!current.token || current.url !== url) throw Error('BROWSE_CHANGED');
      current.selected = true;
      publish();
      const deadline = performance.now() + 20000;
      while (!applied) {
        if (performance.now() >= deadline) throw Error('BROWSE_ACK_TIMEOUT');
        await delay(200, undefined, { signal });
        await check();
      }
    },
  };
}

export async function browse(page: Page, destination: Destination, signal: AbortSignal,
  check: () => Promise<void>, report: (stage: string) => void, bridge: ReturnType<typeof pickerBridge>, verificationRevision: () => number) {
  const { mode, url } = destination;
  // A risk scan can straddle a user-initiated main-frame navigation.
  // Retry the whole scan on the new document, never treat a lost context as clear.
  async function checkPage() {
    for (let attempt = 0; ; attempt++) {
      try {
        await check();
        return;
      } catch (error) {
        signal.throwIfAborted();
        if (attempt >= 2 || page.isClosed() || !(error instanceof Error) ||
            !/Execution context was destroyed|Cannot find context with specified id/.test(error.message)) throw error;
        await delay(150, undefined, { signal });
      }
    }
  }
  if (mode === 'profile') {
    report('正在打开客户主页');
    const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
    if (!response?.ok()) throw Error('BROWSE_UNAVAILABLE');
    report('正在查看客户主页');
    while (page.context().pages().length) {
      await check();
      await delay(800, undefined, { signal });
    }
    return;
  }
  const { chooseDouyinTarget } = await import(new URL('./workflow-platform.mjs',import.meta.url).href);
  const name = mode === 'peer' ? '主页' : '直播间';
  let stage = '';
  function update(text: string) {
    if (stage !== text) report(stage = text);
  }
  update('正在打开抖音搜索');
  await chooseDouyinTarget({
    page, mode, signal, check: checkPage, verificationRevision, searchUrl: url, offer: bridge.offer,
    selected: (target: string) => bridge.confirm(target, checkPage, signal),
    diagnostic(state: string, detail?: Record<string, unknown>) {
      if (state === 'search_ready' || state === 'category_restored')
        update('请在 Chrome 打开' + name + '，点击右上角「选择此' + name + '」');
      if (state === 'list_restore_started') update('正在返回直播搜索结果');
      if (state === 'availability' && detail?.detail_page) {
        if (detail.ended) update('直播已结束，请选择正在直播的房间');
        else if (!detail.room_evidence) update('等待平台确认当前房间正在直播');
        else if (!detail.playing) update('请在 Chrome 播放当前直播');
        else update('请点击 Chrome 右上角「选择此直播间」');
      }
      if (state === 'selected') update('正在回填' + name + '链接');
      if (state === 'filled') update('链接已回填，正在关闭查找窗口');
    },
  });
}
