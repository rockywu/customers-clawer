import {createHash, randomUUID} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import {infer} from './semantic.js';

export function workflowAI(db: DatabaseSync, job: string, signal: AbortSignal) {
  const find = db.prepare('SELECT request_id,result FROM workflow_ai WHERE job=? AND fingerprint=?');
  return async (op: Parameters<typeof infer>[0], input: object) => {
    signal.throwIfAborted();
    const marker = createHash('sha256').update(JSON.stringify([op,input])).digest('hex');
    const known = find.get(job,marker);
    if (known) {
      if (typeof known.result !== 'string') throw Error('AI_UNKNOWN');
      return JSON.parse(known.result);
    }
    // If a worker died after dispatch, even a differently ordered batch must
    // wait for reconciliation before issuing another paid request.
    if (db.prepare('SELECT 1 FROM workflow_ai WHERE job=? AND result IS NULL').get(job))
      throw Error('AI_UNKNOWN');
    const requestId = randomUUID();
    db.prepare('INSERT INTO workflow_ai(job,fingerprint,request_id) VALUES(?,?,?)').run(job,marker,requestId);
    const result = await infer(op,input,signal,requestId);
    signal.throwIfAborted();
    const structure = JSON.stringify(result);
    if (!structure || Buffer.byteLength(structure) > 128*1024) throw Error('AI_INVALID');
    db.prepare('UPDATE workflow_ai SET result=? WHERE job=? AND fingerprint=?').run(structure,job,marker);
    return result;
  };
}
