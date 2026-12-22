import {test} from 'node:test';
import assert from 'node:assert/strict';
import {retryPlan} from './dist/workflow-ai.js';
import {splitComments,outputAction} from './dist/analysis-recovery.js';

test('首批失败只重试一次，子批失败继续拆分，单条再次失败才跳过',()=>{
  for (let size=2;size<=20;size++) {
    assert.equal(outputAction(size,false,1,0),'retry');
    assert.equal(outputAction(size,false,2,0),'split');
    assert.equal(outputAction(size,true,1,0),'split');
  }
  for (const child of [true,false]) {
    assert.equal(outputAction(1,child,1,0),'retry');
    assert.equal(outputAction(1,child,2,0),'skip');
    assert.equal(outputAction(1,child,2,1),'skip');
    assert.equal(outputAction(1,child,2,2),'cooldown');
    assert.equal(outputAction(1,child,3,2),'ask');
  }
});

test('交错出现的同一客户保留上下文和原始位置',()=>{
  const rows=[1,2,1,3,4,2,4].map(candidate=>({candidate}));
  assert.deepEqual(splitComments(rows),[[0,1,2,5],[3,4,6]]);
});

test('不同批量、客户数和单一客户连评都能递归拆完，每条只到达一个叶子',()=>{
  const indices=rows=>{
    if (rows.length===1) return [rows[0].pos];
    const halves=splitComments(rows);
    assert.ok(halves.every(part=>part.length && part.length<rows.length));
    return halves.flatMap(part=>indices(part.map(i=>rows[i])));
  };
  for (let size=2;size<=20;size++) for (let people=1;people<=size;people++) {
    const rows=Array.from({length:size},(_,pos)=>({pos,candidate:pos%people+1}));
    assert.deepEqual(indices(rows).sort((a,b)=>a-b),rows.map(r=>r.pos));
  }
});

test('网络中断、未决或缺失只核对回执，核对时遇到鉴权或限流不释放原请求',()=>{
  for (const code of ['AI_TRANSPORT','AI_PENDING','AI_MISSING','AI_UNKNOWN','AI_BUSY','AI_AUTH']) {
    assert.equal(retryPlan(code,false,true,0).decided,false);
  }
  for (const code of ['AI_MISSING','AI_UNKNOWN']) {
    assert.equal(retryPlan(code,true,true,0).decided,false);
    assert.equal(retryPlan(code,false,true,2).delayMs,undefined);
    assert.equal(retryPlan(code,false,true,2).unknown,true);
  }
  assert.equal(retryPlan('AI_PENDING',false,true,5).unknown,false);
});

test('识别遇到明确限流或未建连时有界重试，余额和鉴权错误不自动重试',()=>{
  for (const code of ['AI_BUSY','AI_OFFLINE']) {
    assert.equal(retryPlan(code,true,true,0).decided,true);
    assert.deepEqual([0,1,2,3,4,5].map(i=>retryPlan(code,true,true,i).delayMs),[2000,5000,10000,20000,30000,undefined]);
  }
  for (const code of ['AI_QUOTA','AI_AUTH','AI_CONFLICT','AI_INVALID']) {
    assert.equal(retryPlan(code,true,true,0).delayMs,undefined);
  }
});
