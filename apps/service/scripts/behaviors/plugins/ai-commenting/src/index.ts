/** Host-independent policy. This package never opens a browser or sends a comment. */
export interface IntegerRange {
  min: number;
  max: number;
}
export interface CommentingConfig {
  enabled: true;
  pages: IntegerRange;
  replies: IntegerRange;
  totalLimit?: number;
  persona: Record<string, unknown>;
}
export interface VideoContext {
  id: string;
  url: string;
  title: string;
  description: string;
  topics: string[];
}
export interface VideoComments {
  video: VideoContext;
  pagesRead: number;
  complete: boolean;
  comments: { id: string; text: string }[];
}
export interface PlanningInput extends VideoComments {
  version: 1;
  requestId: string;
  persona: Record<string, unknown>;
  replyLimit: number;
}
export type CommentPlan =
  | { kind: 'reply_comments'; replies: { commentId: string; reason: string; text: string }[] }
  | { kind: 'video_comment'; judgment: 'none_suitable'; text: string; reason: string }
  | { kind: 'skipped'; reason: string };

export type LeadGoalChannel = 'manual' | 'comment_reply' | 'private_message';
export interface LeadGoalConfig {
  version: 1;
  channel: LeadGoalChannel;
  perVideo: number;
  persona: Record<string, unknown>;
}
export interface LeadGoalPlanningInput extends VideoComments {
  version: 3;
  requestId: string;
  persona: Record<string, unknown>;
  channel: LeadGoalChannel;
  keywords: string[];
  comments: { id: string; text: string; candidate: number }[];
  replyLimit: number;
}
export type LeadGoalPlan = {
  kind: 'lead_selection';
  selections: { commentId: string; reason: string; text?: string }[];
};

export function leadGoalConfig(value: unknown): LeadGoalConfig | null {
  if (value === undefined) return null;
  const config = record(value);
  if (
    config.version !== 1 ||
    (config.channel !== 'manual' &&
      config.channel !== 'comment_reply' &&
      config.channel !== 'private_message') ||
    !Number.isSafeInteger(config.perVideo) ||
    Number(config.perVideo) < 1 ||
    Number(config.perVideo) > 50 ||
    (config.channel === 'manual' && config.perVideo !== 1) ||
    Object.keys(config).some((key) => !['version', 'channel', 'perVideo', 'persona'].includes(key))
  )
    return invalid('AI_COMMENT_INVALID');
  const validated = commentingConfig({
    enabled: true,
    pages: { min: 1, max: 1 },
    replies: { min: 1, max: 1 },
    persona: config.persona,
  })!;
  return {
    version: 1,
    channel: config.channel,
    perVideo: Number(config.perVideo),
    persona: validated.persona,
  };
}

export function validateLeadGoalPlan(input: LeadGoalPlanningInput, output: unknown): LeadGoalPlan {
  const plan = record(output);
  if (
    plan.kind !== 'lead_selection' ||
    Object.keys(plan).length !== 2 ||
    !Array.isArray(plan.selections) ||
    plan.selections.length > input.replyLimit
  )
    return invalid('AI_COMMENT_PLAN_INVALID');
  const allowed = new Map(input.comments.map((comment) => [comment.id, comment.candidate]));
  const selected = new Set<number>();
  const manual = input.channel === 'manual';
  return {
    kind: 'lead_selection',
    selections: plan.selections.map((value) => {
      const selection = record(value);
      const commentId = boundedText(selection.commentId, 256);
      const candidate = allowed.get(commentId);
      if (
        selection.commentId !== commentId ||
        candidate === undefined ||
        selected.has(candidate) ||
        Object.keys(selection).length !== (manual ? 2 : 3) ||
        (manual && 'text' in selection)
      )
        return invalid('AI_COMMENT_PLAN_INVALID');
      selected.add(candidate);
      return {
        commentId,
        reason: boundedText(selection.reason, 500),
        ...(manual ? {} : { text: boundedText(selection.text, 500) }),
      };
    }),
  };
}

