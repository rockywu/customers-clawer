import type { ChainDefinition } from './types.js';
import type { CommentFact } from './comment-target.js';
import { permittedPlatformUrl } from './platform-url.js';

/** These errors are created only at known, settled pre-send failure points. */
export class SourceUnavailable extends Error {}

export class CommentUnavailable extends Error {
  constructor(reason: 'panel' | 'rows' | 'target' | 'reply' | 'input', options?: ErrorOptions) {
    super(`PLATFORM_COMMENT_${reason.toUpperCase()}_UNAVAILABLE`, options);
  }
}

/** A failed lookup must not convert conflicting identity evidence into a fallback. */
export function missingCommentError(target: CommentFact, observed: CommentFact[]): Error {
  if (
    observed.some(
      (fact) =>
        fact.id === target.id && (fact.subject !== target.subject || fact.text !== target.text),
    )
  )
    return new Error('PLATFORM_COMMENT_IDENTITY_MISMATCH');
  if (
    new Set(
      observed
        .filter((fact) => fact.subject === target.subject && fact.text === target.text)
        .map((fact) => fact.id),
    ).size > 1
  )
    return new Error('PLATFORM_COMMENT_UNCONFIRMED');
  return new CommentUnavailable('target');
}

/** Call after detaching response capture and draining its pending reads. */
export function settledCommentError(
  error: unknown,
  target: CommentFact,
  observed: CommentFact[],
): unknown {
  if (!(error instanceof CommentUnavailable)) return error;
  const conflict = missingCommentError(target, observed);
  return conflict instanceof CommentUnavailable
    ? error
    : new Error(conflict.message, { cause: error });
}

export function commentFallbackWork(
  chain: Pick<ChainDefinition, 'platform' | 'item'>,
  url: string,
  item: string,
): boolean {
  if (!permittedPlatformUrl(chain.platform, url) || chain.item(url) !== item) return false;
  if (chain.platform !== 'douyin') return true;
  const parsed = new URL(url);
  const modal = parsed.searchParams.getAll('modal_id');
  return (
    parsed.origin === 'https://www.douyin.com' &&
    parsed.pathname.match(/^\/(?:video|note)\/(\d+)\/?$/)?.[1] === item &&
    modal.length <= 1 &&
    (modal.length === 0 || modal[0] === item)
  );
}

export function permitsCommentFallback(
  error: unknown,
  enabled: boolean,
  prepareStarted: boolean,
): boolean {
  return (
    enabled &&
    !prepareStarted &&
    (error instanceof SourceUnavailable || error instanceof CommentUnavailable)
  );
}
