export type WaitingState = {
  id: number | string;
  deadline: number | null;
  label?: string;
  hostId?: string;
  /** Collection deadlines use performance.timeOrigin + performance.now(), scoped to this URL. */
  collectionUrl?: string;
  /** Transient confirmations disappear at their real deadline, even if cleanup is delayed. */
  removeAtDeadline?: boolean;
  appearance: typeof browserOverlayAppearance;
};

/** Passed as data so injected browser functions remain self-contained. */
export const browserOverlayAppearance = {
  hostStyle:
    'all:initial;position:fixed;top:24px;right:24px;z-index:2147483647;pointer-events:none',
  stylesheet: `
    :host { pointer-events:none }
    :host([hidden]) { display:none !important }
    :host([data-placement="top-center"]) { left:50% !important; right:auto !important;
      transform:translateX(-50%) !important }
    * { box-sizing:border-box }
    .card { position:relative; width:240px; max-width:calc(100vw - 32px); padding:14px 18px;
      overflow:hidden; color:#f8fafc; font:14px/1.5 system-ui,"Microsoft YaHei",sans-serif;
      background:linear-gradient(135deg,rgba(15,23,42,.96),rgba(30,41,59,.94));
      border:1px solid #ffffff24; border-radius:16px; box-shadow:0 8px 24px #0f172a52;
      pointer-events:none }
    .row { display:flex; align-items:center; gap:12px }
    .spinner { width:22px; height:22px; flex:none; border:2px solid #ffffff33;
      border-top-color:#93c5fd; border-radius:50%; animation:spin .8s linear infinite }
    .count { margin:6px 0 0 34px; font-size:12px; color:#cbd5e1; font-variant-numeric:tabular-nums }
    .progress { position:absolute; bottom:0; left:0; height:3px; background:#93c5fd;
      width:100%; transform-origin:left }
    @keyframes spin { to { transform:rotate(360deg) } }
    @media(prefers-reduced-motion:reduce) { .spinner { animation:none } }
    @media(max-width:480px) { :host { top:16px !important; right:16px !important } }
  `,
};

/** Runs in an isolated browser world; only a genuine user click can call its binding. */
export function renderVerificationPause(state: {
  id: string;
  phase: 'paused' | 'checking' | 'recovery' | 'recovery-checking' | 'unknown' | 'interrupted';
  binding: string;
  appearance: typeof browserOverlayAppearance;
}): void {
  for (const countdown of document.querySelectorAll('[id^="aaas-collection-wait-"]'))
    countdown.dispatchEvent(new Event('aaas-wait-ended'));
  type Host = HTMLElement & { phase?: string };
  const previous = document.getElementById(state.id) as Host | null;
  if (previous?.phase === state.phase) return;
  previous?.remove();
  if (!document.documentElement) return;
  const host = document.createElement('div') as Host;
  host.id = state.id;
  host.phase = state.phase;
  host.style.cssText = state.appearance.hostStyle;
  const root = host.attachShadow({ mode: 'closed' });
  const style = document.createElement('style');
  style.textContent =
    state.appearance.stylesheet +
    `
    button { pointer-events:auto; margin-top:12px; width:100%; padding:8px 12px;
      font:inherit; color:#f8fafc; background:#ffffff18; border:1px solid #ffffff40;
      border-radius:8px; cursor:pointer }
    button:hover { background:#ffffff28 }
    button:focus-visible { outline:2px solid #93c5fd; outline-offset:2px }
    button:disabled { opacity:.6; cursor:wait }
  `;
  const card = document.createElement('div');
  card.className = 'card';
  const label = document.createElement('div');
  label.setAttribute('role', 'status');
  label.textContent =
    state.phase === 'unknown'
      ? '未能确认发送结果，未重复发送'
      : state.phase === 'interrupted'
        ? '任务已中断，未重复执行'
        : state.phase === 'recovery' || state.phase === 'recovery-checking'
          ? '任务已暂停'
          : '任务已暂停，请先完成页面验证';
  card.append(label);
  if (['paused', 'checking', 'recovery', 'recovery-checking'].includes(state.phase)) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = '重新开始任务';
    button.disabled = state.phase === 'checking' || state.phase === 'recovery-checking';
    button.setAttribute('aria-busy', String(button.disabled));
    button.addEventListener('click', (event) => {
      if (!event.isTrusted || button.disabled) return;
      host.phase = state.phase === 'recovery' ? 'recovery-checking' : 'checking';
      button.disabled = true;
      button.setAttribute('aria-busy', 'true');
      const binding = (window as unknown as Record<string, (payload: string) => void>)[
        state.binding
      ];
      binding?.(state.id);
    });
    card.append(button);
  }
  root.append(style, card);
  document.documentElement.append(host);
}

