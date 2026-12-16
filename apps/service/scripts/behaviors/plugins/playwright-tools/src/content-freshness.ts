/** Local policy, never inferred from observation time or a work identifier. */
export const contentFreshnessPolicy = Object.freeze({ version: 1, days: 180 } as const);
const windowMs = contentFreshnessPolicy.days * 86400000;

export function recentPublication(value: unknown, now = Date.now()): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(value)) return false;
  const at = Date.parse(value);
  return (
    Number.isFinite(now) &&
    Number.isFinite(at) &&
    new Date(at).toISOString() === value &&
    at <= now &&
    at >= now - windowMs
  );
}

/** Deliberately independent of CommentUnavailable: expiry never permits a DM fallback. */
export function requireRecentPublication(value: unknown, now = Date.now()): void {
  if (!recentPublication(value, now)) throw new Error('CONTENT_TIME_INELIGIBLE');
}

/** Persisted AI evidence is local; it must not be spread into the model contract. */
export interface CommentTimeEvidence {
  version: 1;
  days: 180;
  videoPublishedAt: string | null;
  commentPublishedAt: string | null;
  videoRequired: boolean;
}

export function requireCommentTimeEvidence(value: unknown, videoOnly: boolean, now = Date.now()) {
  const evidence = value as Partial<CommentTimeEvidence> | null;
  if (evidence?.version !== 1 || evidence.days !== 180) throw new Error('CONTENT_TIME_INELIGIBLE');
  // Replies need the original comment's time. A video fallback requires its own time.
  requireRecentPublication(
    videoOnly ? evidence.videoPublishedAt : evidence.commentPublishedAt,
    now,
  );
  if (evidence.videoRequired || evidence.videoPublishedAt != null)
    requireRecentPublication(evidence.videoPublishedAt, now);
}

export function requireContentTimePolicy(value: unknown) {
  const policy = value as { version?: unknown; days?: unknown } | null;
  if (policy?.version !== 1 || policy.days !== 180)
    throw new Error('CONTENT_TIME_POLICY_UNSUPPORTED');
}
