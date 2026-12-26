// Offline acceptance check for a stopped keyword job. Never launch a worker.
import { DatabaseSync } from 'node:sqlite';
import { SearchProgress } from './dist/search-progress.js';

const [path, number] = process.argv.slice(2);
const job = Number(number);
if (!path || !Number.isSafeInteger(job) || job <= 0) {
  throw Error('用法：node runner/check-search-cache.mjs <collection.sqlite 路径> <任务编号>');
}

function inspect(db) {
  db.exec('BEGIN');
  const row = db.prepare(`SELECT platform,root_job,config,state,reads,search_cache,search_progress,video_ids
    FROM jobs WHERE id=? AND deleted_at IS NULL AND worker_exited=1`).get(job);
  if (!row || !['failed','stopped'].includes(row.state) || !row.search_progress || !row.search_cache) {
    throw Error('需要已确认退出、未删除且仍保留搜索断点的中断或停止任务');
  }
  const config = JSON.parse(row.config);
  if (config.mode !== 'keyword') throw Error('仅检查关键词任务');
  const terms = config.searchTerms?.length ? config.searchTerms : [config.source];
  const progress = new SearchProgress(terms, row.search_progress, row.search_cache,
    () => { throw Error('检查中不允许写入'); });
  const {videos, partial = []} = JSON.parse(row.search_cache);
  const observed = row.video_ids === null ? null : new Set(JSON.parse(row.video_ids));
  const done = videos.filter(([,v]) => v.reason);
  const unfinished = videos.filter(([,v]) => !v.reason);
  const crossTerm = videos.filter(([,v]) => v.seenBy & (v.seenBy - 1));
  const byId = new Map(videos);
  const visits = new Set(partial.map(v => v.id));
  const leads = db.prepare('SELECT count(*) AS n, count(DISTINCT subject) AS customers FROM leads WHERE job=?').get(job);
  const errors = [];
  if (progress.reads !== row.reads) errors.push('任务已读数与断点不一致');
  if (byId.size !== videos.length) errors.push('缓存中作品编号重复');
  if (visits.size !== partial.length || visits.size !== unfinished.length ||
      unfinished.some(([id]) => !visits.has(id))) errors.push('未完成作品与断点不一致');
  for (const v of partial) {
    const work = byId.get(v.id);
    const comments = new Set(v.comments);
    if (comments.size !== v.comments.length) errors.push('断点中评论重复');
    if (new Set(v.eligible).size !== v.eligible.length || v.eligible.some(id => !comments.has(id)))
      errors.push('断点中可送审评论重复或不属于当前作品');
    // An edited comment may have multiple valid decision keys. Do not
    // infer the number of pending decisions from eligible minus analyzed.
    if (new Set(v.decisions.map(([key]) => key)).size !== v.decisions.length)
      errors.push('断点中 AI 判断键重复');
    if (work && (work.reads !== v.comments.length || work.eligible !== v.eligible.length ||
        work.analyzed !== v.decisions.length)) errors.push('断点与作品计数不一致');
  }
  const skipped = done.filter(([id]) => progress.skip(id)).length;
  if (skipped !== done.length) errors.push('已完成作品未跳过');
  if (unfinished.some(([id]) => progress.skip(id))) errors.push('未完成作品被跳过');
  if (leads.n !== leads.customers) errors.push('客户身份重复或缺失');
  // skip() updates the in-memory counters. Report the original persisted totals.
  const saved = JSON.parse(row.search_progress);
  // Old tasks and replacement jobs can contain historical IDs with no click
  // evidence. Restrict this assertion to the instrumented Douyin entry.
  const navigation=saved.verifiedLists!==undefined && row.platform==='douyin';
  if (navigation && !saved.partialHistory && !row.root_job) {
    if (done.some(([id,v])=>!observed?.has(id) || !v.confirmed || !v.observed))
      errors.push('已完成作品缺少页面或评论归属核验');
    if (videos.some(([,v])=>(v.observed ?? 0)>(v.confirmed ?? 0) || (v.confirmed ?? 0)>v.opens))
      errors.push('作品核验次数超出打开次数');
    if (videos.reduce((sum,[,v])=>sum+v.reads,0)!==row.reads)
      errors.push('各作品已读之和与全任务不一致');
  }
  console.log(JSON.stringify({
    job, order:progress.state.order.map(i=>i+1), suggestReview:progress.state.suggestReview,
    orderReason:saved.orderReason || null, lastStartedRound:Math.max(...saved.terms.map(t => t.turns)),
    reads:row.reads, completed:done.length, skippedOnReload:skipped,
    unfinished:unfinished.length, observed:observed?.size ?? null,
    completedAndObserved:observed ? done.filter(([id]) => observed.has(id)).length : null,
    verifiedLists:saved.verifiedLists ?? null, returns:saved.returns ?? null,
    postOpenSkips:saved.postOpenSkips ?? null,
    verifiedOpens:navigation ? videos.reduce((sum,[,v])=>sum+(v.confirmed ?? 0),0) : null,
    verifiedObservations:saved.verifiedLists===undefined ? null : videos.reduce((sum,[,v])=>sum+(v.observed ?? 0),0),
    filters:saved.filters ?? null, recoveries:saved.recoveries ?? null,
    crossTerm:crossTerm.length,
    crossTermSingleAttempt:crossTerm.every(([,v]) => Number.isSafeInteger(v.opens))
      ? crossTerm.filter(([,v]) => v.opens === 1).length : null,
    checkpoints:partial.map(v => ({
      reads:v.comments.length, eligible:v.eligible.length, decisions:v.decisions.length,
    })),
    repeatedAttempts:videos.every(([,v]) => Number.isSafeInteger(v.opens))
      ? videos.filter(([,v]) => v.opens > 1).length : null,
    leads:leads.n, customers:leads.customers,
    terms:saved.terms.map(({turns,videos,duplicates,reads,eligible,analyzed,matches,saved,ms}) =>
      ({turns,videos,duplicates,reads,eligible,analyzed,matches,saved,ms})), errors,
  }, null, 2));
  if (errors.length) process.exitCode = 1;
}

let db;
try {
  db = new DatabaseSync(path, {readOnly:true});
  inspect(db);
} catch (error) {
  // JSON parser errors can contain fragments of user data.
  console.error(error instanceof SyntaxError ? '任务记录格式错误' : error.message);
  process.exitCode = 1;
} finally {
  db?.close();
}
