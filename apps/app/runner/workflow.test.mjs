import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {executeWorkflow,parseWorkflow} from './workflow.mjs';
import {exampleInputs,exampleWorks,fixtureWorkflow} from './workflow-fixture.mjs';

const source = readFileSync(new URL('../../../docs/workflow/examples/douyin.keyword.json',import.meta.url),'utf8');
const plan = parseWorkflow(source);
const controls = (signal = new AbortController().signal) => ({
  signal,before:()=>{},event:()=>{},delay:async()=>{},halt:()=>{},usedMs:0,usedSteps:0,inspect:false,
});

test('validates bounded flows, branch outputs and lexical scopes',()=>{
  assert.equal(plan.nodes.size,24);
  for (const change of [
    (x)=>x.nodes[1].id='start',
    (x)=>x.edges.pop(),
    (x)=>x.nodes.find(n=>n.id==='batch').config.batchSize=21,
    (x)=>x.nodes.find(n=>n.id==='check').config.text={ref:'steps.generate.text'},
    (x)=>x.nodes.find(n=>n.id==='start').type='browser.evaluate',
    (x)=>x.edges.find(e=>e.source==='draft').target='save',
    (x)=>x.edges.find(e=>e.source==='quota'&&e.port==='more').target='works',
    (x)=>x.handlers.AI_UNKNOWN={action:'retry',maxRetries:1,delayMs:0,exhausted:'interrupt'},
  ]) {
    const changed=JSON.parse(source);
    change(changed);
    assert.throws(()=>parseWorkflow(JSON.stringify(changed)),/SCRIPT_INVALID/);
  }
  assert.throws(()=>parseWorkflow(source.replace('"schemaVersion": 1','"schemaVersion": 2, "schemaVersion": 1')),/SCRIPT_INVALID/);
});

test('walks multiple works and batches while saving original comments and building the correct drafts',async()=>{
  const changed=JSON.parse(source);
  changed.nodes.find(n=>n.id==='batch').config.batchSize=1;
  const works = [
    {id:'one',comments:[exampleWorks[0].comments[0],exampleWorks[0].comments[1]]},
    {id:'two',comments:[exampleWorks[0].comments[1],exampleWorks[0].comments[2]]},
  ];
  const trial=fixtureWorkflow(exampleInputs,works);
  assert.equal(await executeWorkflow(parseWorkflow(JSON.stringify(changed)),exampleInputs,trial.operations,controls()),'completed');
  assert.deepEqual(trial.leads.map(r=>r.id),['2','3']);
  assert.deepEqual(trial.drafts.map(r=>r.text),['之前接触过剪辑吗？','想了解线上课还是线下课？']);
});

test('fails closed on unknown AI output and stops while a node is waiting',async()=>{
  const failed=fixtureWorkflow(exampleInputs,exampleWorks,{error:'AI_UNKNOWN'});
  const errors=[];
  const tracking={...controls(),event:x=>errors.push(x)};
  await assert.rejects(executeWorkflow(plan,exampleInputs,failed.operations,tracking),/AI_UNKNOWN/);
  assert.equal(errors.at(-1).interrupted,true);
  assert.equal(failed.leads.length,1);
  assert.deepEqual(failed.drafts,[]);

  const runner=new AbortController();
  const blocked=fixtureWorkflow(exampleInputs,exampleWorks);
  let entered;
  const stage=new Promise(resolve=>entered=resolve);
  blocked.operations['ai.classify']=async()=>{
    entered();
    return new Promise(()=>{});
  };
  const result=executeWorkflow(plan,exampleInputs,blocked.operations,controls(runner.signal));
  await stage;
  runner.abort(Error('STOP'));
  await assert.rejects(result,/STOP/);
  assert.equal(blocked.leads.length,0);
  await assert.rejects(executeWorkflow(plan,exampleInputs,blocked.operations,{...controls(),usedSteps:200000}),/LIMIT_REACHED/);
  await assert.rejects(executeWorkflow(plan,exampleInputs,blocked.operations,{...controls(),usedMs:3600000}),/TIMEOUT/);
});
