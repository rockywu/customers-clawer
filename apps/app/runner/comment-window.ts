type TimedComment = {item:string; id:string; published:string|null};
type Evidence = {at?:number; conflict?:boolean; state?:'expired'|'unknown'|'analyzed'};

// One instance per account execution. Neither page text nor observation time
// is a substitute for the timestamp of this particular comment.
export class CommentWindow {
  readonly stats = {expired:0, unknown:0, analyzed:0};
  private readonly seen = new Map<string,Evidence>();
  private readonly duration:number;

  constructor(days:number) {
    if (![1,3,7].includes(days)) throw Error('INVALID_JOB');
    this.duration = days * 86400000;
  }

  accept(comment:TimedComment, now=Date.now(), analyzing=false) {
    const key = JSON.stringify([comment.item,comment.id]);
    const entry:Evidence = this.seen.get(key) ?? {};
    this.seen.set(key,entry);
    const raw = comment.published;
    const at = raw ? Date.parse(raw) : NaN;
    if (Number.isFinite(at) && new Date(at).toISOString()===raw && at<=now) {
      if (entry.at!==undefined && at!==entry.at) entry.conflict=true;
      else entry.at=at;
    }
    const excluded = entry.conflict || entry.at===undefined || entry.at>now ? 'unknown' :
      entry.at < now-this.duration ? 'expired' : undefined;
    const state = excluded ?? (analyzing ? 'analyzed' : undefined);
    // Repeated pages, keywords and retries must not inflate the counts.
    if (entry.state!=='analyzed' && entry.state!==state) {
      if (entry.state) this.stats[entry.state]--;
      if (state) this.stats[state]++;
      entry.state=state;
    }
    if (excluded) return false;
    if (entry.at!==at) comment.published=new Date(entry.at!).toISOString();
    return true;
  }
}
