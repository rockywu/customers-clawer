import type { DatabaseSync } from 'node:sqlite';
import type { AISettings } from './semantic.js';

type Candidate = { subject: string; id: string; text: string; item: string };
type Task = { channel: string; mode: string; ai?: AISettings };

export function deliveryLedger(
  db: DatabaseSync,
  job: string,
  platform: string,
  task: Task | null,
  manualStart: boolean,
  recheck: () => Promise<string>,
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
  return { draft, blockDraft, reserve, verify };
}