/** Shared browser overlay. Self-contained for Playwright page.evaluate; no account data. */
export function renderBrowserWaiting(state: WaitingState | null): void {
  const key = state?.hostId ?? '__aaas_rpa_waiting__';
  type Host = HTMLElement & { cleanup?: () => void; operation?: number | string };
  const previous = document.getElementById(key) as Host | null;
  if (!state) {
    previous?.cleanup?.();
    return;
  }
  const collection = state.collectionUrl !== undefined;
  const now = () => (collection ? performance.timeOrigin + performance.now() : Date.now());
  if (
    (collection && location.href !== state.collectionUrl) ||
    ((collection || state.removeAtDeadline) && state.deadline !== null && state.deadline <= now())
  )
    return;
  if (previous?.operation === state.id) return;
  previous?.cleanup?.();
  if (!document.documentElement) return;
  const host = document.createElement('div') as Host;
  host.id = key;
  host.operation = state.id;
  if (collection) host.dataset.placement = 'top-center';
  host.style.cssText = state.appearance.hostStyle;
  const root = host.attachShadow({ mode: 'closed' });
  const style = document.createElement('style');
  style.textContent = state.appearance.stylesheet;
  const card = document.createElement('div');
  card.className = 'card';
  const row = document.createElement('div');
  row.className = 'row';
  const spinner = document.createElement('span');
  spinner.className = 'spinner';
  spinner.setAttribute('aria-hidden', 'true');
  const label = document.createElement('span');
  label.setAttribute('role', 'status');
  label.textContent =
    state.label ?? (state.deadline === null ? '正在加载，请稍候' : '正在等待，请稍候');
  row.append(spinner, label);
  card.append(row);
  let timer: ReturnType<typeof setInterval> | undefined;
  host.cleanup = () => {
    if (timer !== undefined) clearInterval(timer);
    window.removeEventListener('pagehide', host.cleanup!);
    host.remove();
  };
  host.addEventListener('aaas-wait-ended', host.cleanup, { once: true });
  window.addEventListener('pagehide', host.cleanup, { once: true });
  root.append(style, card);
  document.documentElement.append(host);
  if (state.deadline !== null) {
    const count = document.createElement('div');
    count.className = 'count';
    const progress = document.createElement('div');
    progress.className = 'progress';
    progress.setAttribute('aria-hidden', 'true');
    card.append(count, progress);
    const total = Math.max(1, state.deadline - now());
    const update = () => {
      const remaining = Math.max(0, state.deadline! - now());
      if (
        !host.isConnected ||
        (collection && location.href !== state.collectionUrl) ||
        (!remaining && (collection || state.removeAtDeadline))
      ) {
        host.cleanup?.();
        return;
      }
      count.textContent = `剩余 ${(remaining / 1000).toFixed(1)} 秒`;
      progress.style.transform = `scaleX(${Math.min(1, remaining / total)})`;
      if (!remaining && timer !== undefined) clearInterval(timer);
    };
    timer = setInterval(update, 100);
    update();
  }
}
