/** Page-lifetime admission policy; retired payloads can never acquire a new send. */
export class SendIntentGate<T> {
  private active?: (request: T) => boolean;
  private readonly retired: ((request: T) => boolean)[] = [];

  begin(matches: (request: T) => boolean): boolean {
    if (this.active) return false;
    this.active = matches;
    return true;
  }

  accepts(request: T): boolean {
    return !!this.active?.(request) && !this.retired.some((matches) => matches(request));
  }

  retire(matches: (request: T) => boolean): void {
    if (this.active !== matches) return;
    this.retired.push(matches);
    this.active = undefined;
  }
}
