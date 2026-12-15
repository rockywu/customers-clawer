import type { Locator } from 'playwright';
import type { ChainDefinition } from './types.js';

export interface CommentRow {
  id: string;
  links: string[];
  text: string;
}
export type CommentFact = { id: string; subject: string; text: string };

/** Counts only: enough to distinguish unloaded facts from DOM identity failures. */
export function commentTargetCounts(
  chain: Pick<ChainDefinition, 'profileId'>,
  target: CommentFact,
  observed: CommentFact[],
  rows: CommentRow[],
) {
  return {
    observed_comments: observed.length,
    target_facts: observed.filter((fact) => fact.id === target.id).length,
    matching_facts: new Set(
      observed
        .filter((fact) => fact.subject === target.subject && fact.text === target.text)
        .map((fact) => fact.id),
    ).size,
    target_id_rows: rows.filter((row) => row.id === target.id).length,
    author_rows: rows.filter((row) =>
      row.links.some((link) => chain.profileId(link) === target.subject),
    ).length,
    text_rows: rows.filter((row) => row.text.includes(target.text)).length,
  };
}

export async function commentRows(candidates: Locator): Promise<CommentRow[]> {
  return candidates.evaluateAll((elements) =>
    elements.map((element) => {
      // Platform emoji are images whose alt is the original comment token.
      // textContent drops those tokens. Keep their position among text nodes
      // rather than removing emoji from the authoritative response text.
      const walker = element.ownerDocument.createTreeWalker(
        element,
        NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
      );
      let text = '';
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (node.nodeType === 3) text += node.textContent ?? '';
        else if ((node as Element).tagName === 'IMG')
          text += (node as Element).getAttribute('alt') ?? '';
      }
      return {
        id:
          element.getAttribute('data-comment-id') ??
          element.getAttribute('data-id') ??
          element.id.replace(/^comment-/, ''),
        links: [...element.querySelectorAll('a[href]')].map(
          (link) => (link as HTMLAnchorElement).href,
        ),
        text,
      };
    }),
  );
}

/** A response can identify an ID-less row only together with its own author and text. */
export function originalCommentIndex(
  chain: Pick<ChainDefinition, 'profileId'>,
  target: CommentFact,
  observed: CommentFact[],
  rows: CommentRow[],
  requireObserved = false,
): number {
  const matchingFacts = new Set(
    observed
      .filter((value) => value.subject === target.subject && value.text === target.text)
      .map((value) => value.id),
  );
  const matches: number[] = [];
  for (let index = 0; index < rows.length; index++) {
    const row = rows[index];
    const exact = row.id === target.id;
    const mapped = !row.id && matchingFacts.size === 1 && matchingFacts.has(target.id);
    if (!exact && !mapped) continue;
    const identityMatches =
      row.links.some((link) => chain.profileId(link) === target.subject) &&
      row.text.includes(target.text);
    // Other ID-less rows are not evidence of a changed target comment. An exact
    // ID with conflicting content/author still fails closed.
    if (!identityMatches) {
      if (exact) throw new Error('PLATFORM_COMMENT_IDENTITY_MISMATCH');
      continue;
    }
    matches.push(index);
  }
  if (matches.length > 1) throw new Error('PLATFORM_COMMENT_UNCONFIRMED');
  // Scope can restrict authorization, but cannot hide conflicting DOM identities.
  if (requireObserved && !observed.some((fact) => fact.id === target.id)) return -1;
  return matches[0] ?? -1;
}
