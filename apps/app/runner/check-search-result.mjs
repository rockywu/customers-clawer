// Read-only R4/D3/D5 check. A successful job no longer has a video cache.
import { DatabaseSync } from 'node:sqlite';

function inspect(db, job) {
  db.exec('BEGIN');
  const row = db.prepare(`SELECT config,verified,state,reads,search_progress,video_ids,comment_days,
    comment_regions,exit_sync,exit_clean,search_cache IS NULL AS cacheCleared,
    schedule_id,account_id,created,workflow_revision
    FROM jobs WHERE id=? AND deleted_at IS NULL AND worker_exited=1`).get(job);
  if (!row || !['done','failed','stopped'].includes(row.state) || !row.config)
    throw Error('请指定已退出且未删除的获客任务');
  const config = JSON.parse(row.config);
  if (config.mode !== 'keyword' || config.channel !== 'manual' || config.ai?.send !== false)
    throw Error('仅检查只保存客户、不发送的 AI 关键词任务');
  const terms = config.searchTerms?.length ? config.searchTerms : [config.source];
  const ids = JSON.parse(row.video_ids);
  const observed = ids && new Set(ids);
  const regions = JSON.parse(row.comment_regions || '[]');
  const progress = JSON.parse(row.search_progress);
  const leads = db.prepare(`SELECT subject,comment_id,published,detail,archive,workflow_pending
    FROM leads WHERE job=?`).all(job);
  const deliveries = db.prepare('SELECT count(*) AS n FROM deliveries WHERE job=?').get(job).n;
  const customers = new Set();
  const perTerm = terms.map(() => 0);
  let archived = 0, pending = 0, verifiedSources = 0;
  const errors = new Set();
  let schedule = null;
  if (row.schedule_id) {
    // Rule deletion keeps the original run history. Never infer the result
    // from "started", which records dispatch, not the worker's final state.
    const slots = db.prepare('SELECT schedule_id,account_id,planned_at FROM schedule_runs WHERE job=?').all(job);
    const slot = slots[0];
    if (slots.length!==1 || slot.schedule_id!==row.schedule_id || slot.account_id!==row.account_id)
      errors.add('定时任务与执行时段或账号不一致');
    else {
      const at = Math.abs(slot.planned_at);
      const runs = db.prepare('SELECT job FROM schedule_runs WHERE schedule_id=? AND account_id=? AND planned_at=?')
        .all(row.schedule_id,row.account_id,slot.planned_at);
      if (runs.length!==1 || runs[0].job!==job) errors.add('定时执行时段重复');
      schedule = {automatic:slot.planned_at>0,delaySeconds:row.created-at,records:runs.length};
      if (schedule.automatic && schedule.delaySeconds<0) errors.add('定时任务早于计划时间启动');
    }
  }
  for (const lead of leads) {
    if (lead.subject?.trim()) customers.add(lead.subject);
    if (lead.archive === -1) archived++;
    if (lead.workflow_pending) pending++;
    const detail = JSON.parse(lead.detail || '{}');
    const index = terms.indexOf(detail.searchTerm);
    if (index >= 0) perTerm[index]++;
    if (index >= 0 && lead.comment_id && observed?.has(detail.contentId)) verifiedSources++;
    if (regions.length && !regions.includes(detail.commentRegion)) errors.add('线索地区不在筛选范围内');
    if (row.comment_days) {
      const age = detail.observed - Date.parse(lead.published);
      if (!Number.isFinite(age) || age < 0 || age > row.comment_days * 86400000)
        errors.add('线索评论时间不明或超出保存时的筛选范围');
    }
  }
  if (customers.size !== leads.length) errors.add('客户身份重复或缺失');
  if (leads.length > config.target) errors.add('保存人数超过目标');
  if (archived !== leads.length || pending) errors.add('仍有未归档线索或待处理草稿');
  if (deliveries) errors.add('只保存任务存在发送记录');
  if (observed && observed.size !== ids.length) errors.add('采集作品编号重复');
  if (verifiedSources !== leads.length) errors.add('线索缺少原词、作品或评论归属证据');
  if (row.exit_sync === 'pending') errors.add('服务端尚未确认结束');
  if (progress) {
    const reads = progress.terms.reduce((n,t) => n + t.reads, progress.previousReads ?? 0);
    if (reads !== row.reads) errors.add('搜索词累计已读与任务不一致');
    if (progress.terms.length !== terms.length || progress.terms.some((t,i) =>
        t.term !== terms[i] || (!progress.partialHistory && t.saved !== perTerm[i])))
      errors.add('搜索词或分词入库数不一致');
  }
  if (row.state === 'done') {
    if (!row.verified || customers.size !== config.target) errors.add('未核验账号或未达到目标');
    if (!row.cacheCleared) errors.add('成功后仍保留搜索缓存');
    if ((row.exit_sync !== null || progress?.verifiedLists !== undefined) &&
        (!row.exit_clean || row.exit_sync !== 'completed'))
      errors.add('尚未确认正常退出及服务端完成回执');
  } else if (row.exit_sync === 'completed') errors.add('本机与服务端完成状态不一致');
  console.log(JSON.stringify({
    job, schedule, workflow:row.workflow_revision, state:row.state, exitSync:row.exit_sync, clean:row.exit_clean, reads:row.reads,
    target:config.target, leads:leads.length, customers:customers.size, archived, pending, deliveries,
    observed:observed?.size ?? null, verifiedSources:observed ? verifiedSources : null, perTerm,
    cacheCleared:!!row.cacheCleared, filters:progress?.filters ?? null,
    terms:progress?.terms.map(({turns,videos,duplicates,reads,eligible,analyzed,matches,saved}) =>
      ({turns,videos,duplicates,reads,eligible,analyzed,matches,saved})) ?? null,
    errors:[...errors],
  }));
  if (errors.size) process.exitCode = 1;
}

const [path, number] = process.argv.slice(2);
const job = Number(number);
let db;
try {
  if (!path || !Number.isSafeInteger(job) || job <= 0)
    throw Error('用法：node runner/check-search-result.mjs <collection.sqlite 路径> <任务编号>');
  db = new DatabaseSync(path, {readOnly:true});
  inspect(db, job);
} catch (error) {
  console.error(error instanceof SyntaxError ? '任务记录格式错误' : error.message);
  process.exitCode = 1;
} finally {
  db?.close();
}
