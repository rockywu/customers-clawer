import {test} from 'node:test';
import assert from 'node:assert/strict';
import {CommentWindow} from './dist/comment-window.js';

// Exercise only the time predicate and counters, with an observed publication
// timestamp. No account, browser, task database or model request is created.
const published='2026-12-20T16:01:11.000Z';
const at=Date.parse(published);

test('只接受一天、三天、一周，按小时滚动且包含边界',()=>{
  for (const value of [0,2,4,5,6,8,30,1.5,'7',null]) {
    assert.throws(()=>new CommentWindow(value),/INVALID_JOB/);
  }
  for (const days of [1,3,7]) {
    const window=new CommentWindow(days);
    const comment={item:'a',id:'1',published};
    const cutoff=at+days*86400000;
    assert.equal(window.accept(comment,cutoff),true);
    assert.equal(window.accept(comment,cutoff+1),false);
    assert.equal(window.accept(comment,cutoff+1),false);
    assert.deepEqual(window.stats,{unknown:0,expired:1,analyzed:0});
  }
});

test('缺失、未来和模糊时间不入选，只有同一作品的同一评论能补全时间',()=>{
  const window=new CommentWindow(3);
  const comment={item:'a',id:'1',published};
  assert.equal(window.accept(comment,at-1),false);
  for(const time of [null,'昨天','3 天前']) assert.equal(window.accept({...comment,published:time},at),false);
  assert.equal(window.stats.unknown,1);
  assert.ok(window.accept(comment,at));
  assert.equal(window.stats.unknown,0);
  assert.equal(window.accept({...comment,item:'b',published:null},at),false);
  assert.equal(window.accept({...comment,id:'2',published:null},at),false);
  const missing={...comment,published:null};
  assert.ok(window.accept(missing,at,true));
  assert.equal(missing.published,published);
  assert.ok(window.accept(comment,at,true));
  assert.deepEqual(window.stats,{unknown:2,expired:0,analyzed:1});
});

test('同一评论出现两份冲突的原始时间时不再送审',()=>{
  const window=new CommentWindow(7);
  const comment={item:'a',id:'1',published};
  assert.ok(window.accept(comment,at));
  assert.equal(window.accept({...comment,published:new Date(at-1000).toISOString()},at),false);
  assert.equal(window.accept(comment,at,true),false);
  assert.deepEqual(window.stats,{unknown:1,expired:0,analyzed:0});
});
