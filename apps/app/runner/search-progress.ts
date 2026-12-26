import { createHash } from 'node:crypto';
import type { Selection } from './semantic.js';

type Candidate = { item:string; id:string; subject:string; text:string };
type Video = { term:number; reads:number; eligible:number; analyzed:number; saved:number; reason:string; seenBy:number; opens?:number; confirmed?:number; observed?:number };
const filterCounts = () => ({expired:0, unknown:0, outsideRegion:0, unknownRegion:0});
type Filter = keyof ReturnType<typeof filterCounts>;
type Visit = {
  filters?:[string,Filter][];
  id:string; comments:string[]; eligible:string[]; decisions:[string,Selection][];
};
type Progress = ReturnType<typeof initial>;
const initial = (terms:string[]) => ({
  order:terms.map((_,i)=>i), lowYieldRounds:0, suggestReview:false, orderReason:'',
  filters:filterCounts(), partialHistory:false, verifiedLists:0, returns:0, postOpenSkips:0,
  recoveries:0, lastSuccess:'', lastFailure:'', nextAction:'', currentWork:0,
  round:1, index:0, previousReads:0, turnVideos:0, turnMs:0, emptyVideos:0, noNewRounds:0,
  roundFailed:0, roundEmpty:0, roundCompleted:0, turnRebuilt:false, action:'',
  roundVideos:0, roundSaved:0, reason:'', ended:'', events:[] as string[],
  terms:terms.map(term=>({term, turns:0, videos:0, duplicates:0, eligible:0, matches:0, reads:0, analyzed:0, saved:0, ms:0, last:''})),
});
const count = (value:number) => Number.isSafeInteger(value) && value >= 0;

