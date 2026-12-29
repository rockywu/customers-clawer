import { randomInt } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { AISettings } from './semantic.js';

type Candidate = { subject: string; id: string; text: string; item: string };
type Task = { channel: string; mode: string; ai?: AISettings };

export function dayKey(now: number) {
  return 'delivery-day:' + new Date(now + 8 * 3600000).toISOString().slice(0, 10);
}

export function deliveryLedger(
  db: DatabaseSync,
  job: string,
  platform: string,
  task: Task | null,
  manualStart: boolean,
  recheck: () => Promise<string>,
  account: string,
) {
  function validateDraft(text: string) {
    if (
      !task?.ai ||
      !['comment_reply', 'private_message'].includes(task.channel) ||
      task.mode === 'live' ||
      !text.trim() ||
      Array.from(text).length > 100 ||
      /[\r\n\0]/.test(text) ||
      task.ai.forbidden
        .split(/[,，、\n]/)
        .some((w) => w.trim() && text.toLowerCase().includes(w.trim().toLowerCase()))
    )
      throw Error('REPLY_BLOCKED');
  }
  async function draft(c: Candidate, text: string) {
    validateDraft(text);
    await recheck();
    if (
      !db
        .prepare(
          `UPDATE leads SET detail=json_set(detail,'$.draft',?,'$.channel',?,'$.delivery','draft'), workflow_pending=0
      WHERE job=? AND subject=? AND comment_id=? AND comment=? AND json_extract(detail,'$.delivery') IS NULL
        AND (?=0 OR length(json_extract(detail,'$.scenario'))>0)`,
        )
        .run(text, task!.channel, job, c.subject, c.id, c.text, task!.ai!.strict ? 1 : 0).changes
    )
      throw Error('INVALID_JOB');
  }
  async function blockDraft(c: Candidate) {
    if (!task?.ai || task.ai.send || task.channel === 'manual') throw Error('INVALID_JOB');
    await recheck();
    const result = db.prepare(`UPDATE leads SET workflow_pending=0,detail=json_set(detail,'$.delivery','blocked')
      WHERE job=? AND subject=? AND comment_id=? AND comment=? AND json_extract(detail,'$.contentId')=?
      AND workflow_pending=1 AND json_extract(detail,'$.delivery') IS NULL`)
      .run(job,c.subject,c.id,c.text,c.item);
    if (!result.changes) throw Error('INVALID_JOB');
  }
  function budget(owner: string, now: number) {
    const daily = dayKey(now);
    if (task?.channel !== 'comment_reply' && task?.channel !== 'private_message') throw Error('INVALID_JOB');
    const action = task.channel === 'comment_reply' ? 'comment' : 'message';
    const policy = db.prepare(`SELECT server_id,paused,comment,message,interval_min,interval_max
      FROM platform_account_policies WHERE account_id=?`).get(account);
    if (!policy) throw Error('ACCOUNT_POLICY_MISSING');
    if (policy.paused) throw Error('ACCOUNT_PAUSED');
    const actionDaily = `${daily}:${policy.server_id}:${action}`;
    const next = `delivery-next:${policy.server_id}`;
    const read = db.prepare('SELECT value FROM workspace_meta WHERE key=?');
    const counter = (key: string) => {
      const value = Number(read.get(key)?.value ?? 0);
      if (!Number.isSafeInteger(value) || value < 0) throw Error('INVALID_JOB');
      return value;
    };
    const used = counter(daily);
    const actionUsed = counter(actionDaily);
    if (actionUsed >= Number(policy[action])) throw Error('DELIVERY_ACCOUNT_LIMIT');
    if (used >= 50) throw Error('DELIVERY_DAILY_LIMIT');
    const legacyNext = counter(`delivery-next:${platform}:${owner}`);
    return { daily, actionDaily, next, used, actionUsed, wait: Math.max(0, Math.max(counter(next), legacyNext) - now),
      intervalMin: Number(policy.interval_min), intervalMax: Number(policy.interval_max) };
  }
  function remainingDelay(owner: string) {
    return budget(owner, Date.now()).wait;
  }
  // Reserving and marking unknown is atomic. A crash or an ambiguous platform
  // receipt never permits a duplicate send, even from a different task.
  async function reserve(c: Candidate, text: string) {
    if (!task?.ai?.send || !manualStart) throw Error('INVALID_JOB');
    validateDraft(text);
    const owner = await recheck();
    db.exec('BEGIN IMMEDIATE');
    try {
      if (
        !db
          .prepare(
            'INSERT INTO deliveries(platform,owner,subject,job) VALUES(?,?,?,?) ON CONFLICT DO NOTHING',
          )
          .run(platform, owner, c.subject, job).changes
      )
        throw Error('DELIVERY_DUPLICATE');
      if (
        !db
          .prepare(
            `UPDATE leads SET detail=json_set(detail,'$.delivery','unknown')
        WHERE job=? AND subject=? AND comment_id=? AND comment=? AND json_extract(detail,'$.contentId')=?
        AND json_extract(detail,'$.delivery')='draft' AND json_extract(detail,'$.draft')=? AND json_extract(detail,'$.channel')=?`,
          )
          .run(job, c.subject, c.id, c.text, c.item, text, task.channel).changes
      )
        throw Error('INVALID_JOB');
      const now = Date.now();
      const { daily, actionDaily, next, used, actionUsed, wait, intervalMin, intervalMax } = budget(owner, now);
      // Never hold a database transaction or an already prepared page action
      // open while waiting. The caller waits before locating the recipient.
      if (wait) throw Error('DELIVERY_INTERVAL');
      const store = db.prepare(`INSERT INTO workspace_meta(key,value) VALUES(?,?)
        ON CONFLICT(key) DO UPDATE SET value=excluded.value`);
      store.run(daily, String(used + 1));
      store.run(actionDaily, String(actionUsed + 1));
      store.run(next, String(now + randomInt(intervalMin * 1000, intervalMax * 1000 + 1)));
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }
  function verify(c: Candidate, id: string) {
    if (
      !task?.ai?.send ||
      !manualStart ||
      !id?.trim() ||
      id.length > 256 ||
      !db
        .prepare(
          `UPDATE leads SET detail=json_set(detail,'$.delivery','verified','$.receipt',?)
      WHERE job=? AND subject=? AND comment_id=? AND json_extract(detail,'$.delivery')='unknown'`,
        )
        .run(id, job, c.subject, c.id).changes
    )
      throw Error('PLATFORM_SEND_RESULT_UNKNOWN');
  }
  return { draft, blockDraft, reserve, verify, remainingDelay };
}
