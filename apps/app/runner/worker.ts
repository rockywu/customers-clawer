import { legacyKeywordProgress, SearchProgress } from './search-progress.js';
import { searchRounds, drainedSource } from './search-rounds.js';
import { browse, pickerBridge, type Destination } from './browse.js';
import { taskPreview } from './preview.js';
import { deliveryLedger, ReplyBlocked } from './delivery-ledger.js';
import type { AISettings, Selection } from './semantic.js';
import { CommentWindow, commentRegion, selectedRegions } from './comment-window.js';
import { JobTrace } from './diagnostics.js';
import { loadWorkflow, type WorkflowPackage } from './workflow-package.js';
import { executeWorkflow } from './workflow.mjs';
import { analysisInput, checkFit } from './profile.js';
import { runAI, aiErrors } from './workflow-ai.js';
import { setTimeout as delay } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { loadProgram, type Program } from './program.js';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { BrowserContext } from 'playwright';
import { PlatformRiskGuard } from './risk-guard.js';
import { launchProfile } from './chrome-profile.js';
import { recordOutbound, type Outbound } from './inbox-store.js';

type AcquisitionPlatform = 'douyin' | 'kuaishou' | 'xhs';
type AcquisitionMode = 'keyword' | 'peer' | 'live';
type Identity = { web_id: string; display_name: string };
type Candidate = {
  uid?: string;
  parent: string | null;
  root: string | null;
  subject: string;
  name: string;
  text: string;
  id: string;
  published: string | null;
  commentRegion?: string|null;
  item: string;
};
type Source = {
  version: number; chain: string; mode: string; root_comment_id: string | null;
  subject: { id: string; id_kind: string; profile_url: string; uid?: string };
  content: { url: string; title: string; id: string; author_id?: string };
};
const [directory, job] = process.argv.slice(2);
if (job === '--inbox') {
  const { runInbox } = await import('./inbox.js');
  const [, , local, accountId] = process.argv.slice(2);
  await runInbox(directory,local,accountId);
} else {
const db = new DatabaseSync(join(directory, 'collection.sqlite'));
db.exec('PRAGMA busy_timeout = 3000');
const row = db
  .prepare("SELECT platform, config, owner, account_id, schedule_id, workflow_sha, workflow_revision, root_job, attempt_id, comment_days, comment_regions, video_ids, reads, search_progress, search_cache, json_extract(diagnostic,'$.commentStats') AS previous_stats, json_extract(diagnostic,'$.aiSkipped') AS ai_skipped, json_extract(diagnostic,'$.aiSplits') AS ai_splits FROM jobs WHERE id=? AND state='running'")
  .get(job);
if (!row || !(row.platform === 'douyin' || row.platform === 'kuaishou' || row.platform === 'xhs')) throw Error('INVALID_JOB');
const platform: AcquisitionPlatform = row.platform;
const domain = platform === 'xhs' ? 'xiaohongshu' : platform;
const expectedOwner = row.owner;
const manualStart = row.schedule_id === null;
const workflowSHA = typeof row.workflow_sha === 'string' ? row.workflow_sha : undefined;
const localWorkflow = String(row.workflow_revision).startsWith('local:');
const lineageRoot = row.root_job;
const commentDays = row.comment_days;
const regionData = row.comment_regions;
const videos = row.video_ids === null ? null : new Set<string>(JSON.parse(String(row.video_ids)));
const workerAttempt = typeof row.attempt_id === 'string' ? row.attempt_id : null;
const account = String(row.account_id);
const legacy = account === 'legacy-' + platform;
if (!legacy && !/^[0-9a-f]{32}$/.test(account)) throw Error('INVALID_JOB');
type Config = {
  platform: AcquisitionPlatform;
  mode: AcquisitionMode;
  channel: string;
  ai: AISettings;
  source: string;
  searchTerms?: string[];
  target: number;
  keywords: string[];
};
const task: Config | null = row.config ? JSON.parse(String(row.config)) : null;
const controller = new AbortController();
const { signal } = controller;
let browser: BrowserContext | undefined;
let guard: PlatformRiskGuard | undefined;
let closing: Promise<void> | undefined;
let finishing = false;
let outboundIndexFailed = false;
let preview: ReturnType<typeof taskPreview> | undefined;
function closeBrowser() {
  if (browser) closing ??= browser.close();
  return closing;
}
function abort(reason: Error) {
  controller.abort(reason);
  void closeBrowser()?.catch(() => {
    process.exitCode = 1;
  });
}
const messages = createInterface({ input: process.stdin, crlfDelay: Infinity });
let lease: ReturnType<typeof setTimeout> | undefined;
let leaseWall = 0;
let leaseMono = 0;
let holding: 'lease-wait' | 'storage-wait' | undefined;
let renewalRevision = 0;
let deliveryStarted = false;
let deadline = Infinity;
const holdMessage = () => holding === 'storage-wait'
  ? '本机记录暂时不可用，已暂停，正在复查'
  : '授权服务暂时不可用，已暂停，正在重新连接';
function updateHoldStage() {
  if (finishing || signal.aborted) return;
  try {
    db.prepare("UPDATE jobs SET stage=? WHERE id=? AND state='running' AND ai_wait IS NULL")
      .run(holding ? holdMessage() : lastLabel, job);
  } catch (error) {
    // A locked store is itself a reason to wait, never a new lease.
    if (!(error instanceof Error && 'errcode' in error && [5,6].includes(Number(error.errcode)))) abort(Error('STORAGE'));
  }
}

type Frame = {
  adding: boolean;
  browse?: Destination;
  op: 'authorize' | 'start';
  scriptVersion: number;
  leaseMs: number;
  scripts: Program | WorkflowPackage;
};
let resolveRelease: (frame: Frame) => void;
let rejectRelease: (reason: Error) => void;
const releaseReady = new Promise<Frame>((resolve, reject) => {
  resolveRelease = resolve;
  rejectRelease = reject;
});
let received = false;
function setLease(ms: unknown) {
  if (
    typeof ms !== 'number' ||
    !Number.isSafeInteger(ms) ||
    ms <= 0 ||
    ms > 90_000 ||
    (received && (Date.now() >= leaseWall || performance.now() >= leaseMono))
  ) {
    abort(Error('SCRIPT_EXPIRED'));
    return false;
  }
  clearTimeout(lease);
  leaseWall = Date.now() + ms;
  leaseMono = performance.now() + ms;
  lease = setTimeout(() => abort(Error('SCRIPT_EXPIRED')), ms);
  if (holding) {
    holding = undefined;
    updateHoldStage();
  }
  return true;
}
signal.addEventListener('abort', () => rejectRelease(signal.reason), { once: true });
let browsing = false;
const picker = pickerBridge(line => process.stdout.write(line));
messages.on('line', (line) => {
  if (received && !task && /^(pick|applied):/.test(line)) return picker.command(line);
  if (line === 'preview' || line === 'focus' || line === 'preview-off') {
    preview?.(line);
    return;
  }
  if (received && (line === 'lease-wait' || line === 'storage-wait')) {
    if (deliveryStarted) return abort(Error('LEASE_LOST'));
    if (!holding) renewalRevision++;
    if (holding !== line) {
      holding = line;
      updateHoldStage();
    }
    return;
  }
  if (line === 'lease-lost') return abort(Error('LEASE_LOST'));
  if (line === 'stop') return abort(Error('STOP'));
  try {
    if (line.length > 2 * 1024 * 1024 || signal.aborted) throw Error('SCRIPT_INVALID');
    const frame = JSON.parse(line);
    if (frame.op === 'start' && !received && task && setLease(frame.leaseMs)) {
      received = true;
      resolveRelease(frame);
    } else if (frame.op === 'authorize' && !received && !task && setLease(frame.leaseMs)) {
      received = true;
      resolveRelease(frame);
    } else if (frame.op === 'lease' && received) setLease(frame.leaseMs);
    else throw Error('SCRIPT_INVALID');
  } catch {
    abort(Error('SCRIPT_INVALID'));
  }
});
messages.on('close', () => {
  if (!finishing) abort(Error('STOP'));
});
process.on('SIGTERM', () => abort(Error('STOP')));
const trace = new JobTrace(Number(row.ai_skipped ?? 0),Number(row.ai_splits ?? 0));
const recovery = {
  consecutiveSkips:0,
  record(action:'split'|'skip') {
    if (action==='split') trace.aiSplits++;
    else trace.aiSkipped++;
  },
};
trace.stage('领取脚本');
let encounteredVerification = false;
let recordedVerification = false;
function markVerification() {
  if (platform !== 'douyin' || recordedVerification) return;
  encounteredVerification = true;
  try {
    recordedVerification = db.prepare('UPDATE jobs SET verification_seen=1 WHERE id=?').run(job).changes === 1;
  } catch {
    console.error('VERIFICATION_STATE_UNAVAILABLE');
  }
}
const onEvidence = (source: string, rule: string, inspection?: string) => {
  trace.detection(source, rule, inspection);
  markVerification();
};
const status = db.prepare(
  "UPDATE jobs SET stage=?, reads=max(reads,?), diagnostic=? WHERE id=? AND state='running'",
);
let lastStage = '领取脚本';
let lastLabel = lastStage;
let commentWindow: CommentWindow | undefined;
let search:SearchProgress|undefined;
let legacySearch: ReturnType<typeof legacyKeywordProgress> | undefined;
let replyBlocked = false;
let previousReads = 0;
let currentReads = 0;
let round: ReturnType<typeof searchRounds> | undefined;
const readCount = () => search?.reads ?? Math.max(previousReads + currentReads, commentWindow?.observedCount ?? 0);
function nextTerm(saved:number) {
  if (!round?.advance(saved)) return false;
  previousReads += currentReads;
  currentReads = 0;
  return true;
}
function report(stage: string, count = 0) {
  lastStage = stage;
  signal.throwIfAborted();
  trace.stage(stage);
  currentReads = Math.max(currentReads,count);
  search?.checkpoint();
  if (legacySearch && round) {
    legacySearch.update(round.index,currentReads);
    db.prepare("UPDATE jobs SET search_progress=? WHERE id=? AND state='running'").run(legacySearch.snapshot(),job);
  }
  let label = stage;
  if (search) {
    const {round, index, terms, order} = search.state;
    label += ` · 第 ${round} 轮 · 搜索词 ${order.indexOf(index)+1}/${terms.length}`;
  } else if (round && round.count > 1) {
    label += ` · 搜索词 ${round.index+1}/${round.count}`;
  }
  lastLabel = label;
  if (!status.run(holding ? holdMessage() : label, readCount(), task || browsing ? trace.encode() : null, job).changes) throw Error('STOP');
}
async function run() {
  if (
    task &&
    (task.platform !== platform || (platform === 'xhs' && (task.mode !== 'peer' || task.ai?.send)) || !task.ai?.target?.trim() ||
      (task.channel !== 'manual' &&
        (task.mode === 'live' || !['comment_reply', 'private_message'].includes(task.channel))))
  )
    throw Error('INVALID_JOB');
  if (commentDays!==null && (typeof commentDays!=='number' || !task || task.mode==='live')) throw Error('INVALID_JOB');
  const regions = regionData === null ? [] : selectedRegions(JSON.parse(String(regionData)));
  if (regions.length && (platform !== 'douyin' || commentDays === null)) throw Error('INVALID_JOB');
  commentWindow = commentDays===null ? undefined : new CommentWindow(commentDays,regions);
  trace.commentStats=commentWindow?.stats;
  if (task) round = searchRounds(task);
  const frame = await releaseReady;
  if (task && (frame.scriptVersion < 4 || (task.ai.send && (!manualStart || task.channel === 'manual'))))
    throw Error('INVALID_JOB');
  if (frame.browse && (task || frame.adding || !expectedOwner ||
      (frame.browse.mode !== 'profile' && platform !== 'douyin'))) throw Error('INVALID_JOB');
  if (frame.adding && (task || expectedOwner)) throw Error('INVALID_JOB');
  const entry = platform + '.' + (task?.mode ?? (frame.adding ? 'add' : 'verify'));
  const plan = workflowSHA ? loadWorkflow(frame.scripts as WorkflowPackage, entry, workflowSHA) : undefined;
  if (task?.ai.send && round!.count > 1 && plan?.engine !== 2) throw Error('MULTI_SEND_UNSUPPORTED');
  if (localWorkflow && (!plan || plan.engine !== 2 || task?.ai.send))
    throw Error('INVALID_JOB');
  if (plan && (!task || (!manualStart && task.channel !== 'manual') || (plan.engine === 1 && (!manualStart || task.ai.send))))
    throw Error('INVALID_JOB');
  // A delivery run can have effects even if the last receipt was lost. Never rebuild
  // its in-memory queue from stale drafts or carry a sending grant across attempts.
  if (plan && task?.ai.send && (lineageRoot || db.prepare('SELECT 1 FROM leads WHERE job=? LIMIT 1').get(job)))
    throw Error('WORKFLOW_REVIEW_REQUIRED');
  const execute = plan ? undefined : await loadProgram(frame.scripts as Program, frame.scriptVersion, entry);
  signal.throwIfAborted();
  const profile = legacy
    ? join(directory, 'profiles', platform)
    : join(directory, 'profiles', platform, account);
  mkdirSync(profile, { recursive: true, mode: 0o700 });
  report('正在启动 Chrome');
  browser = await launchProfile(profile, !!frame.browse && frame.browse.mode !== 'profile')
    .catch(() => {
      throw Error('CHROME');
    });
  browser.on('close', () => {
    if (!finishing) controller.abort(Error('CLOSED'));
  });
  signal.throwIfAborted();
  const page = browser.pages()[0] ?? (await browser.newPage());
  deadline = Date.now() + (plan?.doc.settings.timeoutMs ?? (task ? 3600000 : 330000));
  function authorized() {
    signal.throwIfAborted();
    if (Date.now() >= leaseWall || performance.now() >= leaseMono) throw Error('SCRIPT_EXPIRED');
    if (Date.now() >= deadline) throw Error('TIMEOUT');
  }
  let verified: { identity: Identity; webUserId?: string; initial: string } | undefined;
  if (task) {
    const control = taskPreview(page, platform, () =>
      !finishing && !signal.aborted && Date.now() < leaseWall && performance.now() < leaseMono && Date.now() < deadline,
    );
    // Allow focusing the original login window without mirroring its QR code.
    preview = operation => {
      if (verified || operation !== 'preview') control(operation);
    };
  }
  const session = async () => {
    const cookies = await page.context().cookies('https://www.' + domain + '.com/');
    if (platform === 'xhs') return cookies.find(c => c.name === 'web_session')?.value;
    if (platform === 'kuaishou') return cookies.find((c) => c.name === 'userId')?.value;
    return (
      cookies.find((c) => c.name === 'sessionid')?.value ??
      cookies.find((c) => c.name === 'sessionid_ss')?.value
    );
  };

  // The native side never extends a lease on a failed heartbeat. Pause at
  // authorization boundaries, including signed v5's separate search preflight.
  let checkedRevision = 0;
  async function waitForRenewal() {
    while (holding || checkedRevision !== renewalRevision) {
      authorized();
      if (holding) {
        await delay(200, undefined, {signal});
        continue;
      }
      const revision = renewalRevision;
      if (verified) {
        if (await session() !== verified.initial) throw Error('CHANGED');
        if (!db.prepare("SELECT 1 FROM jobs WHERE id=? AND state='running' AND verified=1 AND owner=?")
          .get(job, verified.identity.web_id)) throw Error('STOP');
      }
      guard?.invalidate();
      checkedRevision = revision;
    }
    authorized();
    return checkedRevision;
  }
  async function commitIdentity(identity: Identity, webUserId?: string) {
    await waitForRenewal();
    const origin = new URL(page.url());
    if (
      origin.origin !== 'https://www.' + domain + '.com' ||
      !identity?.web_id ||
      !identity.display_name ||
      (expectedOwner && expectedOwner !== identity.web_id)
    )
      throw Error('CHANGED');
    const revision = renewalRevision;
    const initial = await session();
    authorized();
    // An identity read spanning an interruption cannot establish ownership.
    if (holding || revision !== renewalRevision) throw Error('CHANGED');
    if (!initial || (platform === 'kuaishou' && initial !== webUserId))
      throw Error('PLATFORM_LOGIN_REQUIRED');
    if (verified) {
      if (verified.initial !== initial || verified.identity.web_id !== identity.web_id)
        throw Error('CHANGED');
      return;
    }
    report('已核验账号');
    db.exec('BEGIN IMMEDIATE');
    try {
      const duplicate = db
        .prepare('SELECT id FROM platform_accounts WHERE platform=? AND owner=? AND removed=0')
        .get(platform, identity.web_id);
      if (duplicate && duplicate.id !== account) throw Error('ACCOUNT_EXISTS');
      if (
        !db
          .prepare("UPDATE jobs SET owner=?, nickname=?, verified=1 WHERE id=? AND state='running'")
          .run(identity.web_id, identity.display_name, job).changes
      )
        throw Error('STOP');
      if (
        !db
          .prepare(
            'UPDATE platform_accounts SET owner=?,nickname=?,verified_at=unixepoch() WHERE id=? AND removed=0',
          )
          .run(identity.web_id, identity.display_name, account).changes
      )
        throw Error('STOP');
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    verified = { identity, webUserId, initial };
  }
  function previousVerification() {
    if (!verified) throw Error('CHANGED');
    const { identity } = verified;
    const previous = db
      .prepare(
        `SELECT stage FROM jobs WHERE account_id=? AND owner=? AND id<?
      AND json_extract(config,'$.mode')='keyword' AND state IN ('done','failed')
      AND (state='done' OR stage LIKE '平台要求验证%') ORDER BY id DESC LIMIT 1`,
      )
      .get(account, identity.web_id, job);
    return String(previous?.stage).startsWith('平台要求验证');
  }
  function startGuard() {
    if (!task || !verified || guard) throw Error('INVALID_JOB');
    guard = new PlatformRiskGuard(page.context(), async (reason) => abort(reason), {
      onEvidence,
      loginPlatform: platform,
    });
  }
  async function check() {
    if (!guard) throw Error('INVALID_JOB');
    for (;;) {
      await waitForRenewal();
      const revision = renewalRevision;
      await guard.check();
      if (legacyRegions) await legacyRegions.ready();
      authorized();
      if (!holding && revision === renewalRevision) return;
    }
  }
  const insert =
    db.prepare(`INSERT INTO leads(job, subject, name, comment, profile, source, comment_id, published, detail,
      workflow_pending, workflow_scenario, acquisition_attempt, local_path)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(job,subject) DO NOTHING`);
  let saved = plan ? Number(db.prepare('SELECT count(*) AS n FROM leads WHERE job=?').get(job)?.n) : 0;
  if (!plan && task?.mode === 'keyword' && task.source)
    legacySearch = legacyKeywordProgress(task.searchTerms?.length ? task.searchTerms : [task.source]);
  if (plan && task?.mode==='keyword') {
    const checkpoint = db.prepare("UPDATE jobs SET search_progress=?,search_cache=? WHERE id=? AND state='running'");
    const terms = task.searchTerms?.length ? task.searchTerms : [task.source];
    search = new SearchProgress(terms, row!.search_progress as string|null, row!.search_cache as string|null,
      (state,cache) => {
        if (!checkpoint.run(state,cache,job).changes) throw Error('STOP');
      });
    // Old tasks have only hit records, not proof that a whole video was processed.
    if (!row!.search_progress) {
      // Match workspace::observed_reads for old runs stopped after filtering
      // the last page, before their next progress report.
      const stats = JSON.parse(String(row!.previous_stats ?? '{}'));
      const filtered = ['expired','unknown','analyzed','outsideRegion','unknownRegion']
        .reduce((n,k)=>n+(Number.isSafeInteger(stats?.[k]) ? stats[k] : 0),0);
      search.state.previousReads = Math.max(Number(row!.reads ?? 0), filtered);
      search.state.partialHistory=search.state.previousReads>0;
    }
    if (!row!.search_progress && saved) {
      for (const hit of db.prepare("SELECT json_extract(detail,'$.searchTerm') AS term, count(*) AS n,max(workflow_pending) AS pending FROM leads WHERE job=? GROUP BY json_extract(detail,'$.searchTerm')").all(job)) {
        const index = terms.indexOf(String(hit.term));
        if (index<0) continue;
        search.state.terms[index].saved=Number(hit.n);
        if (hit.pending) search.state.index=index;
      }
    }
    if (saved) {
      const pending = db.prepare("SELECT json_extract(detail,'$.contentId') AS item FROM leads WHERE job=? AND workflow_pending=1 LIMIT 1").get(job);
      if (pending) search.recoverDraft(String(pending.item ?? ''));
    }
  }
  const known = db.prepare('SELECT workflow_pending,workflow_scenario,comment_id,comment,detail FROM leads WHERE job=? AND subject=?');
  const lineage = new Set<string>();
  if (plan && lineageRoot) {
    for (const previous of db.prepare('SELECT id FROM jobs WHERE (root_job=? OR id=?) AND id<>?').all(lineageRoot,lineageRoot,job)) {
      for (const lead of db.prepare('SELECT subject FROM leads WHERE job=?').all(previous.id))
        if (typeof lead.subject === 'string') lineage.add(lead.subject);
    }
  }
  function savedDecision(candidate: Candidate, item = known.get(job,candidate.subject)): Selection | undefined {
    if (!plan) return;
    if (!item?.workflow_pending || item.comment_id !== candidate.id || item.comment !== candidate.text) return;
    const detail = JSON.parse(String(item.detail));
    if (detail.contentId !== candidate.item) return;
    return {match:'yes',fit:detail.fit,reason:detail.reason,demand:detail.demand,score:detail.score,scenario:Number(item.workflow_scenario)};
  }
  // A video can return many pages or reappear after a search change.
  // NULL denotes older tasks for which the complete set was never recorded.
  function collectedVideo(id:string) {
    if (!task || task.mode==='live' || !videos || videos.has(id)) return;
    authorized();
    if (!verified || typeof id!=='string' || !id.trim() || id.length>256) throw Error('PLATFORM_SOURCE_INVALID');
    if (!db.prepare("UPDATE jobs SET video_ids=json_insert(video_ids,'$[#]',?) WHERE id=? AND state='running' AND verified=1")
      .run(id,job).changes) throw Error('STOP');
    videos.add(id);
  }
  let legacyRegions: {label(c: Candidate): string|null|undefined; ready(): Promise<void>; dispose(): void} | undefined;
  // Owner is fixed by the verified profile lock. The reservation remains
  // authoritative at send time, even after a fresh AI decision.
  const priorRecipients = new Set<string>();
  const excluded = new Set<string>();
  if (task?.ai.send && expectedOwner) {
    for (const item of db.prepare('SELECT subject FROM deliveries WHERE platform=? AND owner=?').iterate(platform, expectedOwner))
      priorRecipients.add(String(item.subject));
  }
  function candidateAllowed(c: Candidate, analyzing=false) {
    // Signed v5 scripts expose candidates but no empty-page callback.
    if (!plan) collectedVideo(c.item);
    if (legacySearch && round) legacySearch.observe(round.index,'videos',c.item);
    if (priorRecipients.has(c.subject)) {
      excluded.add(c.subject);
      if (trace.commentStats) trace.commentStats.priorRecipients = excluded.size;
      return false;
    }
    if (legacyRegions) c.commentRegion = legacyRegions.label(c);
    if (!verified || !task || lineage.has(c.subject) || c.uid === verified.identity.web_id ||
        c.subject === verified.identity.web_id || (verified.webUserId && c.uid === verified.webUserId)) return false;
    const existing = known.get(job,c.subject);
    if (existing) return !!savedDecision(c,existing);
    if (saved >= task.target) return false;
    const accepted = !commentWindow || commentWindow.accept(c,Date.now(),analyzing);
    if (commentWindow) search?.filter(c,commentWindow.exclusion(c));
    if (accepted && analyzing && legacySearch && round) legacySearch.observe(round.index,'eligible',JSON.stringify([c.item,c.id]));
    return accepted;
  }
  async function recheck(beforeGuard = false) {
    for (;;) {
      if (beforeGuard) await waitForRenewal();
      else {
        guard?.invalidate();
        await check();
      }
      const revision = renewalRevision;
      const origin = new URL(page.url()).origin;
      const liveOrigin = task?.mode === 'live' && origin === 'https://live.'+platform+'.com';
      if (!verified || (plan && origin !== 'https://www.'+domain+'.com' && !liveOrigin) ||
          (await session()) !== verified.initial) throw Error('CHANGED');
      authorized();
      if (!holding && revision === renewalRevision) break;
    }
    if (
      !db
        .prepare("SELECT 1 FROM jobs WHERE id=? AND state='running' AND verified=1 AND owner=?")
        .get(job, verified.identity.web_id)
    )
      throw Error('STOP');
  }
  function recordTerm(term: string) {
    authorized();
    if (
      !task ||
      task.mode !== 'keyword' ||
      task.source ||
      !term.trim() ||
      term.length > 32 ||
      /[\r\n\0]/.test(term) ||
      !db
        .prepare(
          "UPDATE jobs SET config=json_set(config,'$.source',?) WHERE id=? AND state='running' AND verified=1 AND json_extract(config,'$.source')=''",
        )
        .run(term, job).changes
    )
      throw Error('INVALID_JOB');
  }
  let aiTimeout = 98000;
  async function ai(op: 'search' | 'analyze' | 'reply', input: object) {
    if (!task || (op === 'reply' && task.channel === 'manual')) throw Error('INVALID_JOB');
    const beforeGuard = op === 'search' && !guard && task.mode === 'keyword' && !task.source;
    const source = new URL(page.url());
    const verifyAI = async () => {
      await recheck(beforeGuard);
      if (op !== 'search' && (plan || op==='analyze')) {
        const current = new URL(page.url());
        if (current.origin !== source.origin || current.pathname !== source.pathname || current.searchParams.getAll('modal_id').join() !== source.searchParams.getAll('modal_id').join())
          throw Error('PLATFORM_SOURCE_MISMATCH');
      }
    };
    let payload = op === 'analyze' ? analysisInput(input,task.ai.profile) : input;
    if (op === 'reply' && 'persona' in input && input.persona && typeof input.persona === 'object')
      payload = {...input, persona:{...input.persona, forbidden:task.ai.forbidden}};
    const running = search?.running;
    search?.pause();
    try {
      const result = await runAI(db,job,op,payload,{
        signal,report,timeout:aiTimeout,check:verifyAI,recovery,
      });
      await verifyAI();
      return result;
    } finally {
      if (running) search?.resume();
    }
  }
  const ledger = deliveryLedger(db, job, platform, task, manualStart, async () => {
    await recheck();
    if (!verified) throw Error('CHANGED');
    return verified.identity.web_id;
  }, account);
  const { blockDraft, verify, remainingDelay } = ledger;
  async function reserve(...args: Parameters<typeof ledger.reserve>) {
    await waitForRenewal();
    deliveryStarted = true;
    return ledger.reserve(...args);
  }
  async function draft(candidate: Candidate, text: string) {
    try {
      await ledger.draft(candidate,text);
    } catch (error) {
      if (!(error instanceof ReplyBlocked)) throw error;
      authorized();
      ledger.rejectDraft(candidate);
      replyBlocked = true;
    }
  }
  async function submit(candidate: Candidate, source: Source, decision?: Selection, confirmSource?: () => void) {
    if (
      !task || !decision ||
      decision.match !== 'yes' ||
      ![1, 2, 3].includes(decision.score) ||
      !decision.reason ||
      !decision.demand ||
      !Number.isInteger(decision.scenario) ||
      decision.scenario < 0 ||
      decision.scenario > task.ai.rules.length
    )
      throw Error('AI_INVALID');
    checkFit(task.ai.profile,decision.fit,candidate.text);
    if (source.content.id !== candidate.item || !candidate.id || !candidate.subject)
      throw Error('INVALID_JOB');
    if (lineage.has(candidate.subject)) return {event:randomUUID(),added:false};
    const pending = savedDecision(candidate);
    if (!verified || (!pending && saved >= task.target)) throw Error('INVALID_JOB');
    const { identity, webUserId } = verified;
    await recheck();
    confirmSource?.();
    if (
      candidate.uid === identity.web_id ||
      candidate.subject === identity.web_id ||
      (webUserId && candidate.uid === webUserId)
    )
      return { event: randomUUID(), added: false };
    if (pending) return {event:randomUUID(),added:true};
    if (legacyRegions) candidate.commentRegion = legacyRegions.label(candidate);
    if (commentWindow && !commentWindow.accept(candidate)) return {event:randomUUID(),added:false};
    if (legacySearch && round) legacySearch.observe(round.index,'matches',JSON.stringify([candidate.item,candidate.id]));
    db.exec('BEGIN IMMEDIATE');
    try {
      report('正在保存线索');
      const added =
        insert.run(
          job,
          candidate.subject,
          candidate.name,
          candidate.text,
          source.subject.profile_url,
          // Card navigation parameters are transient, never archive them.
          platform === 'xhs' ? 'https://www.xiaohongshu.com/explore/' + candidate.item : source.content.url,
          candidate.id,
          candidate.published,
          JSON.stringify({
            searchTerm: task.mode === 'keyword' ? search?.current.term ?? round?.term : undefined,
            title: source.content.title,
            contentId: source.content.id,
            observed: Date.now(),
            commentRegion: platform === 'douyin' && task.mode !== 'live' ? commentRegion(candidate.commentRegion) : undefined,
            score: decision.score,
            fit: decision.fit,
            reason: decision.reason,
            demand: decision.demand,
            scenario: task.ai.rules[decision.scenario - 1]?.condition ?? '',
          }),
          // Pending rows are held back from archiving only for resumable drafts.
          plan && !task.ai.send && task.channel !== 'manual' && (!task.ai.strict || decision.scenario > 0) ? 1 : 0,
          plan ? decision.scenario : 0,
          plan ? workerAttempt : null,
          // Store only the missing coordinates. The lead already has the profile,
          // original text, entry, comment, publication time and canonical work URL.
          source.version === 1 && source.chain === platform + '.' + task.mode &&
            source.mode === task.mode && source.subject.id === candidate.subject &&
            candidate.root === source.root_comment_id ? JSON.stringify({
              version: 1, chain: source.chain, kind: source.subject.id_kind, uid: source.subject.uid,
              author: source.content.author_id, parent: candidate.parent, root: candidate.root,
            }) : null,
        ).changes > 0;
      if (added) search?.added(candidate.item);
      db.exec('COMMIT');
      if (added) {
        saved++;
        if (legacySearch && round) legacySearch.saved(round.index);
      }
      return { event: randomUUID(), added };
    } catch (error) {
      // The final interruption checkpoint must never overwrite the last
      // committed counters with those of a rolled-back lead.
      search = undefined;
      db.exec('ROLLBACK');
      throw error;
    }
  }
  async function waitForDelivery(active: AbortSignal) {
    if (!verified || !manualStart || !task?.ai.send) throw Error('INVALID_JOB');
    await waitForRenewal();
    deliveryStarted = true;
    for (;;) {
      active.throwIfAborted();
      await recheck();
      const ms = remainingDelay(verified.identity.web_id);
      if (!ms) return;
      if (Date.now() + ms >= deadline) throw Error('DELIVERY_INTERVAL');
      report('发送间隔 · ' + Math.ceil(ms / 1000) + ' 秒');
      await delay(Math.min(1000, ms), undefined, {signal:active});
    }
  }
  let lastReceipt = 0;
  const scriptTask = task && structuredClone(task);
  if (scriptTask) scriptTask.ai.forbidden = '';
  const host = Object.freeze({
      waitForDelivery,
      platform,
      page,
      signal,
      report,
      commitIdentity,
      // The signed script gets its own copy. In particular, changing nested
      // AI settings must never turn a draft into permission to send.
      task: scriptTask && Object.freeze({...scriptTask, source:search?.current.term ?? round!.term}),
      turn:search,
      manualStart,
      previousVerification,
      startGuard,
      check,
      submit,
      eligible: (c:Candidate) => candidateAllowed(c,true),
      recordTerm,
      ai,
      draft,
      blockDraft,
      savedDecision: (c:Candidate) => savedDecision(c),
      recheckOwner: () => recheck(true),
      collectedVideo,
      commentBatch: commentWindow && plan ? {
        size: plan.doc.nodes.find((node:{type:string})=>node.type==='comments.read')?.config.batchSize,
        allow: (candidate:Candidate) => candidateAllowed(candidate),
        waiting: (count:number, size:number, reads:number) => report('已收集 '+count+' / '+size+' 条符合条件的评论',reads),
      } : undefined,
      skippedWork(reason:string) {
        authorized();
        if (!db.prepare("UPDATE jobs SET skipped=skipped+1,skip_reason=? WHERE id=? AND state='running'").run(reason,job).changes)
          throw Error('STOP');
        report('已跳过无法读取的作品 · '+reason);
      },
      savedCount: () => saved,
      termLimit: () => search ? task!.target : round!.limit,
      nextSearchTerm(exhausted:boolean) {
        authorized();
        if (search) {
          if (saved >= task!.target || !exhausted) return;
          const next = search.advance();
          if (next) report('切换搜索词');
          return next;
        }
        if (!round || (saved < round.limit && !exhausted) || !nextTerm(saved)) return;
        return round.term;
      },
      drainedSource,
      pendingDrafts: () => !!db.prepare('SELECT 1 FROM leads WHERE job=? AND workflow_pending=1').get(job),
      reserve,
      recordOutbound(event: Outbound) {
        if (platform !== 'douyin' || task?.channel !== 'private_message' || !task.ai.send) throw Error('INVALID_JOB');
        try {
          const policy = db.prepare('SELECT server_id FROM platform_account_policies WHERE account_id=?').get(account);
          if (typeof policy?.server_id !== 'string') throw Error('ACCOUNT_POLICY_MISSING');
          recordOutbound(db, policy.server_id, event);
        } catch {
          outboundIndexFailed = true;
        }
      },
      verify(candidate: Candidate, receipt: string) {
        verify(candidate, receipt);
        lastReceipt = performance.now();
      },
      observer: () =>
        new PlatformRiskGuard(
          page.context(),
          async (reason) => {
            throw reason;
          },
          { onEvidence, mode: 'manual-recheck', loginPlatform: platform, beforeObserve: waitForRenewal },
        ),
      remaining: () =>
        Math.max(
          0,
          Math.min(30_000, deadline - Date.now(), leaseWall - Date.now(), leaseMono - performance.now()),
        ),
  });
  const verificationHost = {
    ...host,
    report(stage:string,count?:number) {
      if (stage.startsWith('请在 Chrome 手动完成') || stage.startsWith('页面检查较慢')) search?.pause();
      else if (stage.startsWith('已完成验证')) search?.resume();
      report(stage,count);
    },
    startVerificationGuard() { startGuard(); return guard!; },
    abortVerification: () => abort(Error(guard?.observationTimedOut ? 'PLATFORM_RISK_OBSERVATION_TIMEOUT' : 'RECHECK_VERIFICATION_PENDING')),
  };
  const runtime = new URL('./workflow-platform.mjs',import.meta.url).href;
  if (plan) {
    const { browserWorkflow } = await import(runtime);
    const adapter = browserWorkflow(verificationHost);
    for (const name of ['comment.reply','message.send']) {
      const operation = adapter.operations[name];
      adapter.operations[name] = async (...args: Parameters<typeof operation>) => {
        try { return await operation(...args); }
        catch (error) {
          if (!(error instanceof ReplyBlocked)) throw error;
          replyBlocked = true;
          return {port:'ok'};
        }
      };
    }
    try {
      const budget = db.prepare('SELECT workflow_steps,workflow_ms FROM jobs WHERE id=?').get(job)!;
      const usedMs = Number(budget.workflow_ms);
      // Waiting for renewal also consumes the remaining resumed workflow budget.
      deadline = Math.min(deadline, Date.now() + plan.doc.settings.timeoutMs - usedMs);
      const checkpoint = db.prepare("UPDATE jobs SET workflow_steps=?,workflow_ms=?,workflow_node=? WHERE id=? AND state='running'");
      const started = performance.now();
      const result = await executeWorkflow(plan,adapter.inputs,adapter.operations,{
        signal,
        usedMs,
        usedSteps: Number(budget.workflow_steps),
        aiAttempts: true,
        before: async (node: {id: string; timeoutMs?: number}, current: AbortSignal, steps: number) => {
          await waitForRenewal();
          if (current.aborted) return; // executeWorkflow checks cancellation before running the node.
          aiTimeout = Math.min(node.timeoutMs ?? 98000,98000);
          if (!checkpoint.run(steps,usedMs+Math.floor(performance.now()-started),node.id,job).changes)
            throw Error('STOP');
        },
        delay: (ms: number, current: AbortSignal) => delay(ms,undefined,{signal:current}),
        event: () => {},
        halt: () => {},
      });
      if (result !== 'completed') throw Error('INSUFFICIENT');
      if (host.pendingDrafts()) throw Error('WORKFLOW_REVIEW_REQUIRED');
    } catch (error) {
      // A settled AI wait has no in-flight browser operation. Let the
      // adapter release its stream and guard before closing Chrome.
      if (error instanceof Error && !('code' in error && error.code==='AI_WAIT_TIMEOUT')) abort(error);
      throw error;
    } finally {
      await adapter.close();
    }
  } else if (task) {
    // Signed legacy programs start collection after identity and search preflight.
    // Keep their bytes intact. Once delivery begins, never resume or replay a send.
    const { verificationWait, observeLegacyRegions } = await import(runtime);
    if (platform === 'douyin' && task.mode !== 'live') legacyRegions = observeLegacyRegions(page,task.mode);
    let pause: {dispose(): void} | undefined;
    function finishCollection() {
      pause?.dispose();
      pause = undefined;
    }
    try {
      for (;;) {
        authorized();
        const target = round!.limit - saved;
        const current = Object.freeze({...host.task!,source:round!.term,target});
        let preflight: PlatformRiskGuard | undefined;
        try {
          // v5 has no explicit queue hook. Its delivery stage is followed
          // by check() before target lookup. reserve() enforces both limits
          // independently even if a different program omits the stage.
          let beforeSend = '';
          await execute!(Object.freeze({
            ...host,
            task:current,
            observer() {
              return preflight = host.observer();
            },
            startGuard() {
              if (!verified) throw Error('INVALID_JOB');
              pause = verificationWait(verificationHost,verified.identity.web_id,300000);
            },
            report(stage: string, count?: number) {
              if (stage === '正在回复评论' || stage === '正在发送私信') {
                finishCollection();
                beforeSend = stage;
              }
              if (preflight?.observationTimedOut && stage.startsWith('请在 Chrome 手动完成'))
                stage = '页面检查较慢，已暂停操作，请在 Chrome 查看是否需要验证';
              report(stage,count);
            },
            async check() {
              if (beforeSend) {
                const stage = beforeSend;
                beforeSend = '';
                await waitForDelivery(signal);
                report(stage);
              }
              await check();
            },
            reserve(...args: Parameters<typeof reserve>) {
              finishCollection();
              return reserve(...args);
            },
          }));
          if (saved !== round!.limit) throw Error('INSUFFICIENT');
        } catch (error) {
          if (error instanceof Error && error.message === 'RECHECK_TIMEOUT' && preflight?.observationTimedOut)
            throw Error('PLATFORM_RISK_OBSERVATION_TIMEOUT');
          if (error instanceof ReplyBlocked && saved === task.target) {
            replyBlocked = true;
            break;
          }
          if (!pause || task.ai.send || !drainedSource(error) || round!.index + 1 === round!.count) throw error;
        }
        if (saved >= task.target) break;
        await check();
        await recheck();
        finishCollection();
        await guard?.dispose();
        guard = undefined;
        if (!nextTerm(saved)) throw Error('INSUFFICIENT');
      }
    } finally {
      finishCollection();
      legacyRegions?.dispose();
    }
  } else {
    await execute!(host);
    if (frame.browse) {
      browsing = true;
      const identity = verified as { initial: string; identity: Identity } | undefined;
      if (!identity || (await session()) !== identity.initial) throw Error('CHANGED');
      const selecting = frame.browse.mode !== 'profile';
      const { verificationWait } = await import(runtime);
      guard = new PlatformRiskGuard(page.context(), async reason => abort(reason), { onEvidence, loginPlatform: platform });
      const pause = selecting ? verificationWait({
        ...verificationHost,
        startVerificationGuard: () => guard!,
        report(stage: string) {
          picker.offer('', -1);
          report(stage.startsWith('页面检查较慢') ? stage : stage.startsWith('请在 Chrome')
            ? '请在 Chrome 完成本人验证，再点击「重新开始任务」继续查找'
            : '已完成验证，正在继续查找');
        },
      }, identity.identity.web_id, 300000) : undefined;
      try {
        await browse(page, frame.browse, signal, async () => {
          await check();
          await recheck(true);
        }, report, picker, () => pause?.verificationRevision() ?? 0);
      } finally {
        pause?.dispose();
      }
    }
  }
  // A verified receipt is already durable. Leave the final result visible
  // briefly while continuing to honor cancellation, verification and expiry.
  if (lastReceipt && performance.now() - lastReceipt < 5000) {
    report('平台已确认，正在收尾');
    while (performance.now() - lastReceipt < 5000) {
      await check();
      await delay(Math.max(1, Math.min(500, lastReceipt + 5000 - performance.now())), undefined, {signal});
    }
  }
  await waitForRenewal();
  if (!verified || (task && saved !== task.target)) throw Error('INSUFFICIENT');
}
const errors: Record<string, string> = {
  ...aiErrors,
  BROWSE_CHANGED: '页面已切换，请重新选择来源',
  BROWSE_ACK_TIMEOUT: '未收到雷达回填确认，请检查来源链接',
  BROWSE_UNAVAILABLE: '主页暂时无法打开',
  TARGET_PAGE_TIMEOUT: '页面响应超时，请重新查找',
  TARGET_SEARCH_CATEGORY_TIMEOUT: '未找到对应的抖音搜索分类，请重新查找',
  NETWORK_ERROR: '未能加载平台页面，请检查网络后重新查找',
  MULTI_SEND_UNSUPPORTED: '当前脚本不支持多词统一发送，请改用草稿或单个搜索词',
  PLATFORM_COLLECTION_COMMENTS_UNCONFIRMED:'多个作品评论读取失败，请检查评论区或平台脚本',
  PLATFORM_COLLECTION_LIST_UNCONFIRMED:'无法确认更多搜索结果，已保留有效线索',
  PLATFORM_COLLECTION_BUDGET_EXHAUSTED:'采集时间不足，已保留有效线索',
  PLATFORM_ITEM_OPEN_TIMEOUT:'打开作品超时，无法确认搜索列表状态',
  PLATFORM_ITEM_RESTORE_TIMEOUT:'未能返回原搜索列表，已停止采集',
  PLATFORM_SOURCE_MISMATCH:'AI 处理期间作品发生变化，已停止采集',
  PLATFORM_SEARCH_CONTEXT_MISMATCH:'搜索页面或关键词发生变化，已停止采集',
  REPLY_BLOCKED: '回复内容未通过检查，已保留线索',
  ACCOUNT_PAUSED: '该账号已被管理员停用',
  ACCOUNT_POLICY_MISSING: '未同步到该账号的发送策略，剩余草稿未发送',
  DELIVERY_ACCOUNT_LIMIT: '该账号今日已达该动作的发送上限，剩余草稿未发送',
  DELIVERY_DAILY_LIMIT: '本机今日触达已达 50 条，剩余草稿未发送',
  DELIVERY_INTERVAL: '未满足发送间隔，剩余草稿未发送',
  DELIVERY_DUPLICATE: '该客户已有发送记录或结果未确认，未重复发送',
  PLATFORM_SEND_RESULT_UNKNOWN: '发送结果未确认，请核实平台记录，勿重复发送',
  CHROME: '无法打开 Chrome，请检查是否已安装或该平台窗口仍被占用',
  CLOSED: 'Chrome 窗口已关闭或连接已断开，已保留进度',
  STORAGE: '本机任务记录无法写入，已停止操作',
  LOGIN_TIMEOUT: '登录超时，请重新授权',
  ACCOUNT_EXISTS: '这个平台账号已添加，请使用原账号。',
  CHANGED: '登录账号或会话发生变化，请重新授权',
  PLATFORM_LOGIN_REQUIRED: '登录已失效，请重新授权',
  LIVE_OWNER: '未能核验快手直播账号归属',
  PLATFORM_VERIFICATION_REQUIRED:
    platform === 'douyin' && task?.mode === 'keyword'
      ? '平台要求验证，任务已中断。请在下次手动搜索时完成验证'
      : '平台要求验证，任务已中断',
  PLATFORM_RISK_OBSERVATION_TIMEOUT: '未能及时确认页面验证状态，已停止任务，请检查 Chrome 后重试',
  RISK_UNCONFIRMED: '页面验证状态未能确认，任务已安全中断',
  RECHECK_TIMEOUT: '搜索结果预检超时，请核对页面状态',
  RECHECK_INPUT_UNAVAILABLE: '搜索预检超时：搜索框不可用或不唯一',
  RECHECK_QUERY_CHANGED: '搜索预检超时：搜索框内容与任务搜索词不一致',
  RECHECK_RESULTS_MISSING: '搜索预检超时：页面未生成搜索结果区域',
  RECHECK_RESULTS_AMBIGUOUS: '搜索预检超时：出现多个搜索结果区域',
  RECHECK_RESULTS_HIDDEN: '搜索预检超时：搜索结果区域不可见',
  RECHECK_RESULTS_UNSTABLE: '搜索预检超时：结果区域未连续稳定 2 秒',
  RECHECK_VERIFICATION_PENDING: '平台要求验证，等待人工验证超时，已保留本地结果',
  RECHECK_PAGE_CHANGED: '搜索预检超时：页面已离开抖音官方站点',
  TIMEOUT: '任务剩余时间不足，已保留进度',
  INSUFFICIENT: '可用线索不足',
  WORKFLOW_REVIEW_REQUIRED: '部分已保存线索的草稿尚待处理。',
  LIMIT_REACHED: '脚本达到执行上限，已保留当前进度',
  NODE_TIMEOUT: '脚本节点执行超时，已保留当前进度',
  WORKFLOW_OPERATION_FAILED: '脚本节点执行异常，已保留当前进度',
  STOP: '已停止',
  SCRIPT_INVALID: '服务端脚本无效，任务已停止',
  LEASE_LOST: '任务续期未获确认，已停止',
  SCRIPT_EXPIRED: '任务授权已到期或剩余时间不足，已保留进度',
};
let state = 'done',
  message = task ? '已完成' : '授权成功';
try {
  await run();
  signal.throwIfAborted();
  if (replyBlocked) message = task?.ai.send ? '采集已完成，部分回复被拦截，剩余草稿未发送' : '已完成，部分回复被拦截';
  if (outboundIndexFailed) message += '，部分主动私信索引未保存';
  if (browsing) message = lastStage.startsWith('链接已回填') ? '链接已回填' : '浏览已结束';
} catch (err) {
  const reason = signal.reason ?? err;
  // The signed v5 pacing helper uses SEND_EXPIRED for reads too.
  const timeLimit = reason instanceof Error && reason.message === 'SEND_EXPIRED'
    ? (deadline - Date.now() <= Math.min(leaseWall - Date.now(), leaseMono - performance.now()) ? 'TIMEOUT' : 'SCRIPT_EXPIRED')
    : undefined;
  const category = trace.failure(timeLimit ? Error(timeLimit) : reason);
  if (search && category!=='STOP' && category!=='INSUFFICIENT')
    search.failure(category || 'UNEXPECTED','已暂停，请核对任务详情');
  const code = timeLimit ?? (reason instanceof Error ? ('code' in reason && typeof reason.code === 'string' ? reason.code : reason.message) : '');
  const network = code.match(/net::(ERR_[A-Z_]+)/)?.[1];
  const detail = network
    ? '访问官方页面失败 · ' + network
    : /Target page, context or browser has been closed|Target closed/.test(code)
      ? errors.CLOSED
      : code.includes('strict mode violation')
        ? '页面元素不唯一，请更新平台脚本'
        : code.includes('Execution context was destroyed')
          ? '页面已跳转，请重新核验'
          : code.includes('SQLITE')
            ? '无法保存本机任务数据'
            : lastStage + '时发生异常，请重试';
  state = code === 'STOP' || code === 'LEASE_LOST' || code === 'SCRIPT_EXPIRED' ? 'stopped' : 'failed';
  message =
    (code==='INSUFFICIENT' && search?.state.ended ? search.state.ended+'，未达目标' : errors[code]) ??
    (/^PLATFORM_[A-Z_]+$/.test(code)
      ? '采集中断 · ' + code
      : reason?.name === 'TimeoutError'
        ? '页面响应超时，请重试'
        : detail);
} finally {
  finishing = true;
  preview?.('preview-off');
  try {
    if (encounteredVerification && !recordedVerification) markVerification();
    // Persist the actual interruption even if browser cleanup fails afterwards.
    if ((task || browsing) && state !== 'done') {
      // The filter can finish a page before the next progress callback.
      const [progress,cache] = search?.snapshot() ?? [legacySearch?.snapshot() ?? null,null];
      db.prepare(`UPDATE jobs SET diagnostic=?,reads=max(reads,?),search_progress=coalesce(?,search_progress),
        search_cache=coalesce(?,search_cache) WHERE id=? AND state IN ('running','stopping')`)
        .run(trace.encode(), readCount(), progress, cache, job);
    } else if (search || legacySearch) {
      db.prepare("UPDATE jobs SET search_progress=? WHERE id=? AND state IN ('running','stopping')")
        .run(search?.snapshot()[0] ?? legacySearch!.snapshot(),job);
    }
  } finally {
    try {
      await guard?.dispose();
    } finally {
      await closeBrowser();
    }
  }
  db.exec('BEGIN IMMEDIATE');
  try {
    const stored = db.prepare("UPDATE jobs SET state=?, stage=? WHERE id=? AND state='running'").run(state, message, job);
    if (stored.changes && state === 'done' && task) {
      db.prepare('DELETE FROM workflow_ai WHERE job=?').run(job);
      db.prepare('UPDATE jobs SET workflow_steps=0,workflow_ms=0,workflow_node=NULL,search_cache=NULL WHERE id=?').run(job);
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  } finally {
    db.close();
  }
  clearTimeout(lease);
  messages.close();
  process.stdin.destroy();
}
}
