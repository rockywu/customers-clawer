import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {executeWorkflow, parseWorkflow} from './workflow.mjs';

const read = name => readFileSync(new URL('../../../docs/workflow/examples/'+name, import.meta.url), 'utf8');
const source = read('抖音关键词获客V2.json');

test('保留第一版，第二版在一次账号核验后只提交一次搜索', () => {
  assert.equal(parseWorkflow(read('douyin.keyword.json')).engine, 1);
  const {engine,doc,nodes} = parseWorkflow(source);
  assert.equal(engine, 2);
  assert.deepEqual(doc.nodes.filter(n=>['account.verify','search.preflight','search.submit'].includes(n.type))
    .map(n=>n.type), ['account.verify','search.submit']);
  for (const input of ['providedTerm','generatedTerm'])
    assert.equal(nodes.get(input).exits.get('ok').target, 'verification');
  assert.equal(nodes.get('verification').type, 'verification.wait');
  assert.equal(nodes.get('verification').config.maxWaitMs, 300000);
  assert.equal(nodes.get('verification').exits.get('ok').target, 'search');
  assert.equal(nodes.get('search').config.beforeInputMs, 1000);
  assert.equal(nodes.get('search').config.beforeVideoMs, 1500);
  assert.equal(nodes.get('search').exits.get('ok').target, 'works');
  assert.equal(nodes.get('semantic').exits.get('false').target, 'local');
  assert.equal(nodes.get('semantic').exits.get('true').target, 'identify');
});

test('线索数达标后只允许按已确认的渠道执行，旧引擎和错误连线拒绝加载', () => {
  const {nodes} = parseWorkflow(source);
  assert.equal(nodes.get('quota').exits.get('reached').target, 'dispatch');
  for (const [port,target] of [['draft','done'],['comment','comment'],['message','message']])
    assert.equal(nodes.get('dispatch').exits.get(port).target, target);
  for (const change of [
    doc=>doc.nodes.find(n=>n.id==='verification').config.maxWaitMs=0,
    doc=>doc.nodes.find(n=>n.id==='verification').config.maxWaitMs=600001,
    doc=>doc.nodes.find(n=>n.id==='verification').config.autoResume=true,
    doc=>doc.nodes.find(n=>n.id==='verification').timeoutMs=10000,
    doc=>doc.edges.find(e=>e.source==='providedTerm').target='search',
    doc=>doc.nodes.find(n=>n.id==='search').config.beforeInputMs=0,
    doc=>doc.nodes.find(n=>n.id==='search').config.beforeVideoMs=5001,
    doc=>doc.minEngineVersion='1.0.0',
    doc=>doc.edges.find(e=>e.source==='quota' && e.port==='reached').target='comment',
    doc=>doc.edges.find(e=>e.source==='dispatch' && e.port==='comment').target='message',
    doc=>doc.nodes.find(n=>n.id==='message').config.text='arbitrary',
    doc=>doc.nodes.find(n=>n.id==='comment').timeoutMs=1000,
    doc=>doc.nodes.find(n=>n.id==='message').onError={default:{action:'retry'}},
  ]) {
    const doc=JSON.parse(source);
    change(doc);
    assert.throws(()=>parseWorkflow(JSON.stringify(doc)), /SCRIPT_INVALID/);
  }
});

test('指定搜索词也必须提供 AI 筛选条件，旧版和新版均在执行前拒绝空描述', async () => {
  for (const plan of [parseWorkflow(read('douyin.keyword.json')), parseWorkflow(source)]) {
    for (const ai of [null, undefined, {target: '  ', send: false}]) {
      await assert.rejects(executeWorkflow(plan, {keyword:'装修', targetCount:1, channel:'manual', ai},
        {}, {signal:AbortSignal.timeout(1000)}), /SCRIPT_INVALID.*inputs/);
    }
  }
});
