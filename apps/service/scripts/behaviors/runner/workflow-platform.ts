export { chooseDouyinTarget } from './douyin-target-picker.js';
export { DouyinChatPage, inboxMessages, inboxHistoryResult } from 'douyin-crawler';
import { xhsPeer } from './xhs-peer.js';
import { crawlers } from './platforms.mjs';
import { observeLiveOwner } from './kuaishou-live-owner.js';
export { verificationWait } from './verification-wait.js';
import type { Frame, Page, Response } from 'playwright';
import { collectChain, object, readRecoveryBody, commentRows, originalCommentIndex, type SearchTurn, type ChainDefinition, type OpenVideoComments } from 'playwright-tools/runtime';
import { authorizationUrls } from './identity.js';
import { account } from './account.js';
import { searchTerm } from './search-term.js';
import { identify, type Decision, type Row } from './identify.js';
import { strategy } from './reply-strategy.js';
import { generateReply } from './answer.js';
import { deliveryQueue, deliver } from './delivery.js';
import { deliverDouyin } from './douyin-delivery.js';
import { checkReply } from './reply-check.js';
import { verificationWait, type VerificationHost } from './verification-wait.js';

// Signed v5 parsers discard ip_label. Observe the same response without
// issuing a second request or changing the signed program. Only its own
// verified candidates can reach the host's eligibility check.
export function observeLegacyRegions(page: Page, mode: 'keyword'|'peer') {
  const chain = crawlers.douyin.chain(mode);
  const labels = new Map<string,string|null>();
  const key = (c: Row['candidate']) => JSON.stringify([c.item,c.id,c.subject]);
  const pending = new Set<Promise<void>>();
  let failure: unknown;
  async function capture(res: Response, item: string) {
    const decoded = await readRecoveryBody(res,2_000_000,5000);
    if (decoded.result !== 'json') return;
    const body = object(decoded.value);
    if (body.status_code !== 0 || body.success === false) return;
    for (const c of chain.parse(body,item)) {
      if (!c.commentRegion) continue;
      const id = key(c);
      const old = labels.get(id);
      labels.set(id,old === undefined || old === c.commentRegion ? c.commentRegion : null);
    }
  }
  function observe(res: Response) {
    const url = new URL(res.url());
    if (url.origin !== 'https://www.douyin.com' || !chain.comments.includes(url.pathname) ||
        res.status() !== 200 || res.fromServiceWorker()) return;
    const request = res.request();
    if (request.redirectedFrom() || request.serviceWorker() || request.frame() !== page.mainFrame() ||
        !['fetch','xhr'].includes(request.resourceType())) return;
    const item = url.searchParams.get('aweme_id');
    if (!item || !/^\d+$/.test(item)) return;
    const work = capture(res,item).catch(error => { failure = error; }).finally(() => pending.delete(work));
    pending.add(work);
  }
  page.on('response',observe);
  return {
    label: (c: Row['candidate']) => labels.get(key(c)),
    async ready() { await Promise.all(pending); if (failure) throw failure; },
    dispose() { page.off('response',observe); labels.clear(); },
  };
}

type WorkflowHost = VerificationHost & {
  turn?:SearchTurn & {
    recover(code:string):'stop'|'rebuild'|'next';
    decision(c:Row['candidate']):Decision|undefined;
    analyzed(c:Row['candidate'],d:Decision):void;
    save():void;
  };
  waitForDelivery(active: AbortSignal): Promise<void>;
  observedComments?(item: string, rows: readonly Row['candidate'][]): void;
  skippedWork(reason:string):void;
  collectedVideo(id:string):void;
  commentBatch?: {
    size:number;
    allow:(candidate:Row['candidate'])=>boolean;
    waiting:(count:number,size:number,reads:number)=>void;
  };
  blockDraft(candidate:Row['candidate']):Promise<void>;
  savedCount(): number;
  termLimit(): number;
  nextSearchTerm(exhausted:boolean): string | undefined;
  drainedSource(error:unknown): boolean;
  pendingDrafts(): boolean;
  savedDecision(candidate: Row['candidate']): Omit<Decision,'index'> | undefined;
};
type Match = {row:Row; decision:Decision};
type Work = Row['source']['content'];
const ok = { port: 'ok' };
const done = { port: 'done' };
const output = <T>(port: string, name: string, value: T) => ({ port, output: { [name]: value } });
function css(chain: ChainDefinition, value: string, kind:'cards'|'search') {
  const legacy = chain.id === 'douyin.keyword' && kind === 'cards' && value === '#search-result-container a[href*="/video/"]';
  if (!value || (!legacy && value !== chain[kind])) throw Error('SCRIPT_INVALID');
  return 'css=' + value;
}