// The small progress record is displayed in the workspace. Only the worker
// reads the video index and unfinished comments. Never retain comment text.
export class SearchProgress {
  readonly state:Progress;
  private readonly videos = new Map<string, Video>();
  private active?:Visit;
  private readonly partial = new Map<string,Visit>();
  private started?:number;
  private videoStart = 0;
  private readonly visitComments = new Set<string>();
  private recoveryStart = 0;
  private pendingVideo?:string;
  private emptyPages = 0;
  private recent:boolean[] = [];
  private duplicates = new Set<string>();
  // Per execution, shared by all terms. Explicit continuation permits a fresh attempt.
  private readonly attempts = new Map<string,number>();
  private lastSave = 0;
  constructor(terms:string[], progress:string|null, cache:string|null,
    private readonly write:(progress:string,cache:string)=>void) {
    this.state = progress ? JSON.parse(progress) : initial(terms);
    const p = this.state;
    p.order ??= terms.map((_,i)=>i);
    p.orderReason ??= '';
    if (typeof p.orderReason!=='string') throw Error('INVALID_JOB');
    p.lowYieldRounds ??= 0;
    p.suggestReview ??= false;
    if (!Array.isArray(p.order) || p.order.length!==terms.length ||
        p.order.some(i=>!count(i) || i>=terms.length) || new Set(p.order).size!==terms.length ||
        !count(p.lowYieldRounds) || typeof p.suggestReview!=='boolean') throw Error('INVALID_JOB');
    p.partialHistory ??= !!progress;
    p.filters ??= filterCounts();
    p.verifiedLists ??= 0;
    p.returns ??= 0;
    p.postOpenSkips ??= 0;
    p.recoveries ??= 0;
    p.lastSuccess ??= '';
    p.lastFailure ??= '';
    p.nextAction ??= '';
    p.currentWork ??= 0;
    if (![p.verifiedLists,p.returns,p.postOpenSkips,p.recoveries,p.currentWork,
        ...Object.keys(filterCounts()).map(k=>p.filters[k as Filter])].every(count) ||
        ![p.lastSuccess,p.lastFailure,p.nextAction].every(x=>typeof x==='string') ||
        !Array.isArray(p.terms)) throw Error('INVALID_JOB');
    for (const t of p.terms) {
      t.eligible ??= 0;
      t.matches ??= 0;
      if (!count(t.eligible) || !count(t.matches)) throw Error('INVALID_JOB');
    }
    if (typeof p.partialHistory!=='boolean') throw Error('INVALID_JOB');
    p.previousReads ??= 0;
    p.roundFailed ??= 0;
    p.roundEmpty ??= 0;
    p.roundCompleted ??= 0;
    p.turnRebuilt ??= false;
    p.action ??= '';
    if (!count(p.previousReads) || !terms.length || !Array.isArray(p.terms) || p.terms.length !== terms.length || !count(p.index) || !terms[p.index] ||
        !count(p.round) || !p.round || ![p.turnMs,p.turnVideos,p.roundFailed,p.roundEmpty,p.roundCompleted,p.noNewRounds,p.roundVideos,p.roundSaved,p.emptyVideos].every(count) ||
        p.terms.some((t,i)=>t.term!==terms[i] || ![t.turns,t.videos,t.duplicates,t.reads,t.analyzed,t.saved,t.ms].every(count)))
      throw Error('INVALID_JOB');
    if (!Array.isArray(p.events) || p.events.length>12 || !p.events.every(e=>typeof e==='string') ||
        typeof p.action!=='string' || typeof p.turnRebuilt!=='boolean' || typeof p.reason!=='string' || typeof p.ended!=='string') throw Error('INVALID_JOB');
    if (cache) {
      const data = JSON.parse(cache);
      for (const [id,v] of data.videos) {
        if (typeof id !== 'string' || !id || id.length>256 || !count(v.term) || !terms[v.term] ||
            ![v.reads,v.eligible,v.analyzed,v.saved,v.seenBy].every(count) || typeof v.reason!=='string') throw Error('INVALID_JOB');
        if (data.inherited && !v.reason) continue;
        if (![v.opens ?? 0,v.confirmed ?? 0,v.observed ?? 0].every(count)) throw Error('INVALID_JOB');
        this.videos.set(id,v);
      }
      for (const visit of data.partial ?? []) {
        const video = this.videos.get(visit.id);
        if (!video || video.reason || !Array.isArray(visit.comments) || visit.comments.length>100 ||
            !Array.isArray(visit.eligible) || !Array.isArray(visit.decisions))
          throw Error('INVALID_JOB');
        if (visit.filters && (!Array.isArray(visit.filters) || visit.filters.length>visit.comments.length ||
            visit.filters.some(([key,kind]:[string,string])=>!visit.comments.includes(key) || !Object.hasOwn(filterCounts(),kind)))) throw Error('INVALID_JOB');
        this.partial.set(visit.id,visit);
      }
    }
    // Explicit continuation gives a stopped search a fresh pass, retaining completed IDs.
    if (p.ended) {
      p.ended = '';
      p.noNewRounds = 0;
    }
  }
  get current() { return this.state.terms[this.state.index]; }
  get reads() { return this.state.terms.reduce((n,t)=>n+t.reads,this.state.previousReads); }
  private tick() {
    if (this.started === undefined) return;
    const now = performance.now();
    const ms = Math.floor(now-this.started);
    this.started += ms;
    this.state.turnMs += ms;
    this.current.ms += ms;
  }
  pause() { this.tick(); this.started = undefined; }
  resume() { this.started ??= performance.now(); }
  get running() { return this.started!==undefined; }
  // Only a saved, unfinished draft may override the current turn's stop.
  // Its original video still has to be found in a verified search response.
  recoverDraft(item:string) {
    if (!item || this.videos.get(item)?.reason) throw Error('WORKFLOW_REVIEW_REQUIRED');
    this.pendingVideo = item;
    this.recoveryStart = this.state.turnMs;
  }
  start() {
    this.state.currentWork=0;
    this.resume();
    this.current.turns = this.state.round;
    this.save();
  }
  private event(text:string) {
    const p = this.state;
    p.events.push('第 ' + p.round + ' 轮 · ' + this.current.term + ' · ' + text);
    p.events = p.events.slice(-12);
  }
  snapshot():[string,string] {
    this.tick();
    return [JSON.stringify(this.state),JSON.stringify({videos:[...this.videos],partial:[...this.partial.values()]})];
  }
  save() {
    this.write(...this.snapshot());
    this.lastSave = performance.now();
  }
  checkpoint() {
    if (this.started !== undefined && performance.now()-this.lastSave >= 5000) this.save();
  }
  action(label:string) {
    this.state.action = label;
    this.checkpoint();
  }
  verified(step:'list'|'opened'|'observed'|'return'|'postOpenSkip', id?:string) {
    const p = this.state;
    if (step==='list') p.verifiedLists++;
    if (step==='return') p.returns++;
    if (step==='postOpenSkip') p.postOpenSkips++;
    if (step==='opened' || step==='observed') {
      const video = id && this.videos.get(id);
      if (!video || this.active?.id!==id) throw Error('PLATFORM_SOURCE_IDENTITY_MISMATCH');
      const key = step==='opened' ? 'confirmed' : 'observed';
      video[key] = (video[key] ?? 0)+1;
    }
    const label = {list:'查询词与分类已核验',opened:'打开作品与卡片一致',observed:'已核验评论来源',return:'已返回原词列表',postOpenSkip:'打开后识别重复'}[step];
    p.lastSuccess = this.location()+' · '+label;
    this.checkpoint();
  }
  private location() {
    const p=this.state;
    return '第 '+p.round+' 轮 · 词 '+(p.index+1)+(p.currentWork ? ' · 作品 '+p.currentWork : '');
  }
  failure(code:string, next:string) {
    const p=this.state;
    p.lastFailure=this.location()+' · '+(p.action || '准备采集')+' · '+code;
    p.nextAction=next;
  }
  filter(c:Candidate, kind:Filter|undefined) {
    const v=this.active;
    if (!v || v.id!==c.item || !v.comments.includes(c.id)) return;
    const entries=v.filters ??= [];
    const i=entries.findIndex(([id])=>id===c.id);
    if (i>=0) {
      const before=entries[i][1];
      if (before===kind) return;
      if (this.state.filters[before]>0) this.state.filters[before]--;
      entries.splice(i,1);
    }
    if (kind) {
      entries.push([c.id,kind]);
      this.state.filters[kind]++;
    }
  }
  // A valid empty response is stronger evidence than an unchanged viewport.
  emptyList() {
    this.state.roundEmpty++;
    this.rotate('平台确认没有搜索结果');
  }
  recover(code:string) {
    if (this.pendingVideo || !['PLATFORM_COLLECTION_LIST_UNCONFIRMED',
        'PLATFORM_SEARCH_RESPONSE_UNCONFIRMED','PLATFORM_VIDEO_TAB_UNCONFIRMED',
        'PLATFORM_ITEM_RESTORE_TIMEOUT','PLATFORM_SEARCH_CONTEXT_MISMATCH',
        'PLATFORM_COLLECTION_COMMENTS_UNCONFIRMED'].includes(code)) return 'stop';
    const p = this.state;
    const action = p.action || '采集';
    if (this.active) this.defer(this.active.id);
    if (!p.turnRebuilt && !this.yieldTurn() && code!=='PLATFORM_COLLECTION_COMMENTS_UNCONFIRMED') {
      p.turnRebuilt = true;
      p.recoveries++;
      this.failure(code,'重新核验本词列表');
      this.event(action+' · '+code+' · 重新核验本词列表');
      this.save();
      return 'rebuild';
    }
    this.failure(code,'暂停本词，继续轮换');
    p.roundFailed++;
    this.event(action+' · '+code+' · 暂停本词');
    this.rotate('本词读取异常，已让出本轮');
    this.save();
    return 'next';
  }
  rotate(reason:string) {
    this.state.reason ||= reason;
  }
  yieldTurn() {
    this.tick();
    if (this.pendingVideo) {
      if (this.state.turnMs-this.recoveryStart>=180000) throw Error('WORKFLOW_REVIEW_REQUIRED');
      return false;
    }
    if (this.state.turnMs>=180000) this.rotate('本词已采集 3 分钟');
    return !!this.state.reason;
  }
  skip(id:string) {
    if (this.pendingVideo) return this.pendingVideo!==id;
    const video = this.videos.get(id);
    const bit = 1 << this.state.index;
    if (video && !video.reason) return (this.attempts.get(id) ?? 0) >= 2;
    if (video) {
      if (this.duplicates.has(id)) return true;
      this.current.duplicates++;
      this.duplicates.add(id);
      if (video.seenBy & bit) return true;
      video.seenBy |= bit;
    }
    // Do not spend every round on the same prefix when search restarts at card 1.
    this.recent.push(!!video);
    if (this.recent.length>10) this.recent.shift();
    if (this.recent.length===10 && this.recent.filter(Boolean).length>=8) {
      this.rotate('最近 10 个作品中至少 8 个重复');
    }
    return !!video;
  }
  begin(id:string) {
    this.tick();
    if (this.videos.get(id)?.reason) throw Error('INVALID_JOB');
    this.attempts.set(id,(this.attempts.get(id) ?? 0)+1);
    this.videoStart = this.state.turnMs;
    this.emptyPages = 0;
    this.visitComments.clear();
    if (!this.videos.has(id)) {
      this.videos.set(id,{term:this.state.index, reads:0, eligible:0, analyzed:0, saved:0, reason:'', seenBy:1<<this.state.index});
      this.current.videos++;
      this.state.roundVideos++;
    }
    const video = this.videos.get(id)!;
    this.state.currentWork=this.videos.size;
    if (this.partial.has(id)) {
      this.state.currentWork=[...this.videos.keys()].indexOf(id)+1;
    }
    video.opens = (video.opens ?? 0)+1;
    this.active = this.partial.get(id) ?? {id,comments:[],eligible:[],decisions:[]};
    this.partial.set(id,this.active);
    this.save();
  }
  observe(c:Candidate) {
    const v = this.active;
    if (!v || v.id!==c.item) return false;
    // On resume the first page is replayed. Count it only once, but allow
    // the collector to reach the interrupted batch farther down the video.
    if (v.comments.includes(c.id)) {
      this.visitComments.add(c.id);
      return true;
    }
    if (v.comments.length>=100) return false;
    this.visitComments.add(c.id);
    v.comments.push(c.id);
    this.videos.get(c.item)!.reads++;
    this.current.reads++;
    return true;
  }
  eligible(c:Candidate) {
    if (this.active?.id===c.item && !this.active.eligible.includes(c.id)) {
      this.active.eligible.push(c.id);
      this.current.eligible++;
      this.videos.get(c.item)!.eligible++;
    }
  }
  page(eligible:boolean) { this.emptyPages = eligible ? 0 : this.emptyPages+1; }
  videoLimit() {
    this.tick();
    if (this.pendingVideo) {
      this.yieldTurn();
      return '';
    }
    if (this.visitComments.size>=100) return '已读 100 条评论';
    if (this.emptyPages>=2) return '连续两页无有效评论';
    if (this.state.turnMs-this.videoStart>=60000) return '单个视频已采集 60 秒';
    return this.yieldTurn() ? this.state.reason : '';
  }
  private key(c:Candidate) {
    return createHash('sha256').update(JSON.stringify([c.item,c.id,c.subject,c.text])).digest('hex');
  }
  decision(c:Candidate) {
    if (this.active?.id===c.item) {
      const key = this.key(c);
      return this.active.decisions.find(([k])=>k===key)?.[1];
    }
  }
  analyzed(c:Candidate, decision:Selection) {
    if (this.active?.id!==c.item || this.decision(c)) return;
    this.active.decisions.push([this.key(c),decision]);
    this.videos.get(c.item)!.analyzed++;
    this.current.analyzed++;
    if (decision.match==='yes') this.current.matches++;
  }
  added(id:string) {
    this.current.saved++;
    this.state.roundSaved++;
    this.state.suggestReview=false;
    const video = this.videos.get(id);
    if (video) video.saved++;
    this.save();
  }
  finish(id:string,reason:string) {
    if (this.pendingVideo === id) this.pendingVideo = undefined;
    const v = this.videos.get(id);
    if (!v || this.active?.id!==id) throw Error('INVALID_JOB');
    v.reason = reason;
    this.partial.delete(id);
    this.active = undefined;
    const p = this.state;
    p.turnVideos++;
    p.roundCompleted++;
    p.emptyVideos = v.eligible ? 0 : p.emptyVideos+1;
    this.event('视频 ' + this.current.videos + ' · 已读 ' + v.reads + ' · 获客 ' + v.saved + ' · ' + reason);
    if (p.emptyVideos>=2) this.rotate('连续两个视频无有效评论');
    if (p.turnVideos>=3) this.rotate('本轮已处理 3 个视频');
    this.save();
  }
  defer(id:string, code='PLATFORM_COLLECTION_COMMENTS_UNCONFIRMED') {
    this.failure(/^PLATFORM_[A-Z_]+$/.test(code) ? code : 'COMMENTS_UNCONFIRMED',
      (this.attempts.get(id) ?? 0)>=2 ? '保留断点，等待手动继续' : '继续下一作品，保留一次补读机会');
    this.event((this.attempts.get(id) ?? 0)>=2 ? '视频补读失败，本次不再尝试' : '视频读取失败，保留一次补读机会');
    if (this.active?.id===id) this.active = undefined;
    this.save();
  }
  // Rotate a permutation of original indices. Cache bits, pending drafts and
  // per-term statistics always refer to the original user-confirmed order.
  private reorder() {
    const p=this.state;
    const previous=p.order;
    const ranks=p.terms.map(t=>[
      t.saved*60000/Math.max(t.ms,1000),
      t.matches*60000/Math.max(t.ms,1000),
      t.eligible/Math.max(1,t.reads),
      t.videos/Math.max(1,t.videos+t.duplicates),
    ]);
    const firstDifference=(i:number,j:number)=>ranks[i].findIndex((n,k)=>n!==ranks[j][k]);
    p.order=[...previous].sort((i,j)=>{
      const k=firstDifference(i,j);
      return k<0 ? 0 : ranks[j][k]-ranks[i][k];
    });
    const moved=p.order.findIndex((i,pos)=>i!==previous[pos]);
    if (moved<0) {
      p.orderReason='本轮沿用上轮顺序';
      return;
    }
    const why=['单位时间获客较多','单位时间命中较多','可送审比例较高','新视频比例较高'];
    const k=firstDifference(p.order[moved],previous[moved]);
    p.orderReason='原第 '+(p.order[moved]+1)+' 个词因'+why[k]+'，本轮移至第 '+(moved+1)+' 位';
  }
  advance() {
    if (this.pendingVideo) throw Error('WORKFLOW_REVIEW_REQUIRED');
    this.pause();
    const p = this.state;
    const reason = p.reason || '列表未出现新作品';
    this.current.last = reason;
    this.event(reason);
    p.reason = '';
    p.action = '';
    p.currentWork = 0;
    p.turnRebuilt = false;
    p.turnVideos = p.turnMs = p.emptyVideos = 0;
    this.recent = [];
    this.duplicates.clear();
    const next=p.order.indexOf(p.index)+1;
    if (next===p.terms.length) {
      // Zero leads is not exhaustion. Only count complete passes with
      // no newly seen or newly completed video and no failed source.
      const progressed = p.roundVideos > 0 || p.roundCompleted > 0;
      const failed = p.roundFailed;
      p.noNewRounds = progressed || failed ? 0 : p.noNewRounds+1;
      const blocked = failed===p.terms.length || (failed && !progressed);
      const unresolved = this.partial.size>0 && p.noNewRounds>=2;
      if (!this.partial.size && !failed) {
        if (p.roundEmpty===p.terms.length) p.ended = '所有搜索词均确认没有结果';
        else if (p.noNewRounds>=2) p.ended = '连续两轮没有新视频';
      }
      p.roundFailed = p.roundEmpty = p.roundCompleted = 0;
      if (!failed) {
        p.lowYieldRounds=p.roundSaved ? 0 : p.lowYieldRounds+1;
        p.suggestReview=!!p.ended || p.lowYieldRounds>=2;
      }
      if (!blocked && !unresolved && !p.ended && p.order.length>1) this.reorder();
      p.index=p.order[0];
      p.roundSaved = p.roundVideos = 0;
      p.round++;
      if (blocked || unresolved) {
        p.noNewRounds = 0;
        this.save();
        throw Error(unresolved ? 'PLATFORM_COLLECTION_COMMENTS_UNCONFIRMED' : 'PLATFORM_COLLECTION_LIST_UNCONFIRMED');
      }
    } else {
      p.index=p.order[next];
    }
    this.save();
    return p.ended ? undefined : this.current.term;
  }
}
