import { describe, expect, it } from 'vitest';
import { SendIntentGate } from '../src/send-intent-gate.js';

describe('page-lifetime send intent admission', () => {
  const first = (value: string) => value === 'video-1/comment-1/reply';
  const second = (value: string) => value === 'video-1/comment-2/reply';

  it('denies requests before and after an active intent', () => {
    const gate = new SendIntentGate<string>();
    expect(gate.accepts('video-1/comment-1/reply')).toBe(false);
    expect(gate.begin(first)).toBe(true);
    expect(gate.accepts('video-1/comment-1/reply')).toBe(true);
    gate.retire(first);
    expect(gate.accepts('video-1/comment-1/reply')).toBe(false);
  });

  it('admits a second intent while rejecting delayed packets from the first', () => {
    const gate = new SendIntentGate<string>();
    gate.begin(first);
    gate.retire(first);
    expect(gate.begin(second)).toBe(true);
    expect(gate.accepts('video-1/comment-2/reply')).toBe(true);
    expect(gate.accepts('video-1/comment-1/reply')).toBe(false);
    expect(gate.accepts('other payload')).toBe(false);
    gate.retire(second);
    expect(gate.accepts('video-1/comment-2/reply')).toBe(false);
  });

  it('does not replace or retire another active owner', () => {
    const gate = new SendIntentGate<string>();
    gate.begin(first);
    expect(gate.begin(second)).toBe(false);
    gate.retire(second);
    expect(gate.accepts('video-1/comment-1/reply')).toBe(true);
  });

  it('denies a retired payload even if a later intent requests it again', () => {
    const gate = new SendIntentGate<string>();
    gate.begin(first);
    gate.retire(first);
    gate.begin((value) => first(value));
    expect(gate.accepts('video-1/comment-1/reply')).toBe(false);
  });
});