// Only block explicit claims. Mentioning the author, asking for a shop name or
// discussing an experience does not by itself make the speaker the publisher.
const assumedIdentity = [
  /^(?:我是|我就是)(?:本条|这个|这条)?(?:视频的?|作品的?)?(?:作者|博主|发布者|店主|店长)(?!的)/u,
  /^(?:这条|这个)?(?:视频|作品)是我(?:自己|亲自)?(?:拍|发|录|制作)的/u,
  /^我(?:只是|就是|是)?想?(?:记录|分享)(?:一下|了)?我?(?:这次|这回|这趟)/u,
  /^欢迎(?:你|您|大家)?(?:有空|随时)?(?:来现场|来店里|来我们店|到店|来体验|光临)/u,
  /^(?:我们店|本店|咱们店)(?:里|的|有|在|可以|提供|欢迎)/u,
  /^我(?:也|自己|亲自|这次|当时|之前)?(?:去过了?|来过|去了|体验过)(?:这家|这里|这边|现场)/u,
  /^(?:店名|地址|工作室名字?)我?(?:就|暂时|先)?(?:不方便|不便|不)(?:直接|公开)?(?:挂|说|发|透露|公开)/u,
];

export function isThirdPartyReply(text: string) {
  const clauses = text
    .normalize('NFKC')
    .replace(/[\p{Zs}\t\u200B-\u200D\uFEFF]/gu, '')
    .split(/[,。.!?~:;、\r\n\p{Extended_Pictographic}\uFE0F]+/u);
  return !clauses.some((clause) => assumedIdentity.some((pattern) => pattern.test(clause)));
}

export function eligibleLeadSelections(channel: LeadGoalChannel, plan: LeadGoalPlan) {
  if (channel !== 'comment_reply') return plan.selections;
  return plan.selections.filter(({ text }) => isThirdPartyReply(text!));
}

/** A task is collected in full before this input is frozen or sent to a model. */
export interface CollectionPlanningInput {
  version: 2;
  requestId: string;
  persona: Record<string, unknown>;
  replyLimit: number;
  videos: (VideoComments & { replyLimit: number })[];
}
export type CollectionCommentPlan =
  | {
      kind: 'collection_comments';
      videos: { videoId: string; plan: Exclude<CommentPlan, { kind: 'skipped' }> }[];
    }
  | { kind: 'skipped'; reason: string };

