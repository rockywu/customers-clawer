// Internal handoff only: the first chat must stop before its owner opens a new one.
export class DouyinInboxReentryNeeded extends Error {
  constructor() {
    super('PLATFORM_MESSAGE_INPUT_UNAVAILABLE');
  }
}

export const DOUYIN_INBOX_REENTRY_MIN_REMAINING_MS = 15000;

/** Only the provider's full direct-conversation key identifies a list item. */
export function isDouyinDirectConversation(
  value: unknown,
  self: string,
  peer: string,
): value is string {
  if (typeof value !== 'string' || !/^\d{1,4}:1:[1-9]\d{0,19}:[1-9]\d{0,19}$/.test(value))
    return false;
  const [, , left, right] = value.split(':');
  return self !== peer && ((left === self && right === peer) || (left === peer && right === self));
}

/** Read explicit conversation fields from the row/composer's own props. */
export function douyinConversationPropIds(props: Record<string, unknown>): string[] {
  const ids = new Set<string>();
  const add = (id: unknown) => {
    if (typeof id === 'string' && /^\d{1,4}:\d{1,4}:\d{1,20}:\d{1,20}$/.test(id)) ids.add(id);
  };
  const fields = ['conversationId', 'conversationID', 'conversation_id', 'con_id'] as const;
  for (const key of fields) add(props[key]);
  for (const key of ['conversation', 'item', 'data', 'session'] as const) {
    const value = props[key];
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
    const model = value as Record<string, unknown>;
    add(model.id);
    for (const field of fields) add(model[field]);
  }
  return [...ids];
}

type InboxArgs = {
  self: string;
  peer: string;
  expected?: string;
  documentKey: string;
  secUid: string;
  deadline: number;
  action: 'open' | 'verify' | 'arm' | 'disarm';
  editorSelector: string;
};

