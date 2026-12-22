import type {Selection} from './semantic.js';

// Re-numbering is local to each model response. Keep a candidate's comments
// together for context unless the entire failing group is from one person.
export type Comment = {id:string; candidate:number; text:string};
type Decision = Selection & {index:number};
export type Analysis = {decisions:Decision[]};
export type Recovery = {
  consecutiveSkips:number;
  record:(action:'split'|'skip')=>void;
};

// A malformed child batch is already a retry of its parent. Go directly
// to smaller batches, but give each individual comment one fresh attempt.
export function outputAction(size:number, child:boolean, failures:number, consecutiveSkips:number) {
  if (failures===1 && (!child || size===1)) return 'retry';
  if (size>1) return 'split';
  if (consecutiveSkips<2) return 'skip';
  return failures===2 ? 'cooldown' : 'ask';
}

export function splitComments(rows: Pick<Comment,'candidate'>[]) {
  const candidates = [...new Set(rows.map(c=>c.candidate))];
  const mid = Math.ceil(candidates.length/2);
  const left = new Set(candidates.slice(0,mid));
  const groups: [number[],number[]] = [[],[]];
  rows.forEach((row,index)=>{
    const first = candidates.length === 1 ? index < Math.ceil(rows.length/2) : left.has(row.candidate);
    groups[first ? 0 : 1].push(index);
  });
  return groups;
}

export function orderedDecisions(result:Analysis, size:number) {
  if (!Array.isArray(result?.decisions) || result.decisions.length !== size ||
      result.decisions.some((item,i)=>item?.index !== i+1)) throw Error('AI_INVALID');
  return result.decisions;
}

// Signed collectors require one entry per original comment. A skipped row
// must remain ineligible, with no score, scenario, draft or lead.
type Classify = (group:Comment[], child:boolean)=>Promise<Analysis|'split'|'skip'>;

export async function classifyComments(rows:Comment[], classify:Classify, child=false):Promise<Analysis> {
  if (!Array.isArray(rows) || rows.length < 1 || rows.length > 20 ||
      rows.some(c => !Number.isSafeInteger(c?.candidate) || c.candidate < 1 || typeof c.text !== 'string' || !c.id))
    throw Error('AI_INVALID');
  const result = await classify(rows,child);
  if (result === 'skip' && rows.length === 1) {
    return {decisions:[{index:1,match:'unsure',reason:'AI 未能识别此条评论，已跳过',score:0,scenario:0,demand:''}]};
  }
  if (typeof result !== 'string') return {decisions:orderedDecisions(result,rows.length)};
  if (result !== 'split' || rows.length === 1) throw Error('AI_INVALID');
  return classifySplit(rows,classify);
}

export async function classifySplit(rows:Comment[], classify:Classify):Promise<Analysis> {
  if (rows.length<2 || rows.length>20) throw Error('AI_INVALID');
  const decisions:Decision[] = new Array(rows.length);
  // Serial processing keeps the single outstanding receipt invariant.
  for (const positions of splitComments(rows)) {
    const part = await classifyComments(positions.map(i=>rows[i]),classify,true);
    positions.forEach((i,j)=>{ decisions[i] = {...part.decisions[j],index:i+1}; });
  }
  return {decisions};
}
