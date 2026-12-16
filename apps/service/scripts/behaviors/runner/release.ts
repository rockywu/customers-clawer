import type { ChainDefinition } from 'playwright-tools/runtime';

type Step = { op: string; timeoutMs: number; selector?: string };
export type ReleaseFrame = {
  op: 'start';
  scriptVersion: number;
  leaseMs: number;
  scripts: { flow: { mode: string; steps: Step[] }; selectors: Record<string, string> };
};

export function applyRelease(base: ChainDefinition, frame: ReleaseFrame) {
  const { flow, selectors } = frame.scripts;
  if (flow.mode !== base.mode || !Number.isSafeInteger(frame.scriptVersion) || frame.scriptVersion < 1)
    throw Error('SCRIPT_INVALID');
  const keys = base.mode === 'keyword' ? ['search', 'cards', 'commentButton']
    : base.mode === 'peer' ? ['cards', 'commentButton'] : ['liveRows', 'liveUser', 'liveText'];
  const css = (key: string) => {
    const input = selectors[key];
    if (typeof input !== 'string' || !input.trim() || input.length > 512 || /[\r\n\0;{}]|>>|:\/\/|^[\w-]+=/.test(input))
      throw Error('SCRIPT_INVALID');
    return 'css=' + input;
  };
  const steps = new Map<string, number>();
  const waits: Record<string, number> = {};
  for (const step of flow.steps) {
    if (!Number.isInteger(step.timeoutMs) || step.timeoutMs < 1000 ||
        step.timeoutMs > (step.op === 'account.verify' ? 300_000 : 60_000)) throw Error('SCRIPT_INVALID');
    if (step.op === 'wait.visible' && step.selector && keys.includes(step.selector)) {
      waits[step.selector] = step.timeoutMs;
    } else if (!step.selector && !steps.has(step.op)) {
      steps.set(step.op, step.timeoutMs);
    } else throw Error('SCRIPT_INVALID');
  }
  const chain: ChainDefinition = { ...base };
  for (const key of keys) {
    const selector = css(key);
    switch (key) {
      case 'search': chain.search = selector; break;
      case 'cards': chain.cards = selector; break;
      case 'commentButton': chain.commentButton = selector; break;
      case 'liveRows': chain.liveRows = selector; break;
      // These two selectors are passed to DOM querySelector within the message row.
      case 'liveUser': chain.liveUser = selector.slice(4); break;
      case 'liveText': chain.liveText = selector.slice(4); break;
    }
  }
  if (base.mode === 'live' && chain.renderedLive) {
    const read = chain.renderedLive;
    chain.renderedLive = (page) => read(page, chain.liveRows, chain.liveText);
  }
  const timeout = (op: string) => {
    const ms = steps.get(op);
    if (!ms) throw Error('SCRIPT_INVALID');
    return ms;
  };
  return { chain, timeout, waits };
}
