/** Accept only contiguous primary response pages, including opaque platform cursors. */
export class HostedCommentPages<T> {
  pages = 0;
  complete = false;
  private consumed = new Set<string>();
  private pending = new Map<string, { next: string; more: boolean; value: T }>();
  constructor(
    private cursor: string,
    readonly limit: number,
  ) {
    if (!Number.isSafeInteger(limit) || limit < 1) throw new Error('AI_COMMENT_RANGE_INVALID');
  }
  get limitReached() {
    return this.pages >= this.limit;
  }
  observe(from: string, next: string, more: boolean, value: T): T[] {
    if (
      this.consumed.has(from) ||
      this.complete ||
      this.limitReached ||
      from.length > 256 ||
      next.length > 256 ||
      (more && (!next || next === from)) ||
      this.pending.has(from) ||
      this.pending.size >= 80
    )
      return [];
    this.pending.set(from, { next, more, value });
    const accepted: T[] = [];
    while (!this.complete && !this.limitReached) {
      const page = this.pending.get(this.cursor);
      if (!page) break;
      this.pending.delete(this.cursor);
      this.consumed.add(this.cursor);
      if (page.more && this.consumed.has(page.next))
        throw new Error('PLATFORM_COMMENT_CURSOR_INVALID');
      this.cursor = page.next;
      this.pages++;
      this.complete = !page.more;
      accepted.push(page.value);
    }
    if (this.complete || this.limitReached) this.pending.clear();
    return accepted;
  }
}