const stages: Record<string, string> = {
  live: '正在读取直播间', search: '正在搜索', list: '正在读取作品', comments: '正在读取评论', submit: '正在保存线索',
};

// A one-batch handoff keeps the page on its verified work while the graph is
// processing its comments. Only the existing collector can produce rows.
type SearchWaits = {beforeInputMs: number; beforeVideoMs: number};
function stream(host: WorkflowHost, chain: ChainDefinition, term: string, waits?: SearchWaits,
    pause?: ReturnType<typeof verificationWait>) {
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
  host.turn?.start();
  const producer = collectChain(
    chain,
    {page: host.page, signal, check, remaining: host.remaining,
      verificationPending: pause?.verificationPending, verificationRevision: pause?.verificationRevision,
      keywordSearch: waits && chain.id === 'douyin.keyword' ? {...waits, report: host.report, recheckOwner: host.recheckOwner} : undefined},
    term,
    {
      turn:host.turn,
      pendingDrafts:host.pendingDrafts,
      skippedWork:host.skippedWork,
      collectedVideo:host.collectedVideo,
      observedComments:host.observedComments,
      commentBatch:host.commentBatch,
      commentKeywords: [],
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
    async (p) => {
      if (p.stage !== 'search' || chain.id !== 'douyin.keyword') host.report(stages[p.stage ?? ''] ?? '正在采集',p.readCount);
    },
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
  if (!task || (!host.manualStart && task.channel !== 'manual') || (task.mode === 'live' && task.channel !== 'manual') ||
      !task.ai?.target.trim() || (task.ai.send && task.channel === 'manual'))
    throw Error('INVALID_JOB');
  if (host.platform === 'xhs' && (task.mode !== 'peer' || task.ai.send)) throw Error('INVALID_JOB');
  const chain = host.platform === 'xhs' ? xhsPeer : crawlers[host.platform].chain(task.mode);
  if (chain.platform !== host.platform || chain.mode !== task.mode) throw Error('INVALID_JOB');
  const settings = task.ai;
  const queue = settings.send ? deliveryQueue(task.perVideo) : undefined;
  // Only reuse a still-open comment panel for the original queue order.
  // No task input, saved history or other tab may supply these observations.
  let panel: OpenVideoComments | undefined;
  const invalidate = (frame: Frame) => {
    if (frame === host.page.mainFrame()) panel = undefined;
  };
  const reusePanel = queue && task.channel === 'comment_reply' && chain.replyList;
  if (reusePanel) {
    host.page.on('framenavigated', invalidate);
    host = {...host, observedComments(item, rows) {
      if (chain.item(host.page.url()) !== item) return;
      const previous = panel?.item === item ? panel.facts : [];
      if (previous.length > 1000) return;
      panel = { item, facts: [...previous, ...rows.slice(0, 1001 - previous.length)
        .map(({id,subject,text}) => ({id,subject,text}))] };
    }};
  }
  async function openPanel({candidate}: Row) {
    const snapshot = panel;
    if (!snapshot || snapshot.item !== candidate.item || snapshot.facts.length > 1000 ||
        !chain.replyList || chain.item(host.page.url()) !== snapshot.item) return;
    const list = host.page.locator(chain.replyList).filter({visible:true});
    if (await list.count() !== 1) return;
    const rows = await commentRows(list.locator(chain.replyRow).filter({visible:true}));
    if (panel !== snapshot || !snapshot.facts.some(f => f.id === candidate.id &&
        f.subject === candidate.subject && f.text === candidate.text)) return;
    if (originalCommentIndex(chain, candidate, [...snapshot.facts], rows, true) >= 0) return snapshot;
  }
  let dispatch: 'draft' | 'comment' | 'message' | undefined;
  let reached = false;
  let needsDraft = false;
  let waits: SearchWaits | undefined;
  let pause: ReturnType<typeof verificationWait> | undefined;
  let maxWaitMs: number | undefined;
  let identity = '';
  let webUserId: string | undefined;
  let preflightTerm = '';
  let generatedTerm = '';
  let term = '';
  let search = '';
  let feed: ReturnType<typeof stream> | undefined;
  let keywordChain: ChainDefinition | undefined;
  let workTerm = '';
  let pending: Row[] | undefined;
  let ended = false;
  let work: Work | undefined;
  let open = false;
  const matches = new WeakSet<Match>();
  let lead: Match | undefined;
  let choice: NonNullable<ReturnType<typeof strategy>> | undefined;
  let candidateText: string | undefined;
  let checked: {owner: Match; text: string|null} | undefined;
  function checkRoom(id: string) {
    if (chain.mode !== 'live') return;
    const url = host.page.url();
    if (!['https://live.' + chain.platform + '.com','https://www.' + chain.platform + '.com'].includes(new URL(url).origin)
        || chain.room(url) !== id) throw Error('PLATFORM_LIVE_ROOM_UNCONFIRMED');
  }
  function requireLead(value: Match) {
    if (!lead || value !== lead || !matches.has(value)) throw Error('SCRIPT_INVALID');
    return lead;
  }
  async function verifyOwner() {
    await host.check();
    await host.recheckOwner();
  }
  async function peek() {
    while (!ended) {
      let exhausted = false;
      let rebuild = false;
      if (!keywordChain || host.savedCount() < host.termLimit() || host.pendingDrafts()) {
        if (pending?.length) return pending;
        try {
          pending = await feed!.take();
          if (pending?.length) return pending;
        } catch (error) {
          if (!keywordChain || host.pendingDrafts() || host.savedCount() >= task!.target) throw error;
          if (!host.drainedSource(error)) {
            // Only re-enter collection, never a draft, delivery or unknown write.
            if (!host.turn || !(error instanceof Error) || task!.ai.send) throw error;
            await verifyOwner();
            const recovery = host.turn.recover(error.message);
            if (recovery==='stop') throw error;
            rebuild = recovery==='rebuild';
            host.report(rebuild ? '正在重新核验搜索列表' : '当前词暂时不可读，准备换词');
          }
        }
        if (host.pendingDrafts()) throw Error('WORKFLOW_REVIEW_REQUIRED');
        if (!keywordChain) break;
        exhausted = true;
      }
      if (exhausted && host.turn && !rebuild) await verifyOwner();
      const next = rebuild ? term : host.nextSearchTerm(exhausted);
      if (!next) {
        if (exhausted) throw Error('INSUFFICIENT');
        break;
      }
      // Keep a single graph, risk guard, reply queue and per-video budget. Never
      // let an old comment listener or an old batch follow us into a new search.
      pending = undefined;
      await feed!.close();
      await verifyOwner();
      await host.page.goto(authorizationUrls[host.platform], {waitUntil:'domcontentloaded', timeout:30000});
      await verifyOwner();
      term = next;
      feed = stream(host,keywordChain!,term,waits,pause);
    }
    ended = true;
    return undefined;
  }
  async function send(channel: 'comment' | 'message', active: AbortSignal) {
    if (!queue || !identity || dispatch !== channel || !reached ||
        task!.channel !== (channel === 'comment' ? 'comment_reply' : 'private_message'))
      throw Error('SCRIPT_INVALID');
    dispatch = undefined;
    const sender = {...host, signal:active, check:async () => {
      active.throwIfAborted();
      await host.check();
      active.throwIfAborted();
    }};
    for (const {row,text} of queue.pending) {
      await host.waitForDelivery(active);
      await sender.check();
      const deliverRow = host.platform === 'douyin' ? deliverDouyin : deliver;
      const current = reusePanel ? await openPanel(row) : undefined;
      // Never retry through the navigation path after a same-page attempt.
      await deliverRow(current ? {...sender, openVideoComments:current, async check() {
        await sender.check();
        if (panel !== current || chain.item(host.page.url()) !== current.item)
          throw Error('PLATFORM_SOURCE_IDENTITY_MISMATCH');
      }} : sender, chain, identity, row, text);
    }
    return ok;
  }
  async function nextWork() {
    const rows = await peek();
    if (!rows) return done;
    workTerm = term;
    work = rows[0].source.content;
    open = false;
    return output('item','item',work);
  }
  async function readBatch({work: selected,batchSize}: {work:Work;batchSize:number}) {
    if (!open || work !== selected) throw Error('SCRIPT_INVALID');
    const rows = await peek();
    if (!rows || workTerm !== term || rows[0].source.content.id !== selected.id) return done;
    return output('item','item',rows.splice(0,batchSize));
  }
  const operations = {
    'account.verify': async (_: object, active: AbortSignal) => {
      if (feed || term) throw Error('SCRIPT_INVALID');
      if (identity) {
        // Older graphs include an extra account.verify. Recheck the current
        // session against the verified owner without navigating to /user/self.
        await host.recheckOwner();
      } else {
        const owner = await account({...host, signal:active}, 300000, 30000);
        identity = owner.identity.web_id;
        webUserId = owner.webUserId;
      }
      return ok;
    },
    'ai.searchTerms': async ({target, instruction}: {target:string; instruction:string}) => {
      if (!identity || target !== settings.target || term) throw Error('SCRIPT_INVALID');
      generatedTerm = await searchTerm(host,instruction);
      return output('ok','term',generatedTerm);
    },
    'search.preflight': async ({term: selected}: {term:string}) => {
      if (!identity || term || preflightTerm || !selected || selected !== (task.source || generatedTerm))
        throw Error('SCRIPT_INVALID');
      preflightTerm = selected;
      // The original signed 1.0.0 graph already requests a manual preflight.
      // Arm the same gate without submitting an extra search.
      maxWaitMs ??= 300000;
      return ok;
    },
    'verification.wait': async (config: {maxWaitMs:number}) => {
      if (!identity || term || feed || maxWaitMs !== undefined) throw Error('SCRIPT_INVALID');
      maxWaitMs = config.maxWaitMs;
      return ok;
    },
    'search.submit': async ({term: selected, selector, beforeInputMs = 1000, beforeVideoMs = 1500}:
        {term:string; selector:string} & Partial<SearchWaits>) => {
      if (!identity || term || !selected || selected !== (task.source || generatedTerm) ||
          (preflightTerm && selected !== preflightTerm)) throw Error('SCRIPT_INVALID');
      search = css(chain,selector,'search');
      // Use the same guarded input, Enter and response listener as the formal
      // collector. No preliminary submission or return to the profile.
      waits = {beforeInputMs, beforeVideoMs};
      await host.recheckOwner();
      term = selected;
      pause = verificationWait(host, identity, maxWaitMs ?? 300000);
      await host.check();
      return ok;
    },
    'source.open': async ({source}: {source:string}) => {
      if (!identity || term || !source || source !== task.source || chain.mode === 'keyword' || !maxWaitMs)
        throw Error('SCRIPT_INVALID');
      await host.recheckOwner();
      pause = verificationWait(host, identity, maxWaitMs);
      await host.check();
      if (chain.id === 'kuaishou.live') {
        if (!webUserId) throw Error('LIVE_OWNER');
        // A manual check can outlive the live site's short response window.
        // Obtain a fresh proof after that pause, never reuse the earlier one.
        const revision = pause.verificationRevision();
        let owner = await observeLiveOwner(host.page,identity,webUserId,host.check);
        if (revision !== pause.verificationRevision()) {
          await host.recheckOwner();
          owner = await observeLiveOwner(host.page,identity,webUserId,host.check);
        }
        if (!owner) throw Error('LIVE_OWNER');
      }
      term = source;
      return ok;
    },
    'source.list': async () => {
      if (!term || !pause || chain.mode === 'keyword') throw Error('SCRIPT_INVALID');
      feed ??= stream(host,chain,term,undefined,pause);
      return nextWork();
    },
    'works.list': async ({selector}: {selector:string}) => {
      if (!term || !waits || !pause || chain.mode !== 'keyword') throw Error('SCRIPT_INVALID');
      keywordChain ??= {...chain,search,cards:css(chain,selector,'cards')};
      feed ??= stream(host,keywordChain,term,waits,pause);
      return nextWork();
    },
    'work.open': async ({work: selected}: {work:Work}) => {
      if (!work || work !== selected) throw Error('SCRIPT_INVALID');
      await host.check();
      open = true;
      return ok;
    },
    'comments.read': readBatch,
    'live.read': readBatch,
    'ai.classify': async ({batch,settings: input,instruction}: {batch:Row[];settings:unknown;instruction:string}) => {
      if (!open || input !== settings || !Array.isArray(batch) || !work || batch.some((r) => r.source.content.id !== work?.id))
        throw Error('SCRIPT_INVALID');
      if (chain.mode === 'live') {
        await host.check();
        checkRoom(work.id);
      }
      const fresh: Row[] = [];
      const recovered: Match[] = [];
      for (const row of batch) {
        const decision = host.savedDecision(row.candidate);
        if (decision) recovered.push({row,decision:{...decision,index:0}});
        else fresh.push(row);
      }
      const remaining = Math.max(0,host.termLimit() - host.savedCount());
      const selected = remaining ? await identify(host,fresh,instruction,host.turn) : [];
      const found = [...recovered,...selected.slice(0,remaining)];
      for (const match of found) matches.add(match);
      return output('ok','matches',found);
    },
    'lead.save': async ({match}: {match:Match}) => {
      if (needsDraft || !matches.has(match)) throw Error('SCRIPT_INVALID');
      const {row,decision} = match;
      // submit can itself pause for verification. Recheck the room after that
      // wait and the session read, immediately before the database write.
      const receipt = await host.submit(row.candidate,row.source,decision,() => checkRoom(row.source.content.id));
      lead = receipt.added ? match : undefined;
      needsDraft = !!(queue && lead && (!settings.strict || decision.scenario > 0));
      choice = undefined;
      candidateText = undefined;
      checked = undefined;
      return lead ? output('added','lead',lead) : {port:'duplicate'};
    },
    'reply.select': async ({lead: selected, settings: input, channel}: {lead:Match;settings:unknown;channel:string}) => {
      const match = requireLead(selected);
      if (input !== settings || channel !== task.channel) throw Error('SCRIPT_INVALID');
      if (channel === 'manual') return {port:'skip'};
      choice = strategy(settings,match.decision) ?? undefined;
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
      if (checked.text === null) {
        if (queue) throw Error('REPLY_BLOCKED');
        await host.blockDraft(match.row.candidate);
      } else {
        await host.draft(match.row.candidate,checked.text);
        queue?.add(match.row,checked.text);
        needsDraft = false;
      }
      checked = undefined;
      return ok;
    },
    'lead.progress': async ({target}: {target:number}) => {
      if (needsDraft || target !== task.target) throw Error('SCRIPT_INVALID');
      reached = host.savedCount() === task.target && !host.pendingDrafts();
      return {port: reached ? 'reached' : 'more'};
    },
    'delivery.select': async () => {
      if (!feed || !reached || !identity || host.savedCount() !== task.target || host.pendingDrafts())
        throw Error('SCRIPT_INVALID');
      // Release the collection page before navigating back to original comments or profiles.
      await feed.close();
      feed = undefined;
      await host.check();
      // The manual gate can recover collection reads only. Do not replay a delivery.
      pause?.dispose();
      pause = undefined;
      await host.check();
      dispatch = !queue ? 'draft' : task.channel === 'comment_reply' ? 'comment' : 'message';
      return {port:dispatch};
    },
    'comment.reply': (_:object, active:AbortSignal) => send('comment',active),
    'message.send': (_:object, active:AbortSignal) => send('message',active),
  };
  return {operations, inputs: {[chain.mode === 'keyword' ? 'keyword' : 'source']:task.source,targetCount:task.target,ai:settings,channel:task.channel},
    close:async () => {
      if (reusePanel) host.page.off('framenavigated', invalidate);
      pause?.dispose();
      await feed?.close();
    }};
}
