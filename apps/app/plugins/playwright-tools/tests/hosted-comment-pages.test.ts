import { describe, expect, it } from 'vitest';
import { HostedCommentPages } from '../src/hosted-comment-pages.js';

describe('hosted primary comment pages', () => {
  it('accepts contiguous pages and stops at an authoritative end', () => {
    const pages = new HostedCommentPages<string>('0', 5);
    expect(pages.observe('0', 'next', true, 'first')).toEqual(['first']);
    expect(pages.observe('next', '', false, 'last')).toEqual(['last']);
    expect(pages.pages).toBe(2);
    expect(pages.complete).toBe(true);
    expect(pages.observe('unexpected', 'later', true, 'extra')).toEqual([]);
  });
  it('buffers out-of-order responses until their predecessor arrives', () => {
    const pages = new HostedCommentPages<string>('', 3);
    expect(pages.observe('opaque', 'end', true, 'second')).toEqual([]);
    expect(pages.pages).toBe(0);
    expect(pages.observe('', 'opaque', true, 'first')).toEqual(['first', 'second']);
    expect(pages.pages).toBe(2);
  });
  it('ignores repeated responses and preserves the first pending page', () => {
    const pages = new HostedCommentPages<string>('0', 5);
    pages.observe('1', '2', true, 'original');
    expect(pages.observe('1', '3', true, 'replacement')).toEqual([]);
    expect(pages.observe('0', '1', true, 'first')).toEqual(['first', 'original']);
    expect(pages.observe('0', '1', true, 'duplicate')).toEqual([]);
    expect(pages.pages).toBe(2);
  });
  it('enforces a per-video budget even with preloaded later responses', () => {
    const pages = new HostedCommentPages<string>('0', 2);
    pages.observe('2', '3', true, 'third');
    pages.observe('1', '2', true, 'second');
    expect(pages.observe('0', '1', true, 'first')).toEqual(['first', 'second']);
    expect(pages.limitReached).toBe(true);
    expect(pages.complete).toBe(false);
    expect(pages.observe('2', '3', true, 'extra')).toEqual([]);
    expect(pages.pages).toBe(2);
  });
  it('never authorizes a page across a missing cursor', () => {
    const pages = new HostedCommentPages<string>('0', 3);
    pages.observe('other', '', false, 'wrong');
    expect(pages.observe('0', 'missing', true, 'first')).toEqual(['first']);
    expect(pages.pages).toBe(1);
    expect(pages.complete).toBe(false);
  });
  it('rejects a cursor cycle through an already consumed page', () => {
    const pages = new HostedCommentPages<string>('0', 4);
    pages.observe('0', '1', true, 'first');
    expect(() => pages.observe('1', '0', true, 'cycle')).toThrow('PLATFORM_COMMENT_CURSOR_INVALID');
  });
  it('does not accept self-loop and oversized cursors', () => {
    const pages = new HostedCommentPages<string>('0', 3);
    expect(pages.observe('0', '0', true, 'loop')).toEqual([]);
    expect(pages.observe('0', 'x'.repeat(257), true, 'large')).toEqual([]);
    expect(pages.pages).toBe(0);
  });
  it('allows an empty first cursor and no-more sentinel on opaque platforms', () => {
    const pages = new HostedCommentPages<string>('', 3);
    expect(pages.observe('', 'no_more', false, 'empty-list')).toEqual(['empty-list']);
    expect(pages.complete).toBe(true);
  });
  it.each([0, -1, 1.5, Infinity])('rejects an invalid budget %j', (limit) =>
    expect(() => new HostedCommentPages('', limit)).toThrow('AI_COMMENT_RANGE_INVALID'),
  );
});
