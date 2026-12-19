import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {runAI} from './dist/workflow-ai.js';
import {request} from './dist/semantic.js';

const input={instruction:'never-store-this',target:'课程'};
const result={term:'培训'};
function scenario(t,replies,choices=[]) {
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec(`CREATE TABLE workflow_ai(job INTEGER,fingerprint TEXT,request_id TEXT,result TEXT,probe TEXT,PRIMARY KEY(job,fingerprint));
    CREATE TABLE jobs(id INTEGER,state TEXT,stage TEXT,ai_wait TEXT);
    INSERT INTO jobs VALUES(1,'running','',NULL)`);
  const calls=[], waits=[], events=[];
  const controller=new AbortController();
  const runtime={
    signal:controller.signal,timeout:98000,report:()=>{},check:async()=>{},
    sleep:async ms=>{
      if(ms!==500){waits.push(ms);return;}
      const event=JSON.parse(db.prepare('SELECT ai_wait FROM jobs').get().ai_wait);
      events.push(event);
      const decision=choices.shift();
      assert.ok(decision,'unexpected manual wait '+event.code);
      if(decision==='stop')return controller.abort(Error('STOP'));
      db.prepare("UPDATE jobs SET ai_wait=json_set(ai_wait,'$.decision',?)").run(decision);
    },
    send:async(path,body)=>{
      calls.push({path,body:JSON.parse(body)});
      assert.ok(replies.length,'unexpected dispatch '+path);
      const next=replies.shift();
      if(typeof next==='string')throw Error(next);
      return next;
    }
  };
  return {db,runtime,calls,waits,events,run:(op='search',data=input)=>runAI(db,'1',op,data,runtime)};
}
test('busy and connection refusal wait twice, then reuse a verified result',async t=>{
  const s=scenario(t,['AI_BUSY','AI_OFFLINE',result]);
  assert.deepEqual(await s.run(),result);
  assert.deepEqual(await s.run(),result);
  assert.deepEqual(s.waits,[5000,15000]);
  assert.equal(s.calls.length,3);
  assert.doesNotMatch(JSON.stringify(s.db.prepare('SELECT * FROM workflow_ai').all()),/never-store-this/);
});
test('manual resume after two waits keeps the same batch; model output gets just one automatic retry',async t=>{
  for(const [op,errors,waits] of [['analyze',['AI_BUSY','AI_BUSY','AI_BUSY'],[5000,15000]],['reply',['AI_OUTPUT','AI_OUTPUT'],[5000]],['search',['AI_QUOTA'],[]],['reply',['AI_AUTH'],[]]]){
    const s=scenario(t,[...errors,result],['check']);
    assert.deepEqual(await s.run(op),result);
    assert.deepEqual(s.waits,waits);
    assert.equal(s.events.length,1);
    assert.equal(s.events[0].allowNew,false);
    assert.ok(s.calls.every(c=>c.body.instruction===input.instruction));
  }
});
test('lost response and ordinary confirmation only read the original receipt',async t=>{
  const s=scenario(t,['AI_TRANSPORT','AI_PENDING','AI_MISSING',result],['check']);
  assert.deepEqual(await s.run(),result);
  assert.deepEqual(s.calls.map(c=>c.path),['search','receipt','receipt','receipt']);
  const probe=request('search',input,s.calls[0].body.requestId).probe;
  for(const c of s.calls.slice(1))assert.deepEqual(c.body,probe);
  assert.equal(s.events[0].allowNew,true);
});
test('even explicit consent rechecks first, only missing result permits another dispatch',async t=>{
  for(const late of [true,false]){
    const s=scenario(t,['AI_UNKNOWN','AI_MISSING','AI_MISSING',...(late?[]:['AI_MISSING']),result],['new']);
    assert.deepEqual(await s.run(),result);
    assert.equal(s.calls.filter(c=>c.path==='search').length,late?1:2);
    if(!late)assert.notEqual(s.calls[0].body.requestId,s.calls.at(-1).body.requestId);
  }
});
test('stop cleans wait and a resumed worker reconciles before using reordered input',async t=>{
  const s=scenario(t,['AI_TRANSPORT','AI_TRANSPORT','AI_MISSING',result,{term:'其他'}],['stop']);
  await assert.rejects(s.run(),/STOP/);
  assert.equal(s.db.prepare('SELECT ai_wait FROM jobs').get().ai_wait,null);
  s.runtime.signal=new AbortController().signal;
  assert.deepEqual(await s.run('search',{target:'other'}),{term:'其他'});
  assert.deepEqual(s.calls.map(c=>c.path),['search','receipt','receipt','receipt','search']);
  assert.deepEqual(await s.run(),result);
});
test('revocation while waiting prevents any further request',async t=>{
  const s=scenario(t,['AI_BUSY']);
  s.runtime.check=async()=>{if(s.waits.length)throw Error('LEASE_LOST')};
  await assert.rejects(s.run(),/LEASE_LOST/);
  assert.equal(s.calls.length,1);
});
test('legacy unresolved row with changed input cannot dispatch on normal confirmation',async t=>{
  const s=scenario(t,[],['check','stop']);
  s.db.exec("INSERT INTO workflow_ai VALUES(1,'prior','older-id',NULL,NULL)");
  await assert.rejects(s.run(),/STOP/);
  assert.equal(s.calls.length,0);
  assert.notEqual(s.events[0].event,s.events[1].event);
});

test('a receipt proving the provider connection was never made releases the pending request',async t=>{
  const s=scenario(t,['AI_TRANSPORT','AI_OFFLINE',result]);
  assert.deepEqual(await s.run(),result);
  assert.deepEqual(s.calls.map(c=>c.path),['search','receipt','search']);
});
