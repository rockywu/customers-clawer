import {createHash, randomUUID} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import {setTimeout as delay} from 'node:timers/promises';
import {classifyComments, outputAction, type Comment, type Recovery} from './analysis-recovery.js';
import {post, request, type Operation, type Probe} from './semantic.js';

export const aiErrors: Record<string,string> = {
  AI_OFFLINE:'无法连接 AI 服务，请检查网络和本机服务',
  AI_BUSY:'AI 服务繁忙或限流',
  AI_AUTH:'AI 服务鉴权失败，请检查访问令牌和模型密钥',
  AI_QUOTA:'模型额度不足，请先检查余额',
  AI_PROVIDER:'模型服务拒绝了请求，请检查模型配置',
  AI_OUTPUT:'模型输出格式错误或内容不完整',
  AI_UNKNOWN:'模型调用结果未确认',
  AI_TRANSPORT:'连接中断，正在核对原请求',
  AI_PENDING:'原请求仍在处理',
  AI_MISSING:'未找到原请求回执，可能已过期或服务已重启',
  AI_INVALID:'AI 输入无效，请检查任务配置',
  AI_CONFLICT:'AI 请求标识与原输入不一致',
  AI_WAIT_TIMEOUT:'等待 AI 服务超时，已释放本轮任务',
};
// Receipt lookups must not turn a network error into a second paid request.
export function retryPlan(code:string, fresh:boolean, batch:boolean, attempts:number) {
  const decided = ['AI_OUTPUT','AI_PROVIDER','AI_QUOTA','AI_OFFLINE'].includes(code) ||
    (fresh && ['AI_AUTH','AI_BUSY','AI_INVALID'].includes(code));
  const unknown = code==='AI_MISSING' || code==='AI_UNKNOWN';
  const transient = unknown || ['AI_BUSY','AI_OFFLINE','AI_TRANSPORT','AI_PENDING'].includes(code);
  const backoff = batch ? [2000,5000,10000,20000,30000] : [5000,15000];
  const delayMs = transient && (!unknown || attempts<2) ? backoff[attempts] : undefined;
  return {decided,unknown,delayMs};
}

const steps = {search:'生成搜索词', analyze:'识别客户', reply:'生成回复'};
type Pending = {fingerprint:string;request_id:string;probe:string|null};
type Runtime = {
  signal:AbortSignal;
  check:()=>Promise<void>;
  report:(stage:string)=>void;
  timeout:number;
  recovery:Recovery;
  send?:typeof post;
  sleep?:(ms:number)=>Promise<void>;
};

// Keep only operation metadata in the checkpoint. The prompt, downloaded
// instruction and unselected comments never enter the task database.
export async function runAI(db:DatabaseSync, job:string, op:Operation, input:object, runtime:Runtime) {
  const batch = input as {version?:number;comments?:Comment[]};
  if (op==='analyze' && batch.version===4) {
    if (!batch.comments) throw Error('AI_INVALID');
    return classifyComments(batch.comments, (comments,child) =>
      runRequest(db,job,op,child ? {...input,comments} : input,runtime,{size:comments.length,child}));
  }
  return runRequest(db,job,op,input,runtime);
}

