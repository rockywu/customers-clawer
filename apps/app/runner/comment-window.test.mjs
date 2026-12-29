import {test} from 'node:test';
import assert from 'node:assert/strict';
import {CommentWindow,selectedRegions} from './dist/comment-window.js';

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
    assert.deepEqual(window.stats,{unknown:0,expired:1,analyzed:0,outsideRegion:0,unknownRegion:0});
  }
});

test('缺失、未来和模糊时间不入选，只有同一作品的同一评论能补全时间',()=>{
  const window=new CommentWindow(3);
  const comment={item:'a',id:'1',published};
  assert.equal(window.accept(comment,at-1),false);
  for(const time of [null,'昨天','3 天前']) assert.equal(window.accept({...comment,published:time},at),false);
  assert.equal(window.stats.unknown,1);
  assert.equal(window.observedCount,1);
  assert.ok(window.accept(comment,at));
  assert.equal(window.stats.unknown,0);
  assert.equal(window.accept({...comment,item:'b',published:null},at),false);
  assert.equal(window.accept({...comment,id:'2',published:null},at),false);
  const missing={...comment,published:null};
  assert.ok(window.accept(missing,at,true));
  assert.equal(missing.published,published);
  assert.ok(window.accept(comment,at,true));
  assert.equal(window.observedCount,3);
  assert.deepEqual(window.stats,{unknown:2,expired:0,analyzed:1,outsideRegion:0,unknownRegion:0});
});

test('同一评论出现两份冲突的原始时间时不再送审',()=>{
  const window=new CommentWindow(7);
  const comment={item:'a',id:'1',published};
  assert.ok(window.accept(comment,at));
  assert.equal(window.accept({...comment,published:new Date(at-1000).toISOString()},at),false);
  assert.equal(window.accept(comment,at,true),false);
  assert.deepEqual(window.stats,{unknown:1,expired:0,analyzed:0,outsideRegion:0,unknownRegion:0});
});

test('未选属地不限制，选定后只接受匹配的省级标签，先计时间再计属地',()=>{
  const row={item:'a',id:'1',published};
  assert.ok(new CommentWindow(1).accept(row,at));
  for (const invalid of [null,'上海',['浦东'],['上海','上海'],[42]]) {
    assert.throws(()=>selectedRegions(invalid),/INVALID_JOB/);
  }
  const window=new CommentWindow(1,selectedRegions(['上海','广西']));
  assert.equal(window.accept(row,at),false);
  assert.equal(window.accept(row,at),false);
  assert.equal(window.stats.unknownRegion,1);
  assert.ok(window.accept({...row,commentRegion:'上海市'},at,true));
  assert.equal(window.stats.unknownRegion,0);
  assert.ok(window.accept({...row,id:'2',commentRegion:'广西壮族自治区'},at,true));
  for(const label of ['湖南','湖南省']) assert.equal(window.accept({...row,id:'3',commentRegion:label},at,true),false);
  assert.equal(window.accept({...row,item:'b'},at,true),false);
  assert.equal(window.accept({...row,id:'4',commentRegion:'湖南'},at+86400001,true),false);
  assert.deepEqual(window.stats,{expired:1,unknown:0,analyzed:2,outsideRegion:1,unknownRegion:1});
});

test('属地冲突或仅含地名子串时拒绝入选',()=>{
  const window=new CommentWindow(7,['上海']);
  const row={item:'a',id:'1',published,commentRegion:'上海'};
  assert.ok(window.accept(row,at));
  assert.equal(window.accept({...row,commentRegion:'湖南'},at),false);
  assert.equal(window.accept(row,at,true),false);
  assert.equal(window.accept({...row,id:'2',commentRegion:'上海浦东'},at,true),false);
  assert.equal(window.stats.unknownRegion,1);
  assert.equal(window.stats.analyzed,0);
});

test('不限属地也保留评论属地，冲突不显示且不影响时间筛选',()=>{
  const window=new CommentWindow(7);
  const row={item:'a',id:'1',published,commentRegion:'上海市'};
  assert.ok(window.accept(row,at));
  assert.equal(row.commentRegion,'上海');
  const repeated={item:'a',id:'1',published};
  assert.ok(window.accept(repeated,at));
  assert.equal(repeated.commentRegion,'上海');
  assert.ok(window.accept({...row,commentRegion:'湖南'},at));
  assert.ok(window.accept(row,at));
  assert.equal(row.commentRegion,null);
  assert.equal(window.stats.unknownRegion,0);
});
