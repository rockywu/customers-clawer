type IntentScore = 1 | 2 | 3;

// The gateway sends scores outside the strict plan for compatibility with older plugins.
export function leadIntentScores(
  value: unknown,
  sources: readonly { comment_id?: unknown }[],
): Map<string, IntentScore> {
  const scores = new Map<string, IntentScore>();
  if (!value || typeof value !== 'object' || !('version' in value) || value.version !== 1)
    return scores;
  const fields = 'byCommentId' in value && value.byCommentId;
  if (!fields || typeof fields !== 'object' || Array.isArray(fields)) return scores;

  // A comment ID must identify exactly one occurrence within this task and video.
  const seen = new Set<string>();
  for (const { comment_id: id } of sources) {
    if (typeof id !== 'string' || !Object.hasOwn(fields, id)) continue;
    const score = (fields as Record<string, unknown>)[id];
    if (seen.has(id)) scores.delete(id);
    else if (score === 1 || score === 2 || score === 3) scores.set(id, score);
    seen.add(id);
  }
  return scores;
}