export const defaultCommentingRanges = Object.freeze({
  pages: Object.freeze({ min: 1, max: 3 }),
  replies: Object.freeze({ min: 1, max: 3 }),
});
const invalid = (code: string): never => {
  throw new Error(code);
};
const record = (v: unknown): Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : invalid('AI_COMMENT_INVALID');
function boundedText(value: unknown, max: number): string {
  if (typeof value !== 'string' || !value.trim() || [...value].length > max)
    return invalid('AI_COMMENT_INVALID');
  for (const character of value) {
    const code = character.charCodeAt(0);
    if (code < 32 && code !== 9 && code !== 10 && code !== 13) return invalid('AI_COMMENT_INVALID');
  }
  return value.trim();
}
export function integerRange(value: unknown): IntegerRange {
  const r = record(value);
  if (
    !Number.isSafeInteger(r.min) ||
    !Number.isSafeInteger(r.max) ||
    Number(r.min) < 1 ||
    Number(r.min) > Number(r.max)
  )
    return invalid('AI_COMMENT_RANGE_INVALID');
  return { min: Number(r.min), max: Number(r.max) };
}
/** sample must be in [0,1); the host persists the result before collecting. */
export function sampleRange(value: IntegerRange, sample: number): number {
  const r = integerRange(value);
  if (!Number.isFinite(sample) || sample < 0 || sample >= 1)
    return invalid('AI_COMMENT_RANDOM_INVALID');
  return r.min + Math.floor(sample * (r.max - r.min + 1));
}
export function commentingConfig(value: unknown): CommentingConfig | null {
  if (value === undefined || value === null || record(value).enabled === false) return null;
  const r = record(value);
  if (r.enabled !== true) return invalid('AI_COMMENT_INVALID');
  const persona = record(r.persona);
  boundedText(persona.id, 100);
  boundedText(persona.name, 40);
  boundedText(persona.business, 60);
  if (!Number.isSafeInteger(persona.rowVersion) || Number(persona.rowVersion) < 0)
    return invalid('AI_COMMENT_PERSONA_REQUIRED');
  if (JSON.stringify(persona).length > 16000) return invalid('AI_COMMENT_INVALID');
  if (
    r.totalLimit !== undefined &&
    (!Number.isSafeInteger(r.totalLimit) || Number(r.totalLimit) < 1)
  )
    return invalid('AI_COMMENT_RANGE_INVALID');
  return {
    enabled: true,
    pages: integerRange(r.pages),
    replies: integerRange(r.replies),
    persona,
    ...(r.totalLimit === undefined ? {} : { totalLimit: Number(r.totalLimit) }),
  };
}
/** Reservations remain spent across recovery, failed sends and unknown outcomes. */
export function remainingCommentBudget(totalLimit: number | undefined, reserved: number): number {
  if (
    !Number.isSafeInteger(reserved) ||
    reserved < 0 ||
    (totalLimit !== undefined && (!Number.isSafeInteger(totalLimit) || totalLimit < 1))
  )
    return invalid('AI_COMMENT_RANGE_INVALID');
  return totalLimit === undefined ? Infinity : Math.max(0, totalLimit - reserved);
}
/** Reject invented IDs, duplicates, empty selections and mixed model branches. */
export function validatePlan(input: PlanningInput, output: unknown): CommentPlan {
  const r = record(output);
  const only = (...keys: string[]) => {
    if (Object.keys(r).some((k) => !keys.includes(k))) invalid('AI_COMMENT_PLAN_INVALID');
  };
  if (r.kind === 'skipped') {
    only('kind', 'reason');
    return { kind: 'skipped', reason: boundedText(r.reason, 500) };
  }
  if (!input.complete || input.pagesRead < 1) return invalid('AI_COMMENT_COLLECTION_UNCONFIRMED');
  if (r.kind === 'reply_comments') {
    only('kind', 'replies');
    if (!Array.isArray(r.replies) || r.replies.length < 1 || r.replies.length > input.replyLimit)
      return invalid('AI_COMMENT_PLAN_INVALID');
    const ids = new Set(input.comments.map((c) => c.id)),
      seen = new Set<string>();
    return {
      kind: 'reply_comments',
      replies: r.replies.map((value) => {
        const reply = record(value),
          id = boundedText(reply.commentId, 256);
        if (
          Object.keys(reply).some((k) => !['commentId', 'reason', 'text'].includes(k)) ||
          !ids.has(id) ||
          seen.has(id)
        )
          return invalid('AI_COMMENT_PLAN_INVALID');
        seen.add(id);
        return {
          commentId: id,
          reason: boundedText(reply.reason, 500),
          text: boundedText(reply.text, 500),
        };
      }),
    };
  }
  if (r.kind === 'video_comment') {
    only('kind', 'judgment', 'text', 'reason');
    if (r.judgment !== 'none_suitable') return invalid('AI_COMMENT_PLAN_INVALID');
    if (![input.video.title, input.video.description, ...input.video.topics].some((v) => v.trim()))
      return invalid('AI_COMMENT_VIDEO_CONTEXT_REQUIRED');
    return {
      kind: 'video_comment',
      judgment: 'none_suitable',
      text: boundedText(r.text, 500),
      reason: boundedText(r.reason, 500),
    };
  }
  return invalid('AI_COMMENT_PLAN_INVALID');
}
function checkedInput(input: PlanningInput): PlanningInput {
  // Own the snapshot before the first await; callers and model adapters cannot change validation inputs.
  input = JSON.parse(JSON.stringify(input)) as PlanningInput;
  const freeze = (value: unknown): void => {
    if (value && typeof value === 'object') {
      Object.values(value).forEach(freeze);
      Object.freeze(value);
    }
  };
  if (input.version !== 1) return invalid('AI_COMMENT_INVALID');
  boundedText(input.requestId, 100);
  boundedText(input.video.id, 256);
  boundedText(input.video.url, 4096);
  const persona = record(input.persona);
  commentingConfig({
    enabled: true,
    pages: { min: 1, max: 1 },
    replies: { min: 1, max: 1 },
    persona,
  });
  if (
    !Array.isArray(input.video.topics) ||
    input.video.topics.length > 100 ||
    [input.video.title, input.video.description, ...input.video.topics].some(
      (v) => typeof v !== 'string' || v.length > 10000,
    ) ||
    !Array.isArray(input.comments)
  )
    return invalid('AI_COMMENT_INVALID');
  for (const comment of input.comments) {
    boundedText(comment.id, 256);
    boundedText(comment.text, 10000);
  }
  freeze(input);
  if (!input.complete || !Number.isSafeInteger(input.pagesRead) || input.pagesRead < 1)
    return invalid('AI_COMMENT_COLLECTION_UNCONFIRMED');
  if (
    !Number.isSafeInteger(input.replyLimit) ||
    input.replyLimit < 1 ||
    input.comments.length > 1000 ||
    new Set(input.comments.map((c) => c.id)).size !== input.comments.length
  )
    return invalid('AI_COMMENT_INVALID');
  if (new TextEncoder().encode(JSON.stringify(input)).length > 45000)
    return invalid('AI_COMMENT_CONTEXT_CAPACITY_EXCEEDED');
  return input;
}
export async function planVideoComments(
  input: PlanningInput,
  deps: {
    generate(input: PlanningInput, signal: AbortSignal): Promise<unknown>;
    signal: AbortSignal;
  },
): Promise<CommentPlan> {
  deps.signal.throwIfAborted();
  input = checkedInput(input);
  if (![input.video.title, input.video.description, ...input.video.topics].some((v) => v.trim()))
    return { kind: 'skipped', reason: 'VIDEO_CONTEXT_INSUFFICIENT' };
  const output = await deps.generate(input, deps.signal);
  deps.signal.throwIfAborted();
  return validatePlan(input, output);
}

