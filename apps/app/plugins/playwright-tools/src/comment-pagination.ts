import type { CommentFact } from './comment-target.js';

/** Only a contiguous sequence of primary comment pages can confirm completion. */
export class CommentPagination<T = undefined> {
  cursor = 0;
  pages = 0;
  complete = false;
  private readonly pending = new Map<number, { cursor: number; more: boolean; value?: T }>();

  constructor(private readonly maxPages = Infinity) {}

  get limitReached(): boolean {
    return this.pages >= this.maxPages;
  }

  observe(requestCursor: string | null, cursor: unknown, more: unknown, value?: T): T[] {
    if (this.complete || this.limitReached || !requestCursor || !/^\d+$/.test(requestCursor))
      return [];
    const from = Number(requestCursor);
    const next = typeof cursor === 'number' ? cursor : NaN;
    if (
      !Number.isSafeInteger(from) ||
      !Number.isSafeInteger(next) ||
      next < from ||
      ![0, 1, false, true].includes(more as number | boolean) ||
      (Boolean(more) && next === from) ||
      from < this.cursor ||
      this.pending.has(from) ||
      this.pending.size >= 80
    )
      return [];
    this.pending.set(from, { cursor: next, more: Boolean(more), value });
    const accepted: T[] = [];
    while (!this.complete && !this.limitReached) {
      const page = this.pending.get(this.cursor);
      if (!page) break;
      this.pending.delete(this.cursor);
      this.cursor = page.cursor;
      this.pages++;
      this.complete = !page.more;
      if (page.value !== undefined) accepted.push(page.value);
    }
    if (this.complete || this.limitReached) this.pending.clear();
    return accepted;
  }
}

type ThreadFact = CommentFact & { parent: string | null; root: string | null };

/** Keep prefetched pages and replies outside the authorized lookup range. */
export class CommentLookupPages {
  readonly pagination = new CommentPagination<ThreadFact[]>(10);
  readonly facts: CommentFact[] = [];
  private readonly roots = new Set<string>();
  private readonly pendingReplies = new Map<string, ThreadFact[]>();

  primary(from: string | null, cursor: unknown, more: unknown, facts: ThreadFact[]): void {
    for (const accepted of this.pagination.observe(from, cursor, more, facts)) {
      this.facts.push(...accepted);
      for (const fact of accepted) {
        this.roots.add(fact.id);
        this.facts.push(...(this.pendingReplies.get(fact.id) ?? []));
        this.pendingReplies.delete(fact.id);
      }
    }
    if (this.pagination.complete || this.pagination.limitReached) this.pendingReplies.clear();
  }

  replies(root: string | null, facts: ThreadFact[]): void {
    if (!root) return;
    const linked = facts.filter((fact) => fact.parent === root || fact.root === root);
    if (this.roots.has(root)) this.facts.push(...linked);
    else if (
      !this.pagination.complete &&
      !this.pagination.limitReached &&
      this.pendingReplies.size < 80
    )
      this.pendingReplies.set(
        root,
        [...(this.pendingReplies.get(root) ?? []), ...linked].slice(-2000),
      );
  }

  contains(id: string): boolean {
    return this.facts.some((fact) => fact.id === id);
  }

  containsRoot(id: string | null): boolean {
    return id !== null && this.roots.has(id);
  }
}
