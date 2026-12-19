import { douyinKeyword } from 'douyin-crawler/definition';
import { collectChain } from 'playwright-tools/runtime';
import { account, type Host } from './account.js';
import { searchTerm } from './search-term.js';
import { identify, type Decision, type Row } from './identify.js';
import { recheckSearch } from './search-recheck.js';
import { strategy } from './reply-strategy.js';
import { generateReply } from './answer.js';
import { checkReply } from './reply-check.js';

type WorkflowHost = Host & {
  skippedWork(reason:string):void;
  blockDraft(candidate:Row['candidate']):Promise<void>;
  savedCount(): number;
  pendingDrafts(): boolean;
  savedDecision(candidate: Row['candidate']): Omit<Decision,'index'> | undefined;
};
type Match = Awaited<ReturnType<typeof identify>>[number];
type Work = Row['source']['content'];
const ok = { port: 'ok' };
const done = { port: 'done' };
const output = <T>(port: string, name: string, value: T) => ({ port, output: { [name]: value } });
const selectors = {
  search: new Set([douyinKeyword.search]),
  cards: new Set([douyinKeyword.cards, '#search-result-container a[href*="/video/"]']),
};
const css = (value: string, kind: keyof typeof selectors) => {
  if (typeof value !== 'string' || !selectors[kind].has(value) || !value.trim() || value.length > 512 ||
      /[\r\n\0;{}]|>>|:\/\/|^[\w-]+=/.test(value)) throw Error('SCRIPT_INVALID');
  return 'css=' + value;
};

const stages: Record<string, string> = {
  search: '正在搜索', list: '正在读取作品', comments: '正在读取评论', submit: '正在保存线索',
};

// A one-batch handoff keeps the page on its verified work while the graph is
// processing its comments. Only the existing collector can produce rows.
function stream(host: WorkflowHost, term: string, search: string, cards: string) {
  const stopped = new AbortController();
  const signal = AbortSignal.any([host.signal, stopped.signal]);
  let next = Promise.withResolvers<Row[] | undefined>();
  let consumed: (() => void) | undefined;
  let failure: unknown;
  let delivered = false;
  const check = async () => {
    signal.throwIfAborted();
    await host.check();
    signal.throwIfAborted();
  };
  const producer = collectChain(
    {...douyinKeyword, search, cards},
    {page: host.page, signal, check, remaining: host.remaining},
    term,
    {
      skippedWork:host.skippedWork,
      untilTarget:true, actions:0, scans:0, target:host.task!.target,
      selectBatch: async (rows) => {
        const ack = Promise.withResolvers<void>();
        consumed = ack.resolve;
        next.resolve(rows);
        await ack.promise;
        signal.throwIfAborted();
        return [];
      },
    },
    {items:[], scanned:0, confirmed:0, events:[]},
    async () => { throw Error('SCRIPT_INVALID'); },
    async (p) => host.report(stages[p.stage ?? ''] ?? '正在采集',p.readCount),
  ).then(() => { next.resolve(undefined); }, (error) => { failure = error; next.resolve(undefined); });
  return {
    async take() {
      if (delivered && consumed) {
        next = Promise.withResolvers<Row[] | undefined>();
        const ack = consumed;
        consumed = undefined;
        ack();
      }
      const rows = await next.promise;
      delivered = !!rows;
      if (!rows && failure) throw failure;
      return rows;
    },
    async close() {
      stopped.abort(Error('STOP'));
      consumed?.();
      await producer;
    },
  };
}