export function validateCollectionPlan(
  input: CollectionPlanningInput,
  output: unknown,
): CollectionCommentPlan {
  const r = record(output);
  if (r.kind === 'skipped') {
    if (Object.keys(r).some((k) => !['kind', 'reason'].includes(k)))
      invalid('AI_COMMENT_PLAN_INVALID');
    return { kind: 'skipped', reason: boundedText(r.reason, 500) };
  }
  if (
    r.kind !== 'collection_comments' ||
    Object.keys(r).some((k) => !['kind', 'videos'].includes(k)) ||
    !Array.isArray(r.videos) ||
    r.videos.length < 1
  )
    return invalid('AI_COMMENT_PLAN_INVALID');
  const seen = new Set<string>();
  let count = 0;
  const videos = r.videos.map((value) => {
    const entry = record(value),
      videoId = boundedText(entry.videoId, 256);
    const snapshot = input.videos.find((v) => v.video.id === videoId);
    if (
      Object.keys(entry).some((k) => !['videoId', 'plan'].includes(k)) ||
      !snapshot ||
      seen.has(videoId)
    )
      return invalid('AI_COMMENT_PLAN_INVALID');
    seen.add(videoId);
    const plan = validatePlan(
      { ...snapshot, version: 1, requestId: input.requestId, persona: input.persona },
      entry.plan,
    );
    if (plan.kind === 'skipped') return invalid('AI_COMMENT_PLAN_INVALID');
    count += plan.kind === 'reply_comments' ? plan.replies.length : 1;
    if (count > input.replyLimit) return invalid('AI_COMMENT_PLAN_INVALID');
    return { videoId, plan };
  });
  return { kind: 'collection_comments', videos };
}

/** Rank across every collected video, retaining each comment's original video context. */
export async function planCollectedComments(
  input: CollectionPlanningInput,
  deps: {
    generate(input: CollectionPlanningInput, signal: AbortSignal): Promise<unknown>;
    signal: AbortSignal;
  },
): Promise<CollectionCommentPlan> {
  deps.signal.throwIfAborted();
  input = JSON.parse(JSON.stringify(input)) as CollectionPlanningInput;
  if (
    input.version !== 2 ||
    !Array.isArray(input.videos) ||
    !input.videos.length ||
    !Number.isSafeInteger(input.replyLimit) ||
    input.replyLimit < 1
  )
    return invalid('AI_COMMENT_INVALID');
  const ids = new Set<string>();
  let comments = 0,
    replies = 0;
  for (const snapshot of input.videos) {
    checkedInput({ ...snapshot, version: 1, requestId: input.requestId, persona: input.persona });
    if (ids.has(snapshot.video.id)) return invalid('AI_COMMENT_INVALID');
    ids.add(snapshot.video.id);
    if (
      ![snapshot.video.title, snapshot.video.description, ...snapshot.video.topics].some((v) =>
        v.trim(),
      )
    )
      return invalid('AI_COMMENT_VIDEO_CONTEXT_REQUIRED');
    comments += snapshot.comments.length;
    replies += snapshot.replyLimit;
    if (!Number.isSafeInteger(replies)) return invalid('AI_COMMENT_INVALID');
  }
  if (input.replyLimit > replies) return invalid('AI_COMMENT_INVALID');
  if (comments > 1000 || new TextEncoder().encode(JSON.stringify(input)).length > 45000)
    return invalid('AI_COMMENT_CONTEXT_CAPACITY_EXCEEDED');
  const freeze = (value: unknown): void => {
    if (value && typeof value === 'object') {
      Object.values(value).forEach(freeze);
      Object.freeze(value);
    }
  };
  freeze(input);
  const output = await deps.generate(input, deps.signal);
  deps.signal.throwIfAborted();
  return validateCollectionPlan(input, output);
}

export { leadIntentScores } from './lead-intent.js';
