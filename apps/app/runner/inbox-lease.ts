export class InboxLease {
  private wallEnd: number | undefined;
  private monoEnd = 0;
  private expired = false;

  constructor(private readonly wall = Date.now, private readonly mono = () => performance.now()) {}

  remaining() {
    if (this.wallEnd === undefined || this.expired) return 0;
    const remaining = Math.min(this.wallEnd - this.wall(), this.monoEnd - this.mono());
    if (remaining <= 0) this.expired = true;
    return Math.max(0, remaining);
  }

  refresh(ms: unknown) {
    if (typeof ms !== 'number' || !Number.isSafeInteger(ms) || ms <= 0 || ms > 90_000 ||
        (this.wallEnd !== undefined && !this.remaining())) return false;
    this.wallEnd = this.wall() + ms;
    this.monoEnd = this.mono() + ms;
    return true;
  }
}
