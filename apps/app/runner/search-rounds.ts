import { normalizeKeyword, trimKeyword } from './keyword-text.js';

// One job, one target. Carry unused places forward to the next confirmed query.
export function searchRounds(task: {mode:string; source:string; searchTerms?:string[]; target:number}) {
  const {mode, source, searchTerms, target} = task;
  if (!source || !trimKeyword(source) || !Number.isInteger(target) || target < 1 || target > 10000 ||
      (searchTerms !== undefined && !Array.isArray(searchTerms))) throw Error('INVALID_JOB');
  const terms = searchTerms?.length ? searchTerms : [source];
  const keys = new Set<string>();
  if (terms[0] !== source || terms.length > 5 || (terms.length > 1 && mode !== 'keyword'))
    throw Error('INVALID_JOB');
  for (const term of terms) {
    if (typeof term !== 'string' || !term || trimKeyword(term) !== term ||
        /\p{Cc}/u.test(term) || Array.from(term).length > 2048) throw Error('INVALID_JOB');
    const key = normalizeKeyword(term);
    if (keys.has(key)) throw Error('INVALID_JOB');
    keys.add(key);
  }
  let index = 0;
  let limit = Math.ceil(target / terms.length);
  return {
    get term() { return terms[index]; },
    get index() { return index; },
    get count() { return terms.length; },
    get limit() { return limit; },
    advance(saved:number) {
      if (index + 1 >= terms.length || saved >= target) return false;
      index++;
      limit = saved + Math.ceil((target - saved) / (terms.length - index));
      return true;
    },
  };
}

export function drainedSource(error:unknown) {
  return error instanceof Error && ['PLATFORM_COLLECTION_SOURCE_STALLED','PLATFORM_COLLECTION_SOURCE_EXHAUSTED'].includes(error.message);
}