async function runRequest(db:DatabaseSync, job:string, op:Operation, input:object, runtime:Runtime,
    batch?:{size:number;child:boolean}) {
  const {signal,check,report,timeout,send=post,sleep=ms=>delay(ms,undefined,{signal})}=runtime;
  const marker = createHash('sha256').update(JSON.stringify([op,input])).digest('hex');
  const find = db.prepare('SELECT result FROM workflow_ai WHERE job=? AND fingerprint=?');
  const pending = db.prepare('SELECT fingerprint,request_id,probe FROM workflow_ai WHERE job=? AND result IS NULL LIMIT 1');
  const clear = db.prepare('DELETE FROM workflow_ai WHERE job=? AND request_id=? AND result IS NULL');
  let waits = 0, formats = 0;
  const recovery = batch && runtime.recovery;
  let transientAttempts = 0;
  let consent: string | undefined;
  async function ask(code:string, allowNew:boolean, receiptOnly:boolean) {
    const waitUntil = performance.now()+300000;
    const event = randomUUID();
    const expiresAt = Date.now()+Math.max(0,Math.floor(waitUntil-performance.now()));
    const info = JSON.stringify({event,op:steps[op],code,reason:aiErrors[code],waits,allowNew,receiptOnly,expiresAt});
    if (!db.prepare("UPDATE jobs SET ai_wait=?,stage='等待 AI 服务' WHERE id=? AND state='running'").run(info,job).changes)
      throw Error('STOP');
    try {
      for (;;) {
        if (performance.now() >= waitUntil) throw Error('AI_WAIT_TIMEOUT');
        await sleep(500);
        signal.throwIfAborted();
        const row = db.prepare("SELECT json_extract(ai_wait,'$.decision') AS choice FROM jobs WHERE id=? AND state='running' AND json_extract(ai_wait,'$.event')=?").get(job,event);
        if (!row) throw Error('STOP');
        if (row.choice==='check' || (allowNew && row.choice==='new')) return row.choice;
      }
    } finally {
      db.prepare("UPDATE jobs SET ai_wait=NULL WHERE id=? AND json_extract(ai_wait,'$.event')=?").run(job,event);
    }
  }
  for (;;) {
    await check();
    signal.throwIfAborted();
    const cached = find.get(job,marker);
    if (typeof cached?.result==='string') {
      const value = JSON.parse(cached.result);
      if (recovery && Array.isArray(value?.decisions)) recovery.consecutiveSkips=0;
      return value;
    }
    const previous = pending.get(job) as Pending|undefined;
    const fresh = !previous && request(op,input);
    const fingerprint = previous?.fingerprint ?? marker;
    const probe:Probe|undefined = fresh ? fresh.probe : previous?.probe ? JSON.parse(previous.probe) :
      fingerprint===marker ? request(op,input,previous?.request_id).probe : undefined;
    const id = previous?.request_id ?? probe!.requestId;
    report(previous ? '正在核对 AI 回执' : batch?.child ? '正在分批识别客户 · '+batch.size+' 条' : '正在'+steps[op]);
    if (fresh) db.prepare('INSERT INTO workflow_ai(job,fingerprint,request_id,probe) VALUES(?,?,?,?)')
      .run(job,marker,id,JSON.stringify(probe));
    let result;
    try {
      if (!probe) throw Error('AI_MISSING');
      result = fresh ? await send(op,fresh.body,signal,timeout) :
        await send('receipt',JSON.stringify(probe),signal,Math.min(timeout,5000));
    } catch (error) {
      signal.throwIfAborted();
      const code = error instanceof Error ? error.message : '';
      if (!Object.hasOwn(aiErrors,code)) throw error;
      // A failed probe says nothing about the original dispatch. Only a
      // definitive result or a rejection before inference releases its slot.
      const {decided,unknown,delayMs} = retryPlan(code,!!fresh,!!batch,transientAttempts);
      if (code==='AI_OUTPUT' && recovery && batch && fingerprint===marker) {
        // The service definitively rejected the response. Never apply this
        // path to a lost receipt or to a different batch found on resume.
        const action = outputAction(batch.size,batch.child,++formats,recovery.consecutiveSkips);
        if (action==='retry' || action==='cooldown') {
          if (!clear.run(job,id).changes) throw Error('STOP');
          waits++;
          report(action==='retry' ? 'AI 结果不完整，正在自动重试' : '多条评论连续识别失败，15 秒后自动重试');
          await sleep(action==='retry' ? 1000 : 15000);
          continue;
        }
        if (action==='split' || action==='skip') {
          // Retain a local control marker, not an invented provider result.
          // A resumed job follows the same split and reuses successful children.
          if (!db.prepare('UPDATE workflow_ai SET result=? WHERE job=? AND fingerprint=? AND request_id=? AND result IS NULL')
            .run(JSON.stringify(action),job,marker,id).changes) throw Error('STOP');
          if (action==='skip') recovery.consecutiveSkips++;
          recovery.record(action);
          report(action==='split' ? 'AI 结果不完整，正在拆分评论' : '已跳过 1 条无法识别的评论，继续采集');
          return action;
        }
      }
      if (decided && !clear.run(job,id).changes) throw Error('STOP');
      if (code==='AI_OUTPUT' && fingerprint!==marker) { consent=undefined; continue; }
      if (code==='AI_INVALID' || code==='AI_CONFLICT') throw error;
      if (consent===id && unknown) {
        db.prepare("UPDATE workflow_ai SET fingerprint='unresolved:'||request_id,result='null' WHERE job=? AND request_id=? AND result IS NULL").run(job,id);
        consent=undefined;
        continue;
      }
      consent=undefined;
      const retryOutput = code==='AI_OUTPUT' && !recovery && ++formats===1;
      const ms = retryOutput ? 5000 : delayMs;
      if (ms !== undefined) {
        if (!retryOutput) transientAttempts++;
        waits++;
        report(aiErrors[code]+' · '+ms/1000+' 秒后'+(decided?'重试':'核对回执'));
        await sleep(ms);
      } else {
        const choice = await ask(code,unknown,!decided);
        if (choice==='new') consent=id;
        transientAttempts=0;
      }
      continue;
    }
    signal.throwIfAborted();
    const structure = JSON.stringify(result);
    if (!structure || Buffer.byteLength(structure)>128*1024) throw Error('AI_INVALID');
    if (!db.prepare('UPDATE workflow_ai SET result=? WHERE job=? AND fingerprint=? AND request_id=? AND result IS NULL')
      .run(structure,job,fingerprint,id).changes) throw Error('STOP');
    if (fingerprint===marker) {
      if (recovery) recovery.consecutiveSkips=0;
      return result;
    }
    // On resume the platform can re-order batches. Never apply a prior
    // decision to different input; retain it under its original fingerprint.
  }
}
