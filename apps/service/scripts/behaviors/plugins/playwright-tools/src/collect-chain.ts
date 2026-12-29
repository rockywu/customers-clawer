import { setTimeout as delay } from 'node:timers/promises';
import type { Locator, Request, Response, WebSocket } from 'playwright';
import { permittedPlatformUrl } from './platform-url.js';
import { collectedSourceUrl, liveEntryUrl } from './source.js';
import { pauseCollectionInteraction, pauseInteraction } from './interaction.js';
import type { CollectionWaitPhase } from './collection-countdown.js';
import { boundedOperation } from './bounded-operation.js';
import {
  platformExecutionDiagnostic,
  recordCollectionOperationStage,
  type CollectionOperationStage,
} from './platform-execution-diagnostic.js';
import { readRecoveryBody } from './recovery-body.js';
import { CommentPagination } from './comment-pagination.js';
import { HostedCommentPages } from './hosted-comment-pages.js';
import {
  contentFreshnessPolicy,
  recentPublication,
  requireContentTimePolicy,
} from './content-freshness.js';
import type { VideoCommenting } from './types.js';
import {
  object,
  string,
  identifier,
  type Candidate,
  type ChainDefinition,
  type ChainRuntime,
  type SearchEditor,
  type SourcePath,
} from './types.js';

export type CollectionReason =
  | 'AI_OUTREACH_PENDING'
  | 'OUTREACH_QUOTA_REACHED'
  | 'SOURCE_STALLED'
  | 'TARGET_REACHED'
  | 'SOURCE_EXHAUSTED'
  | 'BUDGET_EXHAUSTED'
  | 'LIST_UNCONFIRMED'
  | 'COMMENTS_UNCONFIRMED'
  | 'SCAN_LIMIT'
  | 'ACTION_LIMIT';
export interface CollectionSummary {
  reason: CollectionReason;
  processed_items: number;
  acknowledged_comments: number;
  read_count: number;
  matched_count: number;
  stage: string;
  progress_updated_at: string;
  elapsed_ms: number;
  remaining_ms: number | null;
  stage_ms: { search: number; list: number; comments: number; submit: number };
}
export interface CollectionProgress {
  items: string[];
  processedItems?: number;
  readCount?: number;
  matchedCount?: number;
  stage?: string;
  progressUpdatedAt?: string;
  scanned: number;
  confirmed: number;
  events: string[];
  canContinue?: boolean;
  summary?: CollectionSummary;
  acknowledged?: string[];
}

const collectionPacing = {
  beforeSearch: [3000, 4000],
  beforeFill: [1500, 2000],
  beforeSubmit: [1500, 2500],
  listReady: [3500, 4500],
  beforeWork: [1500, 2500],
  workOpened: [3500, 4500],
  commentsOpened: [5000, 6000],
  listRestored: [2500, 3500],
} as const;

const countdownPhases: Partial<Record<keyof typeof collectionPacing, CollectionWaitPhase>> = {
  beforeSearch: '准备搜索',
  listReady: '读取作品列表前',
  workOpened: '作品已打开',
  commentsOpened: '读取评论前',
  listRestored: '已返回列表',
};

// Optional for JSON keyword tasks. The host owns the job-wide checkpoint.
export interface SearchTurn {
  start():void;
  yieldTurn():boolean;
  rotate(reason:string):void;
  action(label:string):void;
  verified(step:'list'|'opened'|'observed'|'return'|'postOpenSkip',id?:string):void;
  emptyList():void;
  skip(id:string):boolean;
  begin(id:string):void;
  observe(candidate:Candidate):boolean;
  eligible(candidate:Candidate):void;
  page(eligible:boolean):void;
  videoLimit():string;
  finish(id:string, reason:string):void;
  defer(id:string,code?:string):void;
}

