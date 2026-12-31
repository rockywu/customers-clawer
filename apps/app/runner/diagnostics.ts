import { readFileSync } from 'node:fs';

const codes: Record<string, string[]> = JSON.parse(readFileSync(new URL('./diagnostic-codes.json', import.meta.url), 'utf8'));
const safe = (key: string, value?: string) => value && codes[key].includes(value) ? value : undefined;
const phases: Record<string, string> = {
  '正在生成找客关键词':'ai_search','正在分析客户需求':'ai_analyze','正在生成回复':'ai_reply',
  '正在回复评论':'deliver','正在发送私信':'deliver',
  '领取脚本': 'script', '正在启动 Chrome': 'browser', '正在打开官方页面': 'official',
  '请在 Chrome 官方页面登录并确认设备': 'login', '请在 Chrome 官方页面确认设备': 'login',
  '请在 Chrome 的快手页面扫码登录': 'login', '请在 Chrome 的抖音页面扫码登录': 'login', '请返回官方登录页': 'login',
  '官方页面加载较慢，正在等待原页面': 'official',
  '正在核对抖音本人资料': 'identity', '已核验账号': 'verified',
  '请在 Chrome 手动完成快手安全验证': 'manual', '请在 Chrome 手动完成抖音安全验证': 'manual', '正在核验抖音搜索页': 'recheck',
  '页面检查较慢，已暂停操作，请在 Chrome 查看是否需要验证': 'recheck',
  '等待抖音显示搜索结果，若页面提示重试请在 Chrome 中操作': 'results',
  '等待切换到视频': 'results', '正在切换到视频': 'list',
  '正在搜索': 'search', '正在打开来源': 'source', '正在读取作品': 'list',
  '正在读取评论': 'comments', '正在读取直播间': 'live', '正在保存线索': 'save',
};

export class JobTrace {
  private readonly start = performance.now();
  private readonly steps: {stage: string; ms: number}[] = [];
  private evidence?: {source?: string; rule?: string; inspection?: string};
  private code?: string;
  private line?: number;
  // Local-only counters. The upload path whitelists diagnostic fields separately.
  commentStats?: {expired:number; unknown:number; analyzed:number; outsideRegion:number; unknownRegion:number; priorRecipients?:number};
  constructor(public aiSkipped=0, public aiSplits=0) {}

  stage(label: string) {
    const stage = Object.hasOwn(phases, label) ? phases[label] : 'other';
    if (this.steps.at(-1)?.stage === stage) return;
    // Preserve initial setup and the most recent transitions.
    if (this.steps.length === 32) {
      const index = this.steps.findIndex((step, i) => i >= 5 && step.stage !== 'manual' && step.stage !== 'results');
      this.steps.splice(index < 0 ? 6 : index, 1);
    }
    this.steps.push({stage, ms: Math.min(86400000, Math.floor(performance.now() - this.start))});
  }

  detection(source: string, rule: string, inspection?: string) {
    this.evidence = {source: safe('source', source), rule: safe('rule', rule) ?? 'verification-selector',
      inspection: safe('inspection', inspection)};
  }

  failure(reason: unknown) {
    const message = reason instanceof Error ? reason.message : '';
    const tagged = reason instanceof Error && 'code' in reason && typeof reason.code === 'string' ? reason.code : undefined;
    this.code = safe('code', tagged) ?? safe('code', message) ??
      (/net::ERR_/.test(message) ? 'NETWORK'
        : /Target page, context or browser has been closed|Target closed/.test(message) ? 'CLOSED'
        : message.includes('strict mode violation') ? 'SELECTOR_AMBIGUOUS'
        : message.includes('Execution context was destroyed') ? 'NAVIGATION'
        : message.includes('SQLITE') ? 'STORAGE'
        : reason instanceof Error && reason.name === 'TimeoutError' ? 'PAGE_TIMEOUT' : 'UNEXPECTED');
    // A data: stack frame may contain the complete program. Keep only its line number.
    const line = reason instanceof Error && reason.stack?.match(/data:text\/javascript;base64,[A-Za-z0-9+/=]+:(\d+):\d+/)?.[1];
    if (line && Number(line) <= 524288) this.line = Number(line);
    return this.code;
  }

  encode() {
    return JSON.stringify({steps:this.steps, commentStats:this.commentStats, aiSkipped:this.aiSkipped || undefined, aiSplits:this.aiSplits || undefined, ...this.evidence, code:this.code, line:this.line});
  }
}
