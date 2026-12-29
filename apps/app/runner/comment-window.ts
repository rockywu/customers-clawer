import provinces from './comment-regions.json' with {type:'json'};

type TimedComment = {item:string; id:string; published:string|null; commentRegion?:string|null};
type Evidence = {
  at?:number;
  conflict?:boolean;
  region?:string|null;
  state?:'expired'|'unknown'|'analyzed'|'outsideRegion'|'unknownRegion';
};

const regions = new Map(provinces.map(name => [name, name]));
for (const name of provinces) {
  const suffix = ['北京','上海','天津','重庆'].includes(name) ? '市' :
    ['香港','澳门'].includes(name) ? '特别行政区' :
    ({内蒙古:'自治区',广西:'壮族自治区',西藏:'自治区',新疆:'维吾尔自治区',宁夏:'回族自治区'} as Record<string,string>)[name] ?? '省';
  regions.set(name + suffix, name);
}

export function commentRegion(label?: string|null) {
  const value = label?.trim();
  if (!value || value.length > 64 || ['未知','未知地区','属地未知','IP未知','暂未显示'].includes(value)) return null;
  return regions.get(value) ?? value;
}

export function selectedRegions(data:unknown): string[] {
  if (!Array.isArray(data) || data.some(name => !provinces.includes(name)) ||
      new Set(data).size !== data.length) throw Error('INVALID_JOB');
  return data;
}

// One instance per account execution. Neither page text nor observation time
// is a substitute for the timestamp of this particular comment.
export class CommentWindow {
  readonly stats = {expired:0, unknown:0, analyzed:0, outsideRegion:0, unknownRegion:0};
  private readonly seen = new Map<string,Evidence>();
  private readonly duration:number;

  constructor(days:number, private readonly selected:string[] = []) {
    if (![1,3,7].includes(days)) throw Error('INVALID_JOB');
    this.duration = days * 86400000;
  }

  get observedCount() {
    return this.seen.size;
  }

  exclusion(comment:TimedComment) {
    const kind=this.seen.get(JSON.stringify([comment.item,comment.id]))?.state;
    return kind==='analyzed' ? undefined : kind;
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
    // Keep the same evidence for display and filtering, even for unrestricted tasks.
    if (comment.commentRegion === null) entry.region = null;
    const region = commentRegion(comment.commentRegion);
    if (region) {
      if (entry.region === undefined) entry.region = region;
      else if (entry.region !== region) entry.region = null;
    }
    const excluded = entry.conflict || entry.at===undefined || entry.at>now ? 'unknown' :
      entry.at < now-this.duration ? 'expired' :
      !this.selected.length ? undefined :
      !entry.region ? 'unknownRegion' :
      !this.selected.includes(entry.region) ? 'outsideRegion' : undefined;
    const state = excluded ?? (analyzing ? 'analyzed' : undefined);
    // Repeated pages, keywords and retries must not inflate the counts.
    if (entry.state!=='analyzed' && entry.state!==state) {
      if (entry.state) this.stats[entry.state]--;
      if (state) this.stats[state]++;
      entry.state=state;
    }
    if (excluded) return false;
    if (entry.at!==at) comment.published=new Date(entry.at!).toISOString();
    if (entry.region !== undefined) comment.commentRegion = entry.region;
    return true;
  }
}