async function collectChainAttempt(
  chain: ChainDefinition,
  runtime: ChainRuntime,
  entry: string,
  limits: {
    actions: number;
    scans: number;
    target: number;
    untilTarget?: boolean;
    turn?: SearchTurn;
    pendingDrafts?:()=>boolean;
    commentKeywords?: string[];
    selectBatch?: (rows: {candidate:Candidate;source:SourcePath}[])=>Promise<{candidate:Candidate;source:SourcePath}[]>;
    skippedWork?: (reason: string) => void;
    collectedVideo?: (id: string) => void;
    observedComments?: (item: string, candidates: readonly Candidate[]) => void;
    commentBatch?: {
      size: number;
      allow: (candidate: Candidate) => boolean;
      waiting: (count: number, size: number, reads: number) => void;
    };
    observeCandidate?: (key: string, matched: boolean) => boolean;
    videoCommenting?: VideoCommenting;
    contentTimePolicy?: unknown;
  },
  progress: CollectionProgress,
  submit: (candidate: Candidate, source: SourcePath) => Promise<{ event: string; added: boolean }>,
  checkpoint: (value: CollectionProgress) => Promise<void>,
  recovery: { actions: number; reads: Set<string> },
): Promise<CollectionProgress> {
  const { page } = runtime;
  requireContentTimePolicy(limits.contentTimePolicy ?? contentFreshnessPolicy);
  // Abort only this collection when a bounded item stage exceeds its limit.
  // AbortSignal.any inherits cancellation without a retained manual listener.
  const itemStageController = new AbortController();
  const signal = chain.itemStageBudgetMs
    ? AbortSignal.any([runtime.signal, itemStageController.signal])
    : runtime.signal;
  runtime = { ...runtime, signal };
  let xhsEditor: SearchEditor | undefined;
  let searchResults: ReturnType<NonNullable<ChainDefinition['observeSearchResults']>> | undefined;
  let searchResponse: Response | undefined;
  let peerWorks: ReturnType<NonNullable<ChainDefinition['observePeerWorks']>> | undefined;
  let retainedItem: Awaited<ReturnType<NonNullable<ChainDefinition['retainItem']>>> | undefined;
  let observedItem: ReturnType<NonNullable<ChainDefinition['observeItem']>> | undefined;
  let openedUnlinked:
    Awaited<ReturnType<NonNullable<ChainDefinition['openUnlinkedItem']>>> | undefined;
  const releaseItem = async () => {
    const observed = observedItem;
    observedItem = undefined;
    const retained = retainedItem;
    retainedItem = undefined;
    try {
      observed?.dispose();
    } finally {
      await retained?.dispose();
    }
  };
  let actions = recovery.actions;
  const continuous = limits.untilTarget === true;
  const turn = limits.turn;
  if (turn && (!continuous || chain.mode !== 'keyword' || !limits.selectBatch || limits.videoCommenting))
    throw Error('SCRIPT_INVALID');
  const itemStageBudget = () =>
    chain.itemStageBudgetMs
      ? Math.max(1, Math.min(chain.itemStageBudgetMs, runtime.remaining()))
      : 10000;
  const operation = async <T>(
    value: Promise<T>,
    timeout = 10000,
    stage: CollectionOperationStage = 'browser',
  ): Promise<T> => {
    const started = performance.now();
    try {
      return await boundedOperation(value, timeout, 'PLATFORM_OPERATION_TIMEOUT', signal);
    } catch (error) {
      recordCollectionOperationStage(error, stage);
      const aborted = signal.aborted;
      if (
        !aborted &&
        chain.itemStageBudgetMs &&
        (stage === 'item-open' || stage === 'item-restore') &&
        error instanceof Error &&
        error.message === 'PLATFORM_OPERATION_TIMEOUT'
      )
        if (!runtime.verificationPending?.()) itemStageController.abort(error);
      console.warn(
        'PLATFORM_COLLECTION_OPERATION_DIAGNOSTIC',
        JSON.stringify({
          at: new Date().toISOString(),
          stage,
          code: aborted
            ? 'ABORTED'
            : error instanceof Error && error.message === 'PLATFORM_OPERATION_TIMEOUT'
              ? 'TIMEOUT'
              : 'FAILED',
          elapsed_ms: Math.round(performance.now() - started),
          error: platformExecutionDiagnostic(error),
        }),
      );
      throw error;
    }
  };
  const originalCheck = runtime.check;
  let lastProgress = 0;
  let lastReportedStage: CollectionProgress['stage'];
  let reporting: Promise<void> | null = null;
  const publish = async (force = false) => {
    if (reporting) {
      await reporting;
      if (!force && progress.stage === lastReportedStage) return;
    }
    if (!force && progress.stage === lastReportedStage && performance.now() - lastProgress < 5000)
      return;
    lastProgress = performance.now();
    lastReportedStage = progress.stage;
    progress.progressUpdatedAt = new Date().toISOString();
    reporting = checkpoint(progress).finally(() => {
      reporting = null;
    });
    await reporting;
  };
  const check = async () => {
    signal.throwIfAborted();
    // Ownership checks include human verification and must outlive short UI budgets.
    await originalCheck();
    signal.throwIfAborted();
    const retained = retainedItem;
    try {
      await retained?.check();
    } catch (error) {
      // A response check may finish after normal release at the list boundary.
      // Only the still-current guard can report a selected-work failure.
      if (retained === retainedItem) throw error;
    }
    signal.throwIfAborted();
    await publish();
    signal.throwIfAborted();
  };
  runtime = { ...runtime, check };
  const observeList = async (phase: 'initial' | 'first-card-timeout' | 'viewport-stalled') => {
    if (!chain.observeList || !runtime.observeList) return;
    const observation = await chain.observeList(page, signal, runtime.remaining());
    await check();
    signal.throwIfAborted();
    runtime.observeList({
      phase,
      remaining_ms: Math.max(0, Math.floor(runtime.remaining())),
      observation,
    });
  };
  const scriptLimit = (op: string, hardLimit: number) =>
    runtime.release ? Math.max(1, Math.min(hardLimit, runtime.release.timeout(op), runtime.remaining())) : hardLimit;
  async function waitForRule(name: string, locator: Locator) {
    const ms = runtime.release?.waits[name];
    if (!ms) return;
    await check();
    if (!permittedPlatformUrl(chain.platform, page.url())) throw new Error('PLATFORM_SOURCE_INVALID');
    await locator.first().waitFor({state: 'visible', timeout: Math.max(1, Math.min(ms, runtime.remaining()))});
    await check();
    if (!permittedPlatformUrl(chain.platform, page.url())) throw new Error('PLATFORM_SOURCE_INVALID');
  }
  const started = performance.now();
  const stageMs = { search: 0, list: 0, comments: 0, submit: 0 };
  let stage: keyof typeof stageMs = chain.mode === 'keyword' ? 'search' : 'list';
  let stageStarted = started;
  progress.stage = chain.mode === 'live' ? 'live' : stage;
  const enter = (next: keyof typeof stageMs) => {
    const now = performance.now();
    stageMs[stage] += now - stageStarted;
    stage = next;
    progress.stage = chain.mode === 'live' && next !== 'submit' ? 'live' : next;
    stageStarted = now;
  };
  const finish = (reason: CollectionReason, more = true) => {
    if (
      continuous &&
      !(
        limits.videoCommenting?.leadGoal &&
        ['SCAN_LIMIT', 'SOURCE_STALLED', 'OUTREACH_QUOTA_REACHED', 'BUDGET_EXHAUSTED'].includes(
          reason,
        )
      ) &&
      (progress.confirmed < limits.target ||
        (limits.videoCommenting && reason !== 'TARGET_REACHED')) &&
      reason !== 'AI_OUTREACH_PENDING'
    )
      throw new Error(`PLATFORM_COLLECTION_${reason}`);
    progress.summary = {
      reason:
        reason === 'AI_OUTREACH_PENDING'
          ? reason
          : !limits.videoCommenting && progress.confirmed >= limits.target
            ? 'TARGET_REACHED'
            : !continuous && (progress.scanned >= limits.scans || progress.events.length >= 100)
              ? 'SCAN_LIMIT'
              : reason,
      processed_items: progress.processedItems ?? 0,
      acknowledged_comments: progress.scanned,
      read_count: progress.readCount ?? 0,
      matched_count: progress.matchedCount ?? 0,
      stage: progress.stage ?? stage,
      progress_updated_at: new Date().toISOString(),
      elapsed_ms: 0,
      remaining_ms: 0,
      stage_ms: stageMs,
    };
    progress.canContinue = progress.summary.reason !== 'TARGET_REACHED' && more;
    return progress;
  };
  const queue: { candidate: Candidate; source: SourcePath }[] = [];
  const batch = limits.commentBatch;
  if (batch && (chain.mode === 'live' || !limits.selectBatch || !Number.isInteger(batch.size) ||
      batch.size < 1 || batch.size > 20)) throw Error('SCRIPT_INVALID');
  const read = recovery.reads;
  const keywords = (limits.videoCommenting?.leadGoal ? [] : (limits.commentKeywords ?? []))
    .map((word) => word.trim().toLowerCase())
    .filter(Boolean);
  const seen = new Set<string>(),
    overflowedItems = new Set<string>(),
    work = new Set<Promise<void>>();
  const commentCounts = () => ({
    requests: 0,
    responses: 0,
    matching_item_responses: 0,
    empty_compatible_responses: 0,
    json_bodies: 0,
    valid_lists: 0,
  });
  type Selection = {
    item: string;
    source: string;
    title: string;
    counts: ReturnType<typeof commentCounts>;
    pagination?: CommentPagination<boolean>;
    hostedGeneration?: object;
  };
  const requests = new WeakMap<Request, Selection>();
  for (const key of progress.acknowledged ?? []) seen.add(key);
  const observedCommentItems = new Set<string>();
  const sockets = new Map<WebSocket, (event: { payload: string | Buffer }) => void>();
  let selected: Selection | null = null;
  let hosted: {
    item: string;
    pages: HostedCommentPages<Candidate[]>;
    comments: Map<string, { subject: string; text: string; publishedAt: string | null }>;
    timeFiltered: number;
  } | null = null;
  if (limits.videoCommenting && (!chain.hostedComments || chain.mode === 'live'))
    throw new Error('AI_COMMENT_MODE_UNSUPPORTED');
  const liveCounts = {
    sockets: 0,
    frames: 0,
    binary_frames: 0,
    json_frames: 0,
    live_responses: 0,
    json_responses: 0,
    rows: 0,
    missing_profiles: 0,
    missing_ids: 0,
    candidates: 0,
  };
  let liveStage = 'initial';
  const observeLive = () =>
    runtime.observeLive?.({
      stage: liveStage,
      remaining_ms: Math.max(0, Math.floor(runtime.remaining())),
      ...liveCounts,
    });
  const canSkip = continuous && chain.id === 'douyin.keyword' && !!limits.skippedWork &&
    !!limits.selectBatch && !limits.videoCommenting;
  let readIssue = '';
  let accepting = true,
    failure: unknown = null,
    recognizedLive = false;
  const enqueue = (
    candidate: Candidate,
    content: { item: string; source: string; title: string },
  ) => {
    const key = `${content.item}:${candidate.id}`;
    if (!candidate.id || !candidate.subject || candidate.item !== content.item)
      return;
    if (!permittedPlatformUrl(chain.platform, candidate.profile)) return;
    if (turn && !turn.observe(candidate)) return;
    // Resolve timestamps before deduplication. A later response may supply
    // the original time for an initially undated comment.
    const allowed = !batch || (!!candidate.text.trim() && batch.allow(candidate));
    if (seen.has(key) || (chain.mode !== 'live' && !recentPublication(candidate.published))) return;
    if (!read.has(key)) {
      read.add(key);
      if (limits.observeCandidate && read.size > 2048) read.delete(read.values().next().value!);
      const matches =
        !limits.videoCommenting?.leadGoal &&
        (!keywords.length || keywords.some((word) => candidate.text.toLowerCase().includes(word)));
      if (!limits.observeCandidate || limits.observeCandidate(key, matches)) {
        progress.readCount = (progress.readCount ?? 0) + 1;
        if (matches) progress.matchedCount = (progress.matchedCount ?? 0) + 1;
      }
    }
    if (!allowed) return;
    if (keywords.length && !keywords.some((word) => candidate.text.toLowerCase().includes(word)))
      return;
    if (progress.confirmed >= limits.target) return;
    if (queue.length >= (continuous ? 1024 : limits.scans)) {
      if (continuous) {
        failure = new Error('PLATFORM_COLLECTION_QUEUE_CAPACITY');
        return;
      }
      overflowedItems.add(content.item);
      return;
    }
    turn?.eligible(candidate);
    seen.add(key);
    if (continuous && seen.size > 2048) seen.delete(seen.values().next().value!);
    const source: SourcePath = {
      version: 1,
      chain: chain.id,
      mode: chain.mode,
      entry,
      subject: {
        id: candidate.subject,
        id_kind: candidate.subjectKind,
        profile_url: collectedSourceUrl(chain, candidate.profile).href,
        display_name: candidate.name,
        ...(candidate.uid ? { uid: candidate.uid } : {}),
        ...(candidate.avatar && permittedPlatformUrl(chain.platform, candidate.avatar)
          ? { avatar_url: candidate.avatar }
          : {}),
        ...(candidate.bio ? { bio: candidate.bio } : {}),
      },
      content: { id: content.item, url: content.source, title: content.title.slice(0, 2000) },
      root_comment_id: candidate.root,
      published_at: candidate.published,
    };
    queue.push({ candidate, source });
  };
  const track = (promise: Promise<void>) => {
    const pending = promise
      .catch((error) => {
        failure = error;
      })
      .finally(() => work.delete(pending));
    work.add(pending);
  };
  const request = (req: Request) => {
    if (!selected || !accepting) return;
    const url = new URL(req.url());
    if (
      permittedPlatformUrl(chain.platform, url.href) &&
      (limits.videoCommenting && chain.hostedComments
        ? url.pathname === chain.hostedComments.endpoint
        : chain.commentPagination
          ? url.pathname === chain.commentPagination.endpoint
          : chain.comments.includes(url.pathname))
    ) {
      if (
        chain.requestHosts &&
        (req.serviceWorker() ||
          req.redirectedFrom() ||
          !['fetch', 'xhr'].includes(req.resourceType()) ||
          req.frame() !== page.mainFrame() ||
          !chain.requestHosts.includes(url.hostname))
      )
        return;
      selected.counts.requests++;
      requests.set(req, { ...selected, ...(hosted ? { hostedGeneration: hosted } : {}) });
    }
  };
  const response = (res: Response) =>
    track(
      (async () => {
        if (!accepting || !permittedPlatformUrl(chain.platform, res.url())) return;
        const url = new URL(res.url()),
          provenance = requests.get(res.request());
        if (provenance?.pagination && provenance.pagination !== selected?.pagination) return;
        if (provenance?.hostedGeneration && provenance.hostedGeneration !== hosted) return;
        if (openedUnlinked && res.fromServiceWorker()) return;
        if (provenance) provenance.counts.responses++;
        if (res.status() !== 200) return;
        if (
          !provenance &&
          !(
            chain.mode === 'live' &&
            chain.liveEndpoints.some((path) => url.pathname.startsWith(path))
          )
        )
          return;
        if (!provenance) liveCounts.live_responses++;
        if (Number(res.headers()['content-length'] ?? 0) > 2_000_000)
          throw new Error('PLATFORM_RESPONSE_TOO_LARGE');
        const decoded = await readRecoveryBody(res, 2_000_000, 5000);
        if (!accepting) return;
        if (provenance?.pagination && provenance.pagination !== selected?.pagination) return;
        if (provenance?.hostedGeneration && provenance.hostedGeneration !== hosted) return;
        if (decoded.result === 'too-large') throw new Error('PLATFORM_RESPONSE_TOO_LARGE');
        if (canSkip && provenance?.pagination && (decoded.result === 'timeout' || decoded.result === 'read-failed')) {
          // Keep collecting matching responses. A missing page still needs
          // contiguous pagination or an explicitly recorded partial visit.
          readIssue = decoded.result === 'timeout' ? 'PLATFORM_RESPONSE_TIMEOUT' : 'PLATFORM_RESPONSE_READ_FAILED';
          return;
        }
        if (decoded.result === 'timeout') throw new Error('PLATFORM_RESPONSE_TIMEOUT');
        if (decoded.result === 'read-failed') throw new Error('PLATFORM_RESPONSE_READ_FAILED');
        if (decoded.result !== 'json') return;
        const body = decoded.value;
        if (provenance) provenance.counts.json_bodies++;
        else liveCounts.json_responses++;
        await check();
        if (provenance) {
          if (provenance.counts !== selected?.counts) return;
          if (provenance.pagination && provenance.pagination !== selected?.pagination) return;
          if (provenance.hostedGeneration && provenance.hostedGeneration !== hosted) return;
          let post: Record<string, unknown>;
          try {
            post = object(res.request().postDataJSON());
          } catch {
            post = Object.fromEntries(new URLSearchParams(res.request().postData() ?? ''));
          }
          const item = chain.commentRequestItem
            ? chain.commentRequestItem(url, post)
            : identifier(
                url.searchParams.get('aweme_id'),
                url.searchParams.get('note_id'),
                url.searchParams.get('photoId'),
                post.aweme_id,
                post.note_id,
                post.photoId,
                post.photo_id,
              );
          if (item !== provenance.item) return;
          if (openedUnlinked) {
            await openedUnlinked.check();
            if (!accepting || provenance.counts !== selected?.counts) return;
          }
          provenance.counts.matching_item_responses++;
          // A matching URL and JSON alone do not confirm a comment list. Unknown
          // envelopes must remain retryable, including successful HTML/JSON shells.
          const envelope = object(body),
            data = object(envelope.data);
          if (chain.emptyCommentPanel?.compatibleResponse(url, envelope, data))
            provenance.counts.empty_compatible_responses++;
          const rows = chain.commentList(envelope, data);
          if (
            !Array.isArray(rows) ||
            (envelope.status_code !== undefined && envelope.status_code !== 0) ||
            envelope.success === false ||
            (typeof envelope.code === 'number' && envelope.code !== 0) ||
            chain.acceptCommentEnvelope?.(envelope) === false
          )
            return;
          provenance.counts.valid_lists++;
          let candidates = chain.parse(body, item);
          // Include even filtered rows so identical text by one author cannot
          // appear unique simply because a different comment was filtered out.
          limits.observedComments?.(item, candidates);
          if (limits.videoCommenting && chain.hostedComments) {
            const snapshot = hosted;
            if (!snapshot || snapshot.item !== item) return;
            const hostedSpec = openedUnlinked?.hostedComments ?? chain.hostedComments;
            const next = hostedSpec.next(envelope, data);
            if (!next) return;
            candidates = snapshot.pages
              .observe(
                res === openedUnlinked?.initialComments
                  ? hostedSpec.first
                  : hostedSpec.cursor(url, post),
                next.cursor,
                next.more,
                candidates.filter((c) => !c.parent && !c.root),
              )
              .flat();
            for (const c of candidates) {
              if (!recentPublication(c.published)) {
                snapshot.timeFiltered++;
                continue;
              }
              if (snapshot.comments.size >= 1000 && !snapshot.comments.has(c.id))
                throw new Error('AI_COMMENT_CONTEXT_CAPACITY_EXCEEDED');
              // Match the same keyword/identity rules used to save real occurrences.
              if (
                c.id &&
                c.subject &&
                permittedPlatformUrl(chain.platform, c.profile) &&
                (!keywords.length || keywords.some((k) => c.text.toLowerCase().includes(k)))
              )
                snapshot.comments.set(c.id, {
                  subject: c.subject,
                  text: c.text,
                  publishedAt: c.published,
                });
            }
          }
          const queuedBefore = queue.length;
          for (const candidate of candidates) {
            if (provenance.pagination && (candidate.parent || candidate.root)) continue;
            enqueue(candidate, provenance);
          }
          const pages = provenance.pagination?.observe(
            url.searchParams.get('cursor'),
            envelope.cursor ?? data.cursor,
            envelope.has_more ?? data.has_more,
            queue.length > queuedBefore,
          );
          for (const usable of pages ?? []) turn?.page(usable);
          if (!observedCommentItems.has(item)) limits.collectedVideo?.(item);
          observedCommentItems.add(item);
        } else if (selected) {
          const candidates = chain.parseLive(body, selected.item);
          liveCounts.candidates += candidates.length;
          if (candidates.length) recognizedLive = true;
          for (const candidate of candidates) enqueue(candidate, selected);
        }
      })(),
    );
  const socket = (ws: WebSocket) => {
    if (chain.mode !== 'live' || !selected) return;
    const url = new URL(ws.url());
    url.protocol = url.protocol === 'wss:' ? 'https:' : url.protocol;
    if (!permittedPlatformUrl(chain.platform, url.href)) return;
    const provenance = { ...selected };
    liveCounts.sockets++;
    const receive = ({ payload }: { payload: string | Buffer }) => {
      if (!accepting || Buffer.byteLength(payload) > 2_000_000) return;
      liveCounts.frames++;
      if (typeof payload !== 'string') liveCounts.binary_frames++;
      // Binary codecs are not guessed. Only decoded platform messages with stable IDs qualify.
      let value: unknown;
      try {
        value = JSON.parse(typeof payload === 'string' ? payload : payload.toString('utf8'));
      } catch {
        return;
      }
      liveCounts.json_frames++;
      const candidates = chain.parseLive(value, provenance.item);
      liveCounts.candidates += candidates.length;
      if (candidates.length) recognizedLive = true;
      for (const candidate of candidates) enqueue(candidate, provenance);
    };
    sockets.set(ws, receive);
    ws.on('framereceived', receive);
    ws.once('close', () => {
      ws.off('framereceived', receive);
      sockets.delete(ws);
    });
  };
  const accepted:typeof queue=[];
  const drain = async (flush = true) => {
    while (
      (queue.length || accepted.length) &&
      (continuous || progress.scanned < limits.scans) &&
      progress.confirmed < limits.target &&
      (continuous || progress.events.length < 100) &&
      runtime.remaining() > 1000
    ) {
      await check();
      if (limits.selectBatch && !accepted.length) {
        // Keep each inference scoped to the exact same work/room.
        const first=queue[0].source.content.id;
        const limit = batch?.size ?? 20;
        let size=0;
        while (size<limit && size<queue.length && queue[size].source.content.id===first) {
          // Recheck after pagination and after saving earlier matches.
          if (batch && !batch.allow(queue[size].candidate)) queue.splice(size,1);
          else size++;
        }
        if (!size) continue;
        if (batch && !flush && size<limit && size===queue.length) {
          batch.waiting(size,limit,progress.readCount ?? 0);
          return;
        }
        accepted.push(...await limits.selectBatch(queue.splice(0,size)));
        await check();
        if(!accepted.length)continue;
      }
      const { candidate, source } = (limits.selectBatch?accepted:queue).shift()!;
      // Navigation may occur during row reads, pending responses or a prior submission.
      if (
        chain.mode === 'live' &&
        (!permittedPlatformUrl(chain.platform, page.url()) ||
          chain.room(page.url()) !== source.content.id)
      )
        throw new Error('PLATFORM_LIVE_ROOM_UNCONFIRMED');
      const previousStage = stage;
      enter('submit');
      await publish(true);
      await openedUnlinked?.check();
      const receipt = await submit(candidate, source);
      progress.acknowledged ??= [];
      progress.acknowledged.push(`${candidate.item}:${candidate.id}`);
      if (continuous && progress.acknowledged.length > 2048) progress.acknowledged.shift();
      enter(previousStage);
      progress.scanned++;
      if (receipt.added) progress.confirmed++;
      if (!continuous) progress.events.push(receipt.event);
      await publish(true);
    }
    // The remaining rows belong to the observed page context, not additional
    // acquired leads. Keep reading the frozen page budget without committing them.
    if (progress.confirmed >= limits.target) queue.length = 0;
  };
  page.on('request', request);
  page.on('response', response);
  page.on('websocket', socket);
  try {
    await check();
    const resumed = await limits.videoCommenting?.resume();
    let pendingVideo = resumed?.pendingVideo;
    if (resumed?.outreachPending) return finish('AI_OUTREACH_PENDING', false);
    const finishCollected = async () => {
      const planned = await limits.videoCommenting?.finishCollection();
      return finish(planned?.outreachPending ? 'AI_OUTREACH_PENDING' : 'TARGET_REACHED', false);
    };
    if (progress.confirmed >= limits.target && !pendingVideo) return await finishCollected();
    if (
      (!limits.videoCommenting && progress.confirmed >= limits.target) ||
      (!continuous && progress.scanned >= limits.scans) ||
      (!continuous && progress.events.length >= 100)
    )
      return finish('SCAN_LIMIT');
    if (chain.mode === 'live') {
      liveStage = 'entry-resolution';
      const navigation = chain.resolveEntry ? await chain.resolveEntry(entry, runtime) : entry;
      if (!permittedPlatformUrl(chain.platform, navigation))
        throw new Error('PLATFORM_SOURCE_INVALID');
      const room = chain.room(navigation);
      if (!room) throw new Error('PLATFORM_LIVE_ROOM_UNCONFIRMED');
      const canonical = liveEntryUrl(chain, navigation);
      selected = { item: room, source: canonical.href, title: '', counts: commentCounts() };
      liveStage = 'navigation';
      await page.goto(canonical.href, { waitUntil: 'domcontentloaded', timeout: scriptLimit('room.open', 10000) });
      await pauseInteraction(runtime, 1000, 2000);
      if (!permittedPlatformUrl(chain.platform, page.url()) || chain.room(page.url()) !== room)
        throw new Error('PLATFORM_LIVE_ROOM_UNCONFIRMED');
      liveStage = 'observation';
      observeLive();
      await waitForRule('liveRows', page.locator(chain.liveRows));
      while (
        runtime.remaining() > 1500 &&
        (continuous || progress.scanned < limits.scans) &&
        progress.confirmed < limits.target
      ) {
        await check();
        if (!permittedPlatformUrl(chain.platform, page.url()) || chain.room(page.url()) !== room)
          throw new Error('PLATFORM_LIVE_ROOM_UNCONFIRMED');
        const readMessages = chain.renderedLive;
        if (readMessages) {
          const rendered = await operation(readMessages(page, runtime.release ? chain.liveRows : undefined), scriptLimit('messages.read', 10000), 'live-messages');
          await check();
          if (!permittedPlatformUrl(chain.platform, page.url()) || chain.room(page.url()) !== room)
            throw new Error('PLATFORM_LIVE_ROOM_UNCONFIRMED');
          liveCounts.rows = Math.max(liveCounts.rows, rendered.rows);
          for (const message of rendered.messages) {
            const candidates = chain.parseLive(message, room);
            liveCounts.candidates += candidates.length;
            if (candidates.length) recognizedLive = true;
            for (const candidate of candidates) enqueue(candidate, selected);
          }
        }
        const rows = await operation(
          page.locator(chain.liveRows).evaluateAll(
            (elements, config) =>
              elements.slice(-200).map((element) => {
                const link = element.querySelector(config.user) as HTMLAnchorElement | null;
                return {
                  id: config.attrs.map((attr) => element.getAttribute(attr)).find(Boolean) ?? '',
                  profile: link?.href ?? '',
                  name: link?.textContent?.trim() ?? '',
                  text: element.querySelector(config.text)?.textContent?.trim() ?? '',
                };
              }),
            { user: chain.liveUser, text: chain.liveText, attrs: chain.liveIdAttributes },
          ),
          10000,
          'live-dom',
        );
        liveCounts.rows = Math.max(liveCounts.rows, rows.length);
        for (const row of rows) {
          // System notices and pending rows can share the message selector but
          // have no user link. URL parsing must never turn these into a failed task.
          if (!permittedPlatformUrl(chain.platform, row.profile)) {
            liveCounts.missing_profiles++;
            continue;
          }
          const subject = chain.profileId(row.profile),
            message = identifier(row.id);
          if (!message) liveCounts.missing_ids++;
          if (
            !subject ||
            !message ||
            !row.name ||
            !row.text ||
            row.text.length > 2000 ||
            (chain.liveProfileOrigin && new URL(row.profile).origin !== chain.liveProfileOrigin)
          )
            continue;
          recognizedLive = true;
          liveCounts.candidates++;
          enqueue(
            {
              id: message,
              subject,
              name: row.name,
              text: row.text,
              item: room,
              parent: null,
              root: null,
              profile: row.profile,
              subjectKind: chain.subjectKind,
              published: null,
            },
            selected,
          );
        }
        await Promise.all(work);
        if (failure) throw failure;
        await drain();
        await delay(200, undefined, { signal });
      }
      if (!recognizedLive) throw new Error('PLATFORM_LIVE_SOURCE_UNCONFIRMED');
      return finish('BUDGET_EXHAUSTED');
    }
    // Older assignments can have a 15s slice. Keep their original waits so
    // the extra dwell does not consume most of the time available for collection.
    const extendedPacing = continuous || runtime.remaining() >= 20_000;
    const pauseCollection = (
      phase: keyof typeof collectionPacing,
      legacy: readonly [number, number] = [1000, 2000],
    ) => {
      const [minimum, maximum] = extendedPacing ? collectionPacing[phase] : legacy;
      const title = countdownPhases[phase];
      return title
        ? pauseCollectionInteraction(runtime, minimum, maximum, title)
        : pauseInteraction(runtime, minimum, maximum);
    };
    if (chain.mode === 'peer') {
      const navigation = chain.resolveEntry ? await chain.resolveEntry(entry, runtime) : entry;
      if (!permittedPlatformUrl(chain.platform, navigation) || !chain.profileId(navigation))
        throw new Error('PLATFORM_SOURCE_INVALID');
      peerWorks = chain.observePeerWorks?.(runtime, navigation);
      await page.goto(navigation, { waitUntil: 'domcontentloaded', timeout: scriptLimit('profile.open', 10000) });
      await pauseCollection('listReady');
      if (
        !permittedPlatformUrl(chain.platform, page.url()) ||
        chain.profileId(page.url()) !== chain.profileId(navigation)
      )
        throw new Error('PLATFORM_SOURCE_INVALID');
    } else {
      turn?.action('核验搜索结果');
      searchResults = chain.observeSearchResults?.(runtime, entry);
      let input = page.locator(chain.search);
      const pacing = chain.id === 'douyin.keyword' ? runtime.keywordSearch : undefined;
      let inputStage = 'activation';
      try {
        if (!pacing && extendedPacing) await pauseCollection('beforeSearch');
        if (chain.prepareSearch) input = await operation(chain.prepareSearch(runtime), 15000);
        inputStage = 'visible-editable-input';
        await waitForRule('search', input);
        if (pacing) {
          await input.first().waitFor({state: 'visible', timeout: scriptLimit('search.submit', 6000)});
          pacing.report('正在核验抖音搜索页');
          await pauseCollectionInteraction(runtime, pacing.beforeInputMs, pacing.beforeInputMs, '准备搜索');
          await pacing.recheckOwner();
        }
        if (runtime.release || pacing) {
          if (!permittedPlatformUrl(chain.platform, page.url()) ||
              (await input.count()) !== 1 || !(await input.isEditable()) ||
              !(await input.evaluate((element) =>
                element instanceof HTMLInputElement && ['text', 'search'].includes(element.type) &&
                element.autocomplete !== 'one-time-code' && !element.form?.querySelector('input[type=password]'))))
            throw new Error('PLATFORM_SELECTOR_AMBIGUOUS');
        }
        if (!chain.submitSearch)
          await input.first().waitFor({
            state: 'visible',
            timeout: Math.min(6000, Math.max(1, runtime.remaining())),
          });
        if ((await operation(input.count())) !== 1) throw new Error('PLATFORM_SELECTOR_AMBIGUOUS');
        if (pacing) pacing.report('正在搜索');
        else await pauseCollection('beforeFill', [500, 1500]);
        inputStage = 'fill';
        if (chain.retainSearchEditor) {
          xhsEditor = await operation(chain.retainSearchEditor(runtime, input));
          inputStage = 'focus';
          await operation(xhsEditor.focus());
          inputStage = 'fill';
          await operation(xhsEditor.fill(entry));
          inputStage = 'readback';
          await operation(xhsEditor.readback(entry));
        } else await input.fill(entry, { timeout: scriptLimit('search.submit', 3000) });
      } catch (error) {
        if (!chain.submitSearch)
          console.warn(
            'PLATFORM_COLLECTION_SEARCH_INPUT_DIAGNOSTIC',
            JSON.stringify({ at: new Date().toISOString(), chain: chain.id, stage: inputStage }),
          );
        throw error;
      }
      await pauseCollection('beforeSubmit', [500, 1500]);
      await check();
      // Only a request started for this submission may authorize its cards.
      const currentSearch = new WeakSet<Request>();
      const observeSearch = (request: Request) => {
        currentSearch.add(request);
      };
      if (!chain.submitSearch) page.on('request', observeSearch);
      const searched = chain.submitSearch
        ? null
        : page.waitForResponse(
            async (response) => {
              const url = new URL(response.url());
              if (
                !permittedPlatformUrl(chain.platform, url.href) ||
                !(chain.searchPaths ?? [chain.searchEndpoint]).includes(url.pathname) ||
                response.status() !== 200
              )
                return false;
              const req = response.request();
              if (
                !currentSearch.has(req) ||
                req.redirectedFrom() ||
                response.fromServiceWorker() ||
                !['fetch', 'xhr'].includes(req.resourceType()) ||
                req.frame() !== page.mainFrame() ||
                !chain.requestHosts?.includes(url.hostname)
              )
                return false;
              let post: Record<string, unknown>;
              try {
                post = object(response.request().postDataJSON());
              } catch {
                post = Object.fromEntries(new URLSearchParams(req.postData() ?? ''));
              }
              return (
                string(
                  url.searchParams.get('keyword'),
                  url.searchParams.get('query'),
                  post.keyword,
                  post.query,
                ) === entry
              );
            },
            { timeout: Math.max(1, Math.min(5000, runtime.remaining())) },
          );
      void searched?.catch(() => {});
      try {
        runtime.searchContext?.(entry);
        inputStage = 'submit';
        if (chain.submitSearch)
          await chain.submitSearch(runtime, input, entry, () => searchResults?.activate());
        else if (xhsEditor) await operation(xhsEditor.submit(entry));
        else await operation(input.press('Enter'));
        inputStage = 'response';
        searchResponse = (await searched) ?? undefined;
      } catch (error) {
        if (chain.retainSearchEditor)
          console.warn(
            'PLATFORM_COLLECTION_SEARCH_INPUT_DIAGNOSTIC',
            JSON.stringify({
              at: new Date().toISOString(),
              chain: chain.id,
              stage: inputStage,
            }),
          );
        await check();
        signal.throwIfAborted();
        if (error instanceof Error && error.name === 'TimeoutError')
          throw new Error('PLATFORM_SEARCH_RESPONSE_UNCONFIRMED', { cause: error });
        throw error;
      } finally {
        page.off('request', observeSearch);
        if (xhsEditor) await xhsEditor.dispose().catch(() => {});
        xhsEditor = undefined;
      }
      // A search navigation must visibly retain the requested query before reading its cards.
      if (chain.confirmSearch) {
        if (!(await operation(chain.confirmSearch(runtime, entry))))
          throw new Error('PLATFORM_SEARCH_CONTEXT_MISMATCH');
      } else {
        await input.waitFor({ state: 'visible', timeout: 4000 });
        if ((await operation(input.inputValue())) !== entry)
          throw new Error('PLATFORM_SEARCH_CONTEXT_MISMATCH');
      }
      if (chain.selectVideos) await operation(chain.selectVideos(runtime));
      if (chain.id==='douyin.keyword') turn?.verified('list');
      await pauseCollection('listReady');
    }
    enter('list');
    const visited = new Set(progress.items);
    let unchanged = 0;
    const deferred = new Set<string>();
    let consecutiveSkips = 0;
    async function skipWork(item:string,reason:string,restore:()=>Promise<void>) {
      await check();
      selected = null;
      await Promise.all(work);
      if (failure) throw failure;
      if (queue.length || accepted.length || overflowedItems.has(item) || runtime.remaining() <= 6500)
        throw Error('PLATFORM_COLLECTION_BUDGET_EXHAUSTED');
      enter('list');
      await releaseItem();
      runtime.searchContext?.(entry);
      await operation(restore(),itemStageBudget(),'item-restore');
      await pauseCollection('listRestored',[500,1500]);
      await check();
      if (failure) throw failure;
      deferred.add(item);
      turn?.defer(item,reason);
      actions++;
      limits.skippedWork!(reason);
      if (++consecutiveSkips >= 3) throw Error('PLATFORM_COLLECTION_COMMENTS_UNCONFIRMED');
    }
    for (
      let index = 0;
      (continuous || actions < limits.actions) && runtime.remaining() > 5000;
      index++
    ) {
      await check();
      if (turn?.yieldTurn()) return progress;
      if (index === 0) await observeList('initial');
      turn?.action('读取作品列表');
      const cards = page.locator(chain.cards),
        card = cards.nth(index);
      if (index === 0) await waitForRule('cards', cards);
      if (index === 0 && (await operation(cards.count())) === 0) {
        if (turn && searchResults?.empty?.()) {
          turn.emptyList();
          return progress;
        }
        try {
          await card.waitFor({
            state: 'attached',
            timeout: Math.max(1, Math.min(scriptLimit('works.list', 30000), runtime.remaining() - 5000)),
          });
        } catch (error) {
          await check();
          signal.throwIfAborted();
          if (!(error instanceof Error) || error.name !== 'TimeoutError') throw error;
          await observeList('first-card-timeout');
          if (turn && searchResults?.empty?.()) {
            turn.emptyList();
            return progress;
          }
          // A profile's shell can arrive before its asynchronous work list.
          // An unobserved list must not be accepted as an exhausted source.
          return finish('LIST_UNCONFIRMED');
        }
      }
      if (index >= (await operation(cards.count()))) {
        const before = await operation(cards.count());
        await pauseInteraction(runtime);
        await operation(page.mouse.wheel(0, 650));
        actions++;
        await pauseInteraction(runtime, 1000, 2000);
        if ((await operation(cards.count())) <= before) {
          await observeList('viewport-stalled');
          if (turn && before > 0 && !deferred.size) {
            // Yield after two unchanged views. This is not proof of exhaustion.
            if (++unchanged >= 2) {
              turn.rotate('连续两次滚动未发现新视频');
              return progress;
            }
            index--;
            continue;
          }
          // No authoritative end marker is available: one unchanged viewport
          // is an observation gap, never proof that the source is exhausted.
          return finish(
            deferred.size
              ? 'COMMENTS_UNCONFIRMED'
              : limits.videoCommenting?.leadGoal && !pendingVideo
                ? 'SOURCE_STALLED'
                : 'LIST_UNCONFIRMED',
          );
        }
      }
      unchanged = 0;
      const links = chain.cardSource
        ? []
        : await operation(
            card.evaluate((element) =>
              (element.matches('a[href]')
                ? [element]
                : [...element.querySelectorAll('a[href]')]
              ).map((anchor) => (anchor as HTMLAnchorElement).href),
            ),
          );
      let link = chain.cardSource
        ? await operation(chain.cardSource(card))
        : links.find((value) => permittedPlatformUrl(chain.platform, value) && chain.item(value));
      if (!link && chain.openUnlinkedItem) {
        await pauseCollection('beforeWork', [500, 1500]);
        openedUnlinked = await chain.openUnlinkedItem(runtime, card, searchResponse);
        link = openedUnlinked.url;
        actions += openedUnlinked.initialComments ? 2 : 1;
      }
      const restoreUnlinked = async () => {
        const opened = openedUnlinked;
        openedUnlinked = undefined;
        if (!opened) return;
        if (chain.mode === 'keyword') runtime.searchContext?.(entry);
        try {
          await operation(opened.restore(), itemStageBudget(), 'item-restore');
        } finally {
          await opened.dispose?.();
        }
        await pauseCollection('listRestored', [500, 1500]);
        actions++;
      };
      const item = link ? chain.item(link) : null;
      if (!link || !item || !permittedPlatformUrl(chain.platform, link))
        throw new Error('PLATFORM_SOURCE_INVALID');
      const alreadyProcessed = turn?.skip(item);
      if (alreadyProcessed && openedUnlinked) turn?.verified('postOpenSkip');
      if (alreadyProcessed || visited.has(item) || deferred.has(item) || (pendingVideo && item !== pendingVideo)) {
        await restoreUnlinked();
        continue;
      }
      // Only IDs from this run's confirmed filtered search response may be opened.
      const searchWork = await searchResults?.selected(item);
      if (searchResults && searchWork?.id !== item) return finish('LIST_UNCONFIRMED');
      if (searchResults && !recentPublication(searchWork?.publishedAt)) {
        if (pendingVideo === item) throw new Error('CONTENT_TIME_INELIGIBLE');
        visited.add(item);
        await restoreUnlinked();
        continue;
      }
      const videoBudget = limits.videoCommenting
        ? await limits.videoCommenting.begin({
            id: item,
            url: collectedSourceUrl(chain, link).href,
          })
        : null;
      if (videoBudget?.stop) return finish(videoBudget.stop, false);
      if (videoBudget?.done) {
        if (pendingVideo === item) pendingVideo = null;
        visited.add(item);
        progress.items = [...visited].slice(-50);
        await publish(true);
        await restoreUnlinked();
        continue;
      }
      hosted = videoBudget
        ? {
            item,
            pages: new HostedCommentPages(chain.hostedComments!.first, videoBudget.pages),
            comments: new Map(),
            timeFiltered: 0,
          }
        : null;
      const title = openedUnlinked?.title ?? (await card.innerText({ timeout: 1500 })).trim();
      if (turn && chain.id==='douyin.keyword') {
        const input=page.locator(chain.search!);
        if (await input.count()!==1 || await input.inputValue({timeout:2000})!==entry ||
            await page.locator('#search-result-container:visible').count()!==1)
          throw Error('PLATFORM_SEARCH_CONTEXT_MISMATCH');
        if (!searchWork || searchWork.id!==item) throw Error('PLATFORM_COLLECTION_LIST_UNCONFIRMED');
      }
      turn?.action('打开作品');
      turn?.begin(item);
      readIssue = '';
      enter('comments');
      selected = {
        item,
        source: collectedSourceUrl(chain, link).href,
        title,
        counts: commentCounts(),
        ...(chain.commentPagination ? { pagination: new CommentPagination<boolean>() } : {}),
      };
      if (openedUnlinked?.initialComments) {
        const first = openedUnlinked.initialComments;
        const next = openedUnlinked.takeCommentContinuation?.();
        request(first.request());
        if (next) request(next.request);
        response(first);
        if (next?.response) response(next.response);
      }
      if (!openedUnlinked) await pauseCollection('beforeWork', [500, 1500]);
      runtime.searchContext?.(null);
      observedItem = chain.observeItem?.(runtime, item);
      const listUrl = page.url();
      const restore = openedUnlinked
        ? null
        : chain.openItem
          ? await operation(
              chain.openItem(runtime, link, item, card),
              scriptLimit('work.open', itemStageBudget()),
              'item-open',
            ).catch(async (error: unknown) => {
              if (!canSkip || !(error instanceof Error) || error.message !== 'PLATFORM_ITEM_OPEN_TIMEOUT')
                throw error;
              // No blind Escape on a failed click. Only move on if we never
              // left the original verified search and no late navigation won.
              await skipWork(item,error.message,async () => {
                const search = page.locator(chain.search!);
                await delay(500,undefined,{signal});
                if (!permittedPlatformUrl(chain.platform,page.url()) || page.url() !== listUrl ||
                    chain.item(page.url()) || await search.count() !== 1 ||
                    await search.inputValue({timeout:1500}) !== entry ||
                    await page.locator('#search-result-container:visible').count() !== 1)
                  throw error;
              });
              return null;
            })
          : (await card.click({ timeout: scriptLimit('work.open', 2000) }), null);
      if (deferred.has(item)) continue;
      if (turn && chain.id==='douyin.keyword') {
        if (!permittedPlatformUrl(chain.platform,page.url()) || chain.item(page.url())!==item)
          throw Error('PLATFORM_SOURCE_IDENTITY_MISMATCH');
        turn.verified('opened',item);
      }
      // The hook owns bounded installation and cleanup of any late listeners.
      // An outer race would lose the hook's returned disposer.
      if (chain.retainItem) retainedItem = await chain.retainItem(runtime, item);
      if (!openedUnlinked) actions++;
      await pauseCollection('workOpened');
      await openedUnlinked?.check();
      if (chain.commentButton && !openedUnlinked?.initialComments) await waitForRule('commentButton', page.locator(chain.commentButton).filter({visible: true}));
      turn?.action('核验评论区');
      const openComments =
        openedUnlinked?.openComments ?? (() => chain.openComments!(runtime, item));
      if (
        !openedUnlinked?.initialComments &&
        (openedUnlinked || chain.openComments) &&
        (chain.commentPagination || !observedCommentItems.has(item)) &&
        (continuous || actions < limits.actions)
      ) {
        try {
          if (await operation(openComments(), scriptLimit('comments.read', 10000))) actions++;
        } catch (error) {
          if (!canSkip || !(error instanceof Error) || error.name !== 'TimeoutError') throw error;
          await check();
          readIssue = 'PLATFORM_COMMENT_PANEL_UNAVAILABLE';
        }
      } else if (!openedUnlinked && !chain.openComments && chain.commentButton) {
        const button = page.locator(chain.commentButton).filter({ visible: true });
        const entry = runtime.release && chain.platform === 'kuaishou'
          ? button.and(page.locator('.photo-btns .commentPanel, [aria-label="评论"]'))
          : button;
        if ((await operation(entry.count())) === 1 && (continuous || actions < limits.actions)) {
          await check();
          await pauseInteraction(runtime);
          await entry.click({ timeout: 1500 });
          actions++;
        }
      }
      // Requests can arrive while the panel opens. Keep the listener active,
      // but let the page settle before committing the queued comments or leaving.
      await pauseCollection('commentsOpened');
      const current = selected;
      const canConfirmEmpty = () =>
        current.counts.requests > 0 &&
        current.counts.requests === current.counts.empty_compatible_responses &&
        work.size === 0 &&
        !queue.length &&
        !overflowedItems.has(item) &&
        !failure;
      const confirmEmpty = async () => {
        const panel = chain.emptyCommentPanel;
        if (!panel || !canConfirmEmpty()) return false;
        const href = page.url();
        if (!(await operation(panel.visible(runtime, item), 1500))) return false;
        await delay(250, undefined, { signal });
        await check();
        return (
          page.url() === href &&
          canConfirmEmpty() &&
          (await operation(panel.visible(runtime, item), 1500)) &&
          canConfirmEmpty() &&
          page.url() === href
        );
      };
      // An empty queue is not proof of an empty comment list. Wait briefly for
      // the selected work's response, keeping the task's original deadline.
      const responseDeadline =
        (runtime.activeNow?.() ?? performance.now()) +
        Math.max(0, Math.min(5000, runtime.remaining() - 2000));
      let emptyPanel = await confirmEmpty();
      while (
        !emptyPanel &&
        !observedCommentItems.has(item) &&
        (runtime.activeNow?.() ?? performance.now()) < responseDeadline
      ) {
        await check();
        await delay(200, undefined, { signal });
        emptyPanel = await confirmEmpty();
      }
      // Close this visit to response handlers before committing a zero-page
      // observation. A response or request during the probe invalidates it.
      emptyPanel = emptyPanel && canConfirmEmpty();
      if (emptyPanel) {
        limits.collectedVideo?.(item);
        selected = null;
      }
      await Promise.all(work);
      if (failure) throw failure;
      if (chain.observeCommentWait)
        runtime.observeComments?.({
          phase: 'response-wait-ended',
          ...current.counts,
          response_observed: observedCommentItems.has(item),
          ...(emptyPanel ? { empty_panel_confirmed: true } : {}),
        });
      const paginating = !emptyPanel && !!((chain.commentPagination && current.pagination) || hosted);
      let visitReason = emptyPanel ? '无评论' : '';
      await drain(!paginating);
      if (paginating) {
        const pagination = hosted?.pages ?? current.pagination!;
        let stalled = 0;
        let scrolls = 0;
        let movedScrolls = 0;
        while (
          !pagination.complete &&
          !pagination.limitReached &&
          !(turn && observedCommentItems.has(item) && (visitReason = turn.videoLimit())) &&
          scrolls < 80 &&
          stalled < 3 &&
          runtime.remaining() > 6500 &&
          (limits.videoCommenting || progress.confirmed < limits.target) &&
          (continuous ||
            (actions < limits.actions &&
              progress.scanned < limits.scans &&
              progress.events.length < 100))
        ) {
          await check();
          await openedUnlinked?.check();
          turn?.action('滚动评论区');
          const before = pagination.pages;
          const scrolled = await operation(
            (hosted
              ? (openedUnlinked?.hostedComments ?? chain.hostedComments!)
              : chain.commentPagination!
            ).scroll(runtime, item),
            10000,
            'comment-scroll',
          );
          if (scrolled) movedScrolls++;
          actions++;
          scrolls++;
          await pauseCollection('commentsOpened');
          await Promise.all(work);
          if (failure) throw failure;
          await drain(false);
          stalled = pagination.pages > before ? 0 : stalled + 1;
          if (turn && stalled >= 2 && observedCommentItems.has(item) && pagination.pages > 0 && !readIssue) {
            visitReason = '连续两次滚动无新增评论';
            break;
          }
          if (!scrolled && stalled >= 3) break;
        }
        console.info(
          'PLATFORM_COLLECTION_PAGINATION_DIAGNOSTIC',
          JSON.stringify({
            at: new Date().toISOString(),
            chain: chain.id,
            item,
            pages: pagination.pages,
            scrolls,
            moved_scrolls: movedScrolls,
            stalled,
            complete: pagination.complete,
            target_reached: progress.confirmed >= limits.target,
          }),
        );
        // Flush only within this verified work. Never carry a partial batch
        // to the next video, including when the pagination limit is reached.
        if (turn && visitReason) {
          // Freeze intake before draining the last partial batch. Outstanding
          // handlers must not attach new comments to this or a later visit.
          selected = null;
          await Promise.all(work);
          if (failure) throw failure;
        }
        if (batch && (visitReason || pagination.complete || pagination.limitReached || stalled >= 3 || scrolls >= 80) &&
            observedCommentItems.has(item) && runtime.remaining() > 6500) {
          await drain();
        }
        if (!hosted && progress.confirmed >= limits.target) return finish('TARGET_REACHED', false);
        if (!continuous && (progress.scanned >= limits.scans || progress.events.length >= 100))
          return finish('SCAN_LIMIT');
        if (!continuous && actions >= limits.actions && !pagination.complete)
          return finish('ACTION_LIMIT');
        if (!visitReason && !pagination.complete && !pagination.limitReached) {
          if (
            limits.videoCommenting?.continueAfterCommentStall &&
            openedUnlinked &&
            hosted &&
            !pendingVideo &&
            pagination.pages > 0 &&
            observedCommentItems.has(item) &&
            stalled >= 3 &&
            !queue.length &&
            !overflowedItems.has(item) &&
            runtime.remaining() > 6500
          ) {
            // Preserve the observed comments as pending. They are not a complete AI input.
            selected = null;
            enter('list');
            await check();
            await releaseItem();
            await restoreUnlinked();
            deferred.add(item);
            console.info(
              'PLATFORM_COLLECTION_WORK_DEFERRED',
              JSON.stringify({
                at: new Date().toISOString(),
                chain: chain.id,
                item,
                reason: 'COMMENTS_UNCONFIRMED',
                pages: pagination.pages,
              }),
            );
            continue;
          }
          if (canSkip && restore && (stalled >= 3 || scrolls >= 80) && runtime.remaining() > 6500) {
            await skipWork(item,readIssue || 'PLATFORM_COMMENT_UNCONFIRMED',restore);
            continue;
          }
          return finish(runtime.remaining() <= 6500 ? 'BUDGET_EXHAUSTED' : 'COMMENTS_UNCONFIRMED');
        }
      }
      let outreachPending = false;
      if (hosted && limits.videoCommenting) {
        if (
          queue.length ||
          overflowedItems.has(item) ||
          (!emptyPanel && !observedCommentItems.has(item))
        )
          return finish('COMMENTS_UNCONFIRMED');
        const blank = { id: item, url: current.source, title: '', description: '', topics: [] };
        const contextController = new AbortController();
        // A lead goal only selects from eligible comments. Completed nonempty pages
        // with no candidates keep their real page count; they are not an empty panel.
        const noCandidates =
          chain.platform === 'douyin' &&
          limits.videoCommenting.leadGoal &&
          hosted.comments.size === 0;
        const context =
          emptyPanel || noCandidates
            ? blank
            : await operation(
                (openedUnlinked?.hostedComments ?? chain.hostedComments!).context(
                  {
                    ...runtime,
                    signal: AbortSignal.any([signal, contextController.signal]),
                  },
                  item,
                  searchWork,
                ),
                10000,
                'hosted-context',
              ).finally(() => contextController.abort());
        const skipReason = 'skipReason' in context ? context.skipReason : undefined;
        if (
          searchWork &&
          (await searchResults!.selected(item))?.publishedAt !== searchWork.publishedAt
        )
          throw new Error('CONTENT_TIME_INELIGIBLE');
        signal.throwIfAborted();
        await openedUnlinked?.check();
        const outcome = await limits.videoCommenting.complete({
          video: 'skipReason' in context ? blank : context,
          pagesRead: emptyPanel ? 0 : hosted.pages.pages,
          complete: true,
          ...(emptyPanel ? { emptyPanel: true } : {}),
          ...(skipReason ? { skipReason } : {}),
          comments: skipReason
            ? []
            : [...hosted.comments].map(([id, { text, publishedAt }]) => ({
                id,
                text,
                publishedAt,
              })),
          timeFiltered: hosted.timeFiltered,
        });
        if (outcome) {
          progress.confirmed = outcome.confirmed;
          outreachPending = outcome.outreachPending;
        }
        if (skipReason)
          console.info(
            'PLATFORM_COLLECTION_WORK_SKIPPED',
            JSON.stringify({
              at: new Date().toISOString(),
              chain: chain.id,
              item,
              reason: skipReason,
              pagesRead: hosted.pages.pages,
            }),
          );
        if (!skipReason && outreachPending && runtime.replyOnOpenVideo) {
          enter('submit');
          await openedUnlinked?.check();
          const replies = await runtime.replyOnOpenVideo({
            item,
            facts: [...hosted.comments].map(([id, { subject, text }]) => ({ id, subject, text })),
          });
          progress.confirmed = replies.confirmed;
          outreachPending = replies.outreachPending;
        }
        if (pendingVideo === item) pendingVideo = null;
      }
      selected = null;
      // An undrained comment must be read again in the next slice. Server
      // source deduplication preserves receipts for comments already committed.
      const workConfirmed = emptyPanel || observedCommentItems.has(item);
      if (!workConfirmed || queue.length || overflowedItems.has(item)) {
        return finish(!workConfirmed ? 'COMMENTS_UNCONFIRMED' : 'BUDGET_EXHAUSTED');
      }
      if (turn) {
        await check();
        if (limits.pendingDrafts?.()) throw Error('WORKFLOW_REVIEW_REQUIRED');
        turn.verified('observed',item);
        if (readIssue && !current.pagination?.complete) {
          deferred.add(item);
          turn.defer(item,readIssue);
        }
        else turn.finish(item,visitReason || '已处理');
        if (turn.yieldTurn()) return progress;
      }
      visited.add(item);
      consecutiveSkips = 0;
      progress.processedItems = (progress.processedItems ?? 0) + 1;
      if (continuous) {
        if (visited.size > 50) visited.delete(visited.values().next().value!);
        observedCommentItems.delete(item);
      }
      progress.items = [...visited].slice(-50);
      await publish(true);
      if (outreachPending) return finish('AI_OUTREACH_PENDING', false);
      if (progress.confirmed >= limits.target) return await finishCollected();
      if (!continuous && progress.items.length >= 50) {
        return finish('SCAN_LIMIT', false);
      }
      if (progress.confirmed >= limits.target || (!continuous && progress.scanned >= limits.scans))
        break;
      if (runtime.remaining() <= 5000) {
        return finish('BUDGET_EXHAUSTED');
      }
      enter('list');
      await pauseInteraction(runtime);
      await releaseItem();
      if (openedUnlinked) {
        await restoreUnlinked();
        continue;
      }
      if (chain.mode === 'keyword') runtime.searchContext?.(entry);
      turn?.action('返回搜索列表');
      if (restore) await operation(restore(), itemStageBudget(), 'item-restore');
      else await operation(page.keyboard.press('Escape'));
      await pauseCollection('listRestored', [500, 1500]);
      if (restore && chain.id==='douyin.keyword') turn?.verified('return');
      actions++;
    }
    return finish(actions >= limits.actions ? 'ACTION_LIMIT' : 'BUDGET_EXHAUSTED');
  } catch (error) {
    // A finite collection slice can run out while pacing its last UI action.
    // Preserve committed facts as a normal partial batch; cancellation/auth loss still fail.
    if (
      !continuous &&
      error instanceof Error &&
      error.message === 'SEND_EXPIRED' &&
      !signal.aborted
    ) {
      await check();
      return finish('BUDGET_EXHAUSTED');
    }
    if (
      error instanceof Error &&
      !continuous &&
      ['PLATFORM_SEARCH_RESPONSE_UNCONFIRMED', 'PLATFORM_VIDEO_TAB_UNCONFIRMED'].includes(
        error.message,
      ) &&
      !signal.aborted
    ) {
      await check();
      return finish('LIST_UNCONFIRMED');
    }
    throw error;
  } finally {
    recovery.actions = actions;
    await releaseItem().catch(() => {});
    if (xhsEditor) await xhsEditor.dispose().catch(() => {});
    searchResults?.dispose();
    peerWorks?.dispose();
    if (chain.mode === 'live') observeLive();
    accepting = false;
    selected = null;
    page.off('request', request);
    page.off('response', response);
    page.off('websocket', socket);
    for (const [ws, listener] of sockets) ws.off('framereceived', listener);
    await Promise.allSettled(work);
    await openedUnlinked?.dispose?.().catch(() => {});
    enter(stage);
    if (progress.summary) {
      progress.summary.elapsed_ms = Math.max(0, Math.round(performance.now() - started));
      progress.summary.remaining_ms = continuous
        ? null
        : Math.max(0, Math.floor(runtime.remaining()));
      for (const key of Object.keys(stageMs) as (keyof typeof stageMs)[])
        stageMs[key] = Math.max(0, Math.round(stageMs[key]));
    }
  }
}

