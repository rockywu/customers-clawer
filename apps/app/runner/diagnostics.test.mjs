import assert from 'node:assert/strict';
import test from 'node:test';
import {JobTrace} from './dist/diagnostics.js';

test('record evidence without retaining arbitrary page data, stack, or code', () => {
  const trace = new JobTrace();
  trace.stage('已核验账号');
  trace.stage('正在搜索');
  trace.stage('正在搜索');
  trace.detection('text', 'document-verification-text-prefix');
  const error = Error('PLATFORM_VERIFICATION_REQUIRED');
  error.stack = 'at check (data:text/javascript;base64,c2Vuc2l0aXZl:90:4)\nhttps://example.invalid/private';
  trace.failure(error);
  const result = JSON.parse(trace.encode());
  assert.deepEqual(result.steps.map(x=>x.stage), ['verified','search']);
  assert.equal(result.code, error.message);
  assert.equal(result.line,90);
  assert.equal(result.source,'text');
  assert.equal(result.rule,'document-verification-text-prefix');
  assert.doesNotMatch(trace.encode(),/base64|private|c2Vuc2l0aXZl/);
});
test('limit log size and filter unknown fields even for uppercase values', () => {
  const trace = new JobTrace();
  for(let i=0;i<150;i++) trace.stage(i%2?'正在读取作品':'PRIVATE_TEXT');
  trace.detection('PRIVATE_TEXT','PRIVATE_TEXT','PRIVATE_TEXT');
  trace.failure(Error('PLATFORM_PRIVATE_TEXT'));
  assert.equal(JSON.parse(trace.encode()).steps.length,32);
  assert.doesNotMatch(trace.encode(),/PRIVATE/);
  assert.equal(JSON.parse(trace.encode()).code,'UNEXPECTED');
});

test('retains a structured, allowlisted workflow error code instead of its node-qualified message', () => {
  const trace = new JobTrace();
  trace.failure(Object.assign(Error('RECHECK_RESULTS_MISSING (preflight)'), {code:'RECHECK_RESULTS_MISSING'}));
  assert.equal(JSON.parse(trace.encode()).code, 'RECHECK_RESULTS_MISSING');
  trace.failure(Object.assign(Error('private information'), {code:'PRIVATE_TOKEN'}));
  assert.equal(JSON.parse(trace.encode()).code, 'UNEXPECTED');
});
