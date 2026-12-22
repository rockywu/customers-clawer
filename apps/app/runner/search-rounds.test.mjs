import assert from 'node:assert/strict';
import {test} from 'node:test';
import {searchRounds, drainedSource} from './dist/search-rounds.js';

const terms = ['杭州旧房翻新','宁波旧房翻新','绍兴旧房翻新'];
const task = {mode:'keyword', source:terms[0], searchTerms:terms, target:8};

test('搜索词保持顺序，前一个词没用完的名额留给后面的词', () => {
  const rounds = searchRounds(task);
  assert.deepEqual([rounds.term, rounds.limit],[terms[0],3]);
  assert.ok(rounds.advance(1));
  assert.deepEqual([rounds.term, rounds.limit],[terms[1],5]);
  assert.ok(rounds.advance(5));
  assert.deepEqual([rounds.term, rounds.limit],[terms[2],8]);
  assert.equal(rounds.advance(8),false);
});

test('每日剩余人数小于词数时达标即停，单词旧任务可执行', () => {
  const rounds = searchRounds({...task,target:1});
  assert.equal(rounds.limit,1);
  assert.equal(rounds.advance(1),false);
  const single = searchRounds({...task,searchTerms:undefined});
  assert.equal(single.limit,8);
  assert.equal(single.advance(1),false);
});

test('拒绝空词、首词不一致、重复、错误入口和超量词', () => {
  for (const searchTerms of [[''],['其他'],[terms[0],''],[terms[0],'A   B','a b'],[...terms,'甲','乙','丙']])
    assert.throws(()=>searchRounds({...task,searchTerms}),/INVALID_JOB/);
  assert.throws(()=>searchRounds({...task,mode:'peer'}),/INVALID_JOB/);
  assert.throws(()=>searchRounds({...task,source:'',searchTerms:undefined}),/INVALID_JOB/);
});

test('人工验证、账号变化、未知回执与读取失败不能当作搜索结束', () => {
  for (const code of ['PLATFORM_VERIFICATION_REQUIRED','CHANGED','PLATFORM_SEND_RESULT_UNKNOWN',
    'PLATFORM_COLLECTION_LIST_UNCONFIRMED','AI_UNKNOWN','STOP']) assert.equal(drainedSource(Error(code)),false);
});