/** Restart only collection reads after a confirmed manual pause, retaining receipts and budgets. */
export async function collectChain(
  ...args: Parameters<typeof collectChainAttempt> extends [...infer A, unknown] ? A : never
): Promise<CollectionProgress> {
  const [chain, runtime, entry, limits, progress, submit, checkpoint] = args;
  const recovery = { actions: 0, reads: new Set<string>() };
  for (;;) {
    const revision = runtime.verificationRevision?.();
    try {
      const result = await collectChainAttempt(
        chain,
        runtime,
        entry,
        limits,
        progress,
        submit,
        checkpoint,
        recovery,
      );
      await runtime.check();
      if (
        revision !== undefined &&
        revision !== runtime.verificationRevision?.() &&
        ['LIST_UNCONFIRMED', 'COMMENTS_UNCONFIRMED'].includes(result.summary?.reason ?? '')
      )
        continue;
      return result;
    } catch (error) {
      await runtime.check();
      runtime.signal.throwIfAborted();
      if (
        revision === undefined ||
        revision === runtime.verificationRevision?.() ||
        !(error instanceof Error) ||
        !(
          /Timeout|Execution context was destroyed|not attached|detached|interrupted by another navigation|net::ERR_ABORTED/i.test(
            error.message,
          ) ||
          /^PLATFORM_(COLLECTION_(LIST_UNCONFIRMED|COMMENTS_UNCONFIRMED)|OPERATION_TIMEOUT|SEARCH_(RESPONSE_UNCONFIRMED|CONTEXT_MISMATCH)|SELECTOR_AMBIGUOUS|COMMENT_(UNCONFIRMED|INPUT_UNAVAILABLE)|VIDEO_TAB_UNCONFIRMED)$/.test(
            error.message,
          )
        )
      )
        throw error;
      console.info(
        'PLATFORM_COLLECTION_RESUMED',
        JSON.stringify({ at: new Date().toISOString(), chain: chain.id }),
      );
    }
  }
}
