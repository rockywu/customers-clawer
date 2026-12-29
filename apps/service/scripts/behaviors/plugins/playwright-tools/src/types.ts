import type { Locator, Page, Request, Response } from 'playwright';
export type AcquisitionPlatform = 'douyin' | 'kuaishou' | 'xhs';
import type { Effect, SourceOccurrence } from './outreach-types.js';
import type { DouyinSearchObservation } from './search-observation.js';
import type { commentTargetCounts } from './comment-target.js';

export type AcquisitionMode = 'keyword' | 'peer' | 'live';
export type Chain = `${AcquisitionPlatform}.${AcquisitionMode}`;
export interface SearchWork {
  id: string;
  publishedAt: string | null;
  title: string;
  description: string;
}
export interface OpenVideoComments {
  readonly item: string;
  readonly facts: readonly { id: string; subject: string; text: string }[];
}
export interface VideoCommentSnapshot {
  video: {
    id: string;
    url: string;
    title: string;
    description: string;
    topics: string[];
    publishedAt?: string | null;
  };
  pagesRead: number;
  complete: boolean;
  comments: { id: string; text: string; publishedAt: string | null }[];
  timeFiltered?: number;
  /** Explicit platform empty state; no comment page was read. */
  emptyPanel?: true;
  /** Pages were observed, but the exact work repeatedly returned no detail bytes. */
  skipReason?: 'EMPTY_DETAIL_BODY';
}
export interface VideoCommenting {
  /** New lead goals confirm only AI selections or successful outreach, not raw comments. */
  leadGoal?: true;
  /** A verified work whose comment pages stall may be left pending while the search continues. */
  continueAfterCommentStall?: true;
  resume(): Promise<{ pendingVideo: string | null; outreachPending: boolean }>;
  begin(video: { id: string; url: string }): Promise<{
    pages: number;
    done: boolean;
    stop?: 'SCAN_LIMIT' | 'OUTREACH_QUOTA_REACHED';
  }>;
  complete(snapshot: VideoCommentSnapshot): Promise<void | {
    confirmed: number;
    outreachPending: boolean;
  }>;
  finishCollection(): Promise<{ outreachPending: boolean }>;
}
export interface SourcePath {
  version: 1;
  chain: Chain;
  mode: AcquisitionMode;
  entry: string;
  subject: {
    id: string;
    id_kind: 'sec_uid' | 'user_id' | 'principal_id';
    profile_url: string;
    display_name: string;
    uid?: string;
    avatar_url?: string;
    bio?: string;
  };
  content: { id: string; url: string; title: string; author_id?: string };
  root_comment_id: string | null;
  published_at: string | null;
}
export interface Candidate {
  id: string;
  subject: string;
  name: string;
  text: string;
  item: string;
  parent: string | null;
  root: string | null;
  profile: string;
  subjectKind: SourcePath['subject']['id_kind'];
  uid?: string;
  avatar?: string;
  bio?: string;
  commentRegion?: string;
  published: string | null;
}
export interface ChainDefinition {
  id: Chain;
  platform: AcquisitionPlatform;
  mode: AcquisitionMode;
  subjectKind: SourcePath['subject']['id_kind'];
  requestHosts?: readonly string[];
  commentList(envelope: Record<string, unknown>, data: Record<string, unknown>): unknown;
  acceptCommentEnvelope?(envelope: Record<string, unknown>): boolean;
  commentRequestItem?(url: URL, post: Record<string, unknown>): string | null;
  emptyCommentPanel?: {
    compatibleResponse(
      url: URL,
      envelope: Record<string, unknown>,
      data: Record<string, unknown>,
    ): boolean;
    visible(runtime: ChainRuntime, item: string): Promise<boolean>;
  };
  commentPagination?: {
    endpoint: string;
    scroll(runtime: ChainRuntime, item: string): Promise<boolean>;
  };
  /** Hosted collection must understand the primary endpoint's real cursor. */
  hostedComments?: {
    endpoint: string;
    first: string;
    cursor(url: URL, post: Record<string, unknown>): string;
    next(
      envelope: Record<string, unknown>,
      data: Record<string, unknown>,
    ): { cursor: string; more: boolean } | null;
    scroll(runtime: ChainRuntime, item: string): Promise<boolean>;
    context(
      runtime: ChainRuntime,
      item: string,
      searchWork?: SearchWork,
    ): Promise<
      VideoCommentSnapshot['video'] | { id: string; url: string; skipReason: 'EMPTY_DETAIL_BODY' }
    >;
  };
  liveProfileOrigin?: string;
  itemStageBudgetMs?: number;
  observeCommentWait?: boolean;
  requiresPrivateMessageAdapter?: boolean;
  normalizeLiveEntry?(url: URL): void;
  observeList?(
    page: Page,
    signal: AbortSignal,
    remainingMs: number,
  ): Promise<NonNullable<Parameters<NonNullable<ChainRuntime['observeList']>>[0]>['observation']>;
  resolveEntry?(entry: string, runtime: ChainRuntime): Promise<string>;
  /** Attempt-owned metadata observation, installed before navigating to a peer profile. */
  observePeerWorks?(runtime: ChainRuntime, navigation: string): { dispose(): void };
  validatePeerEntry?(entry: string): void;
  allowShortLiveEntry?(entry: string): boolean;
  submitSearch?(
    runtime: ChainRuntime,
    input: Locator,
    entry: string,
    activateResults?: () => void,
  ): Promise<void>;
  observeSearchResults?(
    runtime: ChainRuntime,
    entry: string,
  ): {
    activate(): void;
    empty?(): boolean;
    selected(item: string): Promise<SearchWork | undefined>;
    dispose(): void;
  };
  retainSearchEditor?(runtime: ChainRuntime, input: Locator): Promise<SearchEditor>;
  search: string;
  searchEndpoint: string;
  prepareSearch?(runtime: ChainRuntime): Promise<Locator>;
  confirmSearch?(runtime: ChainRuntime, entry: string): Promise<boolean>;
  searchPaths?: readonly string[];
  selectVideos?(runtime: ChainRuntime): Promise<void>;
  cards: string;
  cardSource?(card: Locator): Promise<string | null>;
  /** Open a linkless card and verify the active work before accepting comments. */
  openUnlinkedItem?(
    runtime: ChainRuntime,
    card: Locator,
    searchResponse?: Response,
  ): Promise<{
    url: string;
    title: string;
    /** Verified first comment page from this visit. */
    initialComments?: Response;
    /** Transfer the observed continuation before the normal response listener takes over. */
    takeCommentContinuation?(): { request: Request; response?: Response } | undefined;
    hostedComments?: NonNullable<ChainDefinition['hostedComments']>;
    check(): Promise<void>;
    openComments(): Promise<boolean>;
    restore(): Promise<void>;
    dispose?(): Promise<void>;
  }>;
  /** Install before opening the selected work; never retain data across works. */
  observeItem?(runtime: ChainRuntime, item: string): { dispose(): void };
  openItem?(
    runtime: ChainRuntime,
    url: string,
    item: string,
    card: Locator,
  ): Promise<() => Promise<void>>;
  /** Keep the work stable; bound installation with late cleanup, never resume media. */
  retainItem?(
    runtime: ChainRuntime,
    item: string,
  ): Promise<{
    check(): Promise<void>;
    dispose(): Promise<void>;
  }>;
  commentButton: string;
  openComments?(runtime: ChainRuntime, item: string): Promise<boolean>;
  comments: string[];
  item(url: string): string | null;
  canonicalItem(id: string): string;
  parse(body: unknown, item: string): Candidate[];
  liveRows: string;
  liveText: string;
  liveUser: string;
  liveIdAttributes: string[];
  liveEndpoints: string[];
  renderedLive?(page: Page, rows?: string, text?: string): Promise<{ rows: number; messages: unknown[] }>;
  parseLive(body: unknown, room: string): Candidate[];
  room(url: string): string | null;
  replyRow: string;
  /** A single visible list owns the rows and its adjacent reply composer. */
  replyList?: string;
  replyControl: string;
  resolveReplyControl?(
    row: Locator,
    chain: ChainDefinition,
  ): Promise<{
    locator: Locator;
    reply_candidates: number;
    reply_owned_controls: number;
    reply_controls: number;
  }>;
  replyInput: string;
  replySend: string;
  publishEndpoint: string;
  dmButton: string;
  dmInput: string;
  dmSend: string;
  dmEndpoint: string;
  profileId(url: string): string | null;
  accepted(body: unknown, kind: 'comment' | 'private'): string | null;
}
export interface SearchEditor {
  focus(): Promise<unknown>;
  fill(entry: string): Promise<unknown>;
  readback(entry: string): Promise<unknown>;
  submit(entry: string): Promise<unknown>;
  dispose(): Promise<unknown>;
}
export interface ChainRuntime {
  release?: {
    timeout(op: string): number;
    waits: Readonly<Record<string, number>>;
    selectors: Pick<ChainDefinition, 'search' | 'commentButton' | 'liveRows'>;
  };
  page: Page;
  signal: AbortSignal;
  /** In-memory facts from the current collector; never supplied by task input. */
  openVideoComments?: OpenVideoComments;
  replyOnOpenVideo?(video: OpenVideoComments): Promise<{
    confirmed: number;
    outreachPending: boolean;
  }>;
  check(): Promise<void>;
  /** A nonwaiting risk check for short, bounded operations and the send route. */
  checkNow?(): Promise<void>;
  onSendSubmitted?(): void | Promise<void>;
  /** Only after the owned request guard successfully aborts before forwarding. */
  onSendNotSubmitted?(): void | Promise<void>;
  waitForVerification?(restore?: () => Promise<void>): Promise<void>;
  verificationPending?(): boolean;
  /** Monotonic count of manual pauses, including pauses already explicitly resumed. */
  verificationRevision?(): number;
  activeNow?(): number;
  remaining(): number;
  /** Optional waits for the single formal Douyin keyword search. */
  keywordSearch?: {
    beforeInputMs: number;
    beforeVideoMs: number;
    report(stage: string): void;
    recheckOwner(): Promise<void>;
  };
  searchContext?(entry: string | null): void;
  observeSearch?(value: DouyinSearchObservation): void;
  observeReply?(
    rows: number,
    matched: boolean,
    counts?: ReturnType<typeof commentTargetCounts> & {
      comment_pages?: number;
      comment_page_limit?: number;
    },
  ): void;
  observeOutreach?(
    stage: 'navigation' | 'panel' | 'rows' | 'target' | 'reply' | 'input' | 'send' | 'fallback',
    state: 'begin' | 'success' | 'failed',
    error?: unknown,
  ): void;
  observeSend?(value: {
    send_response_stage: 'request' | 'headers' | 'body' | 'parse' | 'accept' | 'verify' | 'risk';
    send_response_result:
      'observed' | 'read-failed' | 'empty' | 'invalid-json' | 'no-receipt' | 'verified';
    http_status?: number;
    response_bytes?: number;
    response_content_type?: 'json' | 'html' | 'text' | 'binary' | 'other' | 'missing';
    receipt_present?: boolean;
    send_request_state?: 'pending' | 'finished' | 'failed';
    send_network_failure?: 'aborted' | 'blocked' | 'connection' | 'timeout' | 'other';
    response_length?: 'missing' | 'zero' | 'positive' | 'too-large' | 'invalid';
    response_from_service_worker?: boolean;
    request_redirected?: boolean;
    send_risk_observation?:
      'clear' | 'verification' | 'unavailable' | 'cancelled' | 'skipped_budget';
  }): void;
  observeReplyControl?(value: {
    observation_status: 'observed' | 'unavailable';
    reply_observation?: 'selection' | 'click-failed';
    reply_candidates?: number;
    reply_owned_controls?: number;
    reply_controls?: number;
    reply_connected?: boolean;
    reply_visible?: boolean;
    reply_disabled?: boolean;
    reply_in_viewport?: boolean;
    reply_hit_target?: boolean;
  }): void;
  observeList?(value: {
    phase: 'initial' | 'first-card-timeout' | 'viewport-stalled';
    remaining_ms: number;
    observation: { status: 'observed' | 'unavailable' | 'skipped_budget' };
  }): void;
  observeComments?(value: {
    phase:
      | 'panel-ready'
      | 'panel-clicked'
      | 'panel-unavailable'
      | 'response-wait-ended'
      | 'guide-detected'
      | 'guide-dismissed'
      | 'guide-unavailable';
    guide_masks?: number;
    guide_buttons?: number;
    entry?: 'icon' | 'tab';
    tabs?: number;
    scope?: 'active-player' | 'page' | 'ambiguous';
    active_players?: number;
    buttons?: number;
    lists?: number;
    requests?: number;
    responses?: number;
    matching_item_responses?: number;
    empty_compatible_responses?: number;
    json_bodies?: number;
    valid_lists?: number;
    response_observed?: boolean;
    empty_panel_confirmed?: boolean;
  }): void;
  observeLive?(value: {
    stage: string;
    remaining_ms: number;
    sockets: number;
    frames: number;
    binary_frames: number;
    json_frames: number;
    live_responses: number;
    json_responses: number;
    rows: number;
    missing_profiles: number;
    missing_ids: number;
    candidates: number;
  }): void;
  profileMessage?(source: SourceOccurrence, text: string, effect: Effect): Promise<string>;
}
export const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
export const string = (...values: unknown[]): string =>
  (values.find((value) => typeof value === 'string' && value.trim()) as string | undefined) ?? '';
export const identifier = (...values: unknown[]): string => {
  const value = string(...values);
  return /^[A-Za-z0-9_-]{1,256}$/.test(value) ? value : '';
};
export function published(value: unknown): string | null {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) return null;
  const date = new Date(value < 10_000_000_000 ? value * 1000 : value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}
export function bounded(candidates: Candidate[]): Candidate[] {
  return candidates
    .filter(
      (v) =>
        v.id &&
        v.subject &&
        v.item &&
        v.name &&
        v.text &&
        v.name.length <= 200 &&
        v.text.length <= 2000,
    )
    .slice(0, 200);
}
