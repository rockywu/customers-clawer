import { describe, expect, it } from 'vitest';
import { commentVerificationContinuation } from '../src/comment-verification-continuation.js';

type Observation = Parameters<typeof commentVerificationContinuation>[0];
const originalChallenge: Observation = {
  platform: 'douyin',
  path: 'original_comment',
  risk: 'verification',
  receiptObserved: false,
  canWait: true,
  canRestore: true,
  forwarded: true,
  emptyResponseComplete: false,
};

describe('original comment verification continuation gate', () => {
  it('keeps forwarded requests without a qualifying response behind the wait-only gate', () => {
    expect(commentVerificationContinuation(originalChallenge)).toBe('wait-only');
  });

  it('resumes the observed empty-response verification after the manual gate', () => {
    expect(
      commentVerificationContinuation({ ...originalChallenge, emptyResponseComplete: true }),
    ).toBe('continue');
  });

  it('allows the existing locally aborted request recovery path', () => {
    expect(
      commentVerificationContinuation({
        ...originalChallenge,
        forwarded: false,
      }),
    ).toBe('continue');
  });

  const blocked: [string, Partial<Observation>][] = [
    ['positive receipt', { receiptObserved: true }],
    ['ordinary unknown without verification', { risk: 'clear' }],
    ['unavailable risk evidence', { risk: 'unavailable' }],
    ['cancelled', { risk: 'cancelled' }],
    ['expired observation budget', { risk: 'skipped_budget' }],
    ['missing manual gate', { canWait: false }],
    ['missing original target restoration', { canRestore: false }],
    ['video comments', { path: 'video_comment' }],
    ['private messages', { path: 'profile_private_message' }],
    ['Kuaishou comments', { platform: 'kuaishou' }],
  ];
  it.each(blocked)('does not resume %s', (_name, change) => {
    expect(commentVerificationContinuation({ ...originalChallenge, ...change })).toBe('stop');
    expect(
      commentVerificationContinuation({
        ...originalChallenge,
        emptyResponseComplete: true,
        ...change,
      }),
    ).toBe('stop');
  });

  it('requires fresh response evidence for every manual continuation', () => {
    const observation = { ...originalChallenge, emptyResponseComplete: true };
    expect(commentVerificationContinuation(observation)).toBe('continue');
    // Prior forwarding remains a fact when the current response evidence is consumed.
    observation.emptyResponseComplete = false;
    expect(commentVerificationContinuation(observation)).toBe('wait-only');
    observation.emptyResponseComplete = true;
    observation.risk = 'clear';
    expect(commentVerificationContinuation(observation)).toBe('stop');
  });

  it('is deterministic without consuming or changing the observation', () => {
    const observation = Object.freeze({ ...originalChallenge });
    expect(commentVerificationContinuation(observation)).toBe('wait-only');
    expect(commentVerificationContinuation(observation)).toBe('wait-only');
    expect(observation).toEqual(originalChallenge);
  });
});