export function browserWorkflow(host: WorkflowHost) {
  const task = host.task;
  if (host.platform !== 'douyin' || !task?.ai || task.ai.send || task.mode !== 'keyword')
    throw Error('INVALID_JOB');
  const settings = task.ai;
  const { page, signal, report } = host;
  let identity = '';
  let verifiedAfterPreflight = false;
  let preflightTerm = '';
  let term = '';
  let search = '';
  let feed: ReturnType<typeof stream> | undefined;
  let pending: Row[] | undefined;
  let ended = false;
  let work: Work | undefined;
  let open = false;
  const matches = new WeakSet<Match>();
  let lead: Match | undefined;
  let choice: NonNullable<ReturnType<typeof strategy>> | undefined;
  let candidateText: string | undefined;
  let checked: {owner: Match; text: string|null} | undefined;
  function requireLead(value: Match) {
    if (!lead || value !== lead || !matches.has(value)) throw Error('SCRIPT_INVALID');
    return lead;
  }
  async function peek() {
    if (!pending?.length && !ended) {
      pending = await feed!.take();
      if (!pending) ended = true;
    }
    return pending;
  }
  const operations = {
    'account.verify': async (_: object, active: AbortSignal) => {
      if (feed || term) throw Error('SCRIPT_INVALID');
      const result = await account({...host, signal:active}, 120000, 30000);
      if (identity && identity !== result.identity.web_id) throw Error('CHANGED');
      identity = result.identity.web_id;
      verifiedAfterPreflight = !!preflightTerm;
      return ok;
    },
    'ai.searchTerms': async ({target, instruction}: {target:string; instruction:string}) => {
      if (!identity || target !== settings.target || term) throw Error('SCRIPT_INVALID');
      return output('ok','term',await searchTerm(host,instruction));
    },
    'search.preflight': async ({term: selected}: {term:string}, active: AbortSignal) => {
      if (!identity || preflightTerm || typeof selected !== 'string' || !selected.trim()) throw Error('SCRIPT_INVALID');
      await recheckSearch(page, selected, active, report, douyinKeyword.search, host.observer());
      preflightTerm = selected;
      return ok;
    },
    'search.submit': async ({term: selected, selector}: {term:string; selector:string}) => {
      if (term || !verifiedAfterPreflight || selected !== preflightTerm || (task.source && selected !== task.source))
        throw Error('SCRIPT_INVALID');
      search = css(selector,'search');
      term = selected;
      host.startGuard();
      await host.check();
      return ok;
    },
    'works.list': async ({selector}: {selector:string}) => {
      if (!term) throw Error('SCRIPT_INVALID');
      feed ??= stream(host, term, search, css(selector,'cards'));
      const rows = await peek();
      if (!rows) return done;
      work = rows[0].source.content;
      open = false;
      return output('item','item',work);
    },
    'work.open': async ({work: selected}: {work:Work}) => {
      if (!work || work !== selected) throw Error('SCRIPT_INVALID');
      await host.check();
      open = true;
      return ok;
    },
    'comments.read': async ({work: selected,batchSize}: {work:Work;batchSize:number}) => {
      if (!open || work !== selected) throw Error('SCRIPT_INVALID');
      const rows = await peek();
      if (!rows || rows[0].source.content.id !== selected.id) return done;
      return output('item','item',rows.splice(0,batchSize));
    },
    'ai.classify': async ({batch,settings: input,instruction}: {batch:Row[];settings:unknown;instruction:string}) => {
      if (input !== settings || !Array.isArray(batch) || !work || batch.some((r) => r.source.content.id !== work?.id))
        throw Error('SCRIPT_INVALID');
      const fresh: Row[] = [];
      const recovered: Match[] = [];
      for (const row of batch) {
        const decision = host.savedDecision(row.candidate);
        if (decision) recovered.push({row,decision:{...decision,index:0}});
        else fresh.push(row);
      }
      const found = [...recovered,...await identify(host,fresh,instruction)];
      for (const match of found) matches.add(match);
      return output('ok','matches',found);
    },
    'lead.save': async ({match}: {match:Match}) => {
      if (!matches.has(match)) throw Error('SCRIPT_INVALID');
      const {row,decision} = match;
      const receipt = await host.submit(row.candidate,row.source,decision);
      lead = receipt.added ? match : undefined;
      choice = undefined;
      candidateText = undefined;
      checked = undefined;
      return lead ? output('added','lead',lead) : {port:'duplicate'};
    },
    'reply.select': async ({lead: selected, settings: input, channel}: {lead:Match;settings:unknown;channel:string}) => {
      const match = requireLead(selected);
      if (input !== settings || channel !== task.channel) throw Error('SCRIPT_INVALID');
      choice = channel === 'manual' ? undefined : (strategy(settings,match.decision) ?? undefined);
      if (!choice) return {port:'skip'};
      if (choice.fixed) {
        candidateText = choice.fixed;
        return output('fixed','fixedText',choice.fixed);
      }
      return output('generate','choice',choice);
    },
    'ai.reply': async ({lead: selected, policy,instruction}: {lead:Match;policy:unknown;instruction:string}) => {
      const match = requireLead(selected);
      if (!choice || policy !== choice || choice.fixed) throw Error('SCRIPT_INVALID');
      candidateText = await generateReply(host,match.row,choice,instruction);
      return output('ok','text',candidateText);
    },
    'reply.check': async ({text,settings: input}: {text:string;settings:unknown}) => {
      if (input !== settings || !lead || !choice || text !== candidateText) throw Error('SCRIPT_INVALID');
      try {
        checked = {owner:lead,text:checkReply(text,settings.forbidden)};
      } catch (error) {
        if (!(error instanceof Error) || error.message !== 'REPLY_BLOCKED') throw error;
        checked = {owner:lead,text:null};
      }
      return output('ok','reply',checked);
    },
    'draft.save': async ({lead: selected,reply}: {lead:Match;reply:unknown}) => {
      const match = requireLead(selected);
      if (!checked || checked !== reply || checked.owner !== match) throw Error('SCRIPT_INVALID');
      if (checked.text === null) await host.blockDraft(match.row.candidate);
      else await host.draft(match.row.candidate,checked.text);
      checked = undefined;
      return ok;
    },
    'lead.progress': async ({target}: {target:number}) => {
      if (target !== task.target) throw Error('SCRIPT_INVALID');
      return {port: host.savedCount() >= task.target && !host.pendingDrafts() ? 'reached' : 'more'};
    },
  };
  return {operations, inputs: {keyword:task.source,targetCount:task.target,ai:settings,channel:task.channel},
    close:async () => { await feed?.close(); }};
}