function inboxEntry(
  arg: InboxArgs,
  direct: typeof isDouyinDirectConversation,
  propIds: typeof douyinConversationPropIds,
) {
  type Props = Record<string, unknown>;
  type Fiber = {
    tag?: number;
    key?: unknown;
    stateNode?: unknown;
    memoizedProps?: Props;
    return?: Fiber;
    alternate?: Fiber;
  };
  const inDocument = () =>
    Date.now() < arg.deadline &&
    location.origin === 'https://www.douyin.com' &&
    location.pathname === `/user/${arg.secUid}` &&
    Reflect.get(globalThis, arg.documentKey) === document;
  const visible = (node: HTMLElement) =>
    node.isConnected &&
    node.getClientRects().length > 0 &&
    getComputedStyle(node).visibility === 'visible';
  const panels = () =>
    [...document.querySelectorAll<HTMLElement>('[data-e2e="im-dialog"]')].filter(visible);
  const editors = () =>
    [...document.querySelectorAll<HTMLElement>(arg.editorSelector)].filter(visible);
  const rowSelector = '[data-e2e="conversation-item"]';
  const react = <T>(node: HTMLElement, prefix: string): T | undefined => {
    const key = Object.keys(node).find((key) => key.startsWith(prefix));
    return key ? (Reflect.get(node, key) as T | undefined) : undefined;
  };
  const committedFiber = (node: HTMLElement) => {
    const attached = react<Fiber>(node, '__reactFiber$');
    const isCommitted = (fiber: Fiber | undefined) => {
      if (!fiber || fiber.stateNode !== node) return false;
      let root = fiber;
      for (let depth = 0; root.return && depth < 100; depth++) root = root.return;
      return (
        root.tag === 3 && !root.return && (root.stateNode as { current?: Fiber })?.current === root
      );
    };
    // A recycled host node can still point at the previous React render.
    // Only use an unambiguous branch rooted in the committed tree.
    const original = isCommitted(attached);
    const alternate = isCommitted(attached?.alternate);
    if (original === alternate) return undefined;
    return original ? attached : attached?.alternate;
  };
  const evidence = (node: HTMLElement, boundary: HTMLElement, listRow = false) => {
    const ids = new Set<string>();
    let selected = node.getAttribute('aria-selected') === 'true';
    const add = (id: unknown) => {
      if (typeof id === 'string' && /^\d{1,4}:\d{1,4}:\d{1,20}:\d{1,20}$/.test(id)) ids.add(id);
    };
    const from = (props: Props | undefined) => {
      if (!props) return;
      const values = propIds(props);
      for (const value of values) add(value);
      if (values.length) selected ||= props.selected === true || props.isSelected === true;
    };
    add(node.getAttribute('data-conversation-id'));
    add(node.getAttribute('data-session-id'));
    from(react<Props>(node, '__reactProps$'));
    // Read only the component owning this host node. For a composer, callers
    // walk DOM ancestors separately; list-wide props must never identify a row.
    let fiber = committedFiber(node);
    for (let depth = 0; fiber && depth < 12; depth++, fiber = fiber.return) {
      if (
        fiber.stateNode === boundary ||
        (fiber.stateNode instanceof HTMLElement && fiber.stateNode !== node)
      )
        break;
      if (listRow) add(fiber.key);
      from(fiber.memoizedProps);
    }
    return { ids, selected };
  };
  const rowEvidence = (row: HTMLElement, panel: HTMLElement) => {
    const result = evidence(row, panel, true);
    // Some layouts put the marker on the content inside the actual row.
    // Never take identity from a list container or from another row.
    let node = row.parentElement;
    for (let depth = 0; node && node !== panel && depth < 3; depth++, node = node.parentElement) {
      const nested = node.querySelectorAll(rowSelector);
      if (
        node.matches(`${rowSelector}, ul, ol, [role="list"], [role="listbox"]`) ||
        nested.length !== 1 ||
        nested[0] !== row
      )
        break;
      if (
        !node.matches('button, [role="button"], [role="option"], [role="listitem"]') &&
        typeof react<Props>(node, '__reactProps$')?.onClick !== 'function'
      )
        continue;
      const enclosing = evidence(node, panel);
      for (const id of enclosing.ids) result.ids.add(id);
      result.selected ||= enclosing.selected;
      break;
    }
    return result;
  };
  const scan = (panel: HTMLElement) => {
    const nodes = panel.querySelectorAll<HTMLElement>(rowSelector);
    if (nodes.length > 1000) return null;
    const rows: { node: HTMLElement; id: string }[] = [];
    const active = new Set<string>();
    let visibleRows = 0;
    let identifiedRows = 0;
    for (const node of nodes) {
      if (!(node instanceof HTMLElement) || !visible(node)) continue;
      visibleRows++;
      const { ids, selected } = rowEvidence(node, panel);
      if (ids.size) identifiedRows++;
      if (selected) for (const id of ids) active.add(id);
      if (ids.size > 1 && [...ids].some((id) => direct(id, arg.self, arg.peer))) return null;
      const [id] = ids;
      if (
        ids.size === 1 &&
        direct(id, arg.self, arg.peer) &&
        (!arg.expected || id === arg.expected) &&
        !node.closest('a, input, [contenteditable], [role="menuitem"], form')
      )
        rows.push({ node, id });
    }
    return { rows, active, visibleRows, identifiedRows };
  };
  const current = () => {
    if (!inDocument()) return null;
    const roots = panels();
    const inputs = editors();
    const panel = roots[0],
      editor = inputs[0];
    if (
      roots.length !== 1 ||
      inputs.length !== 1 ||
      !panel ||
      !editor ||
      !panel.contains(editor) ||
      !editor.isContentEditable
    )
      return null;
    const state = scan(panel);
    if (!state) return null;
    const composerIds = new Set<string>();
    for (let node: HTMLElement | null = editor; node && node !== panel; node = node.parentElement) {
      if (node.matches(rowSelector)) return null;
      if (node.querySelector(rowSelector)) break;
      const { ids } = evidence(node, panel);
      for (const id of ids) composerIds.add(id);
    }
    // List highlighting alone can change before the composer is rebound.
    if (!arg.expected || composerIds.size !== 1 || !composerIds.has(arg.expected)) return null;
    state.active.add(arg.expected);
    return state.active.size === 1 ? editor : null;
  };
  const guardKey = `${arg.documentKey}_inbox_guard`;
  if (arg.action === 'disarm') {
    const remove = Reflect.get(globalThis, guardKey);
    if (typeof remove === 'function') remove();
    return { state: 'disarmed' as const };
  }
  if (!inDocument()) return { state: 'unavailable' as const };
  if (arg.action !== 'open') {
    const editor = current();
    if (!editor) return { state: 'unconfirmed' as const };
    if (arg.action === 'arm') {
      if (Reflect.has(globalThis, guardKey)) return { state: 'unconfirmed' as const };
      // React can reuse one input element when switching conversations. Check
      // again at Enter itself so a stale handle cannot submit in another chat.
      const guard = (event: KeyboardEvent) => {
        if (event.key !== 'Enter') return;
        let allowed = false;
        try {
          allowed = event.target === editor && current() === editor;
        } finally {
          if (!allowed) {
            event.preventDefault();
            event.stopImmediatePropagation();
          }
        }
      };
      const remove = () => {
        window.removeEventListener('keydown', guard, true);
        Reflect.deleteProperty(globalThis, guardKey);
      };
      Reflect.set(globalThis, guardKey, remove);
      window.addEventListener('keydown', guard, true);
    }
    return { state: 'confirmed' as const };
  }
  if (editors().length !== 0) return { state: 'input-present' as const };
  const roots = panels();
  const panel = roots[0];
  if (roots.length !== 1 || !panel) return { state: 'no-panel' as const };
  const state = scan(panel);
  if (!state || state.rows.length > 1) return { state: 'ambiguous' as const };
  const match = state.rows[0];
  if (!match)
    return {
      state: state.visibleRows && !state.identifiedRows ? 'row-identity-unavailable' : 'waiting',
      visibleRows: state.visibleRows,
      identifiedRows: state.identifiedRows,
    } as const;
  const rect = match.node.getBoundingClientRect();
  const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
  if (
    !hit ||
    !match.node.contains(hit) ||
    match.node.closest('[aria-disabled="true"], :disabled, [inert]')
  )
    return { state: 'not-clickable' as const };
  // Resolve and click in the same browser turn. A reordered list cannot
  // retarget the operation between lookup and action.
  if (!inDocument()) return { state: 'unavailable' as const };
  match.node.click();
  return { state: 'opened' as const, id: match.id };
}

export const DOUYIN_INBOX_ENTRY_SOURCE = `(${inboxEntry.toString()})`;
export type DouyinInboxArgs = InboxArgs;
export type DouyinInboxResult = ReturnType<typeof inboxEntry>;
