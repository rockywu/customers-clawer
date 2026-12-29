import assert from 'node:assert/strict';
import {test} from 'node:test';
import {legacyKeywordProgress, SearchProgress} from './dist/search-progress.js';

const terms = ['早教中心','幼儿托育','亲子早教'];
test('legacy keyword counters include a single term and do not add repeated observations', () => {
  const progress = legacyKeywordProgress(['早教中心']);
  progress.update(0, 5);
  progress.update(0, 3);
  for (let repeat = 0; repeat < 2; repeat++) {
    progress.observe(0, 'videos', 'one');
    progress.observe(0, 'eligible', 'one:comment');
    progress.observe(0, 'matches', 'one:comment');
  }
  progress.saved(0);
  const [{term,videos,reads,eligible,matches,saved}] = JSON.parse(progress.snapshot()).terms;
  assert.deepEqual([term,videos,reads,eligible,matches,saved], ['早教中心',1,5,1,1,1]);
});
function job(words=terms) {
  let snapshot = [null,null];
  return () => new SearchProgress(words,...snapshot,(state,cache)=>{snapshot=[state,cache]});
}
function finish(turn,id) {
  assert.equal(turn.skip(id),false);
  turn.begin(id);
  turn.finish(id,'已处理');
}
test('D1/J2 作品核验必须匹配当前断点，返回和重复点击分别计数',()=>{
  const restore=job();
  const t=restore();
  t.start();
  t.verified('list');
  t.begin('a');
  assert.throws(()=>t.verified('opened','b'),/IDENTITY_MISMATCH/);
  t.verified('opened','a');
  t.verified('observed','a');
  t.finish('a','已处理');
  t.verified('return');
  assert.ok(t.skip('a'));
  t.verified('postOpenSkip');
  t.save();
  const loaded=restore();
  assert.deepEqual([loaded.state.verifiedLists,loaded.state.returns,loaded.state.postOpenSkips],[1,1,1]);
  const v=JSON.parse(loaded.snapshot()[1]).videos[0][1];
  assert.deepEqual([v.opens,v.confirmed,v.observed],[1,1,1]);
});

test('D2/D5 重读断点不累加过滤数，补全证据时更新分类，AI 结果按内容和身份隔离',()=>{
  const restore=job();
  const t=restore();
  const c={item:'a',id:'42',text:'评论',subject:'u'};
  t.begin(c.item);
  t.observe(c);
  t.filter(c,'unknown');
  t.save();
  const n=restore();
  n.begin(c.item);
  n.observe(c);
  n.filter(c,'unknown');
  assert.equal(n.state.filters.unknown,1);
  n.filter(c,'outsideRegion');
  assert.equal(n.state.filters.unknown,0);
  assert.equal(n.state.filters.outsideRegion,1);
  n.filter(c,undefined);
  n.eligible(c);
  n.eligible(c);
  n.analyzed(c,{match:'yes'});
  n.analyzed(c,{match:'yes'});
  n.save();
  const resumed=restore();
  resumed.begin(c.item);
  assert.deepEqual([resumed.reads,resumed.current.eligible,resumed.current.matches],[1,1,1]);
  assert.equal(resumed.decision(c).match,'yes');
  for(const key of ['id','subject','text','item']) assert.equal(resumed.decision({...c,[key]:'other'}),undefined);
  const [state,cache] = resumed.snapshot();
  for (const corrupt of [
    d => d.videos.push(d.videos[0]),
    d => d.partial.push(d.partial[0]),
    d => d.partial[0].comments.push(c.id),
    d => d.partial[0].eligible[0] = 'unobserved',
    d => d.partial[0].decisions.pop(),
    d => d.partial[0].filters = [[c.id,'expired'],[c.id,'unknown']],
  ]) {
    const data = JSON.parse(cache);
    corrupt(data);
    assert.throws(()=>new SearchProgress(terms,state,JSON.stringify(data),assert.fail),/INVALID_JOB/);
  }
});

test('E1 仅在完整轮次后重排，保留原词编号和断点，低产词也获得下一轮机会',()=>{
  const restore=job(['A','B','C']);
  const t=restore();
  t.start();
  finish(t,'a');
  assert.equal(t.advance(),'B');
  t.start();
  t.begin('b');
  const c={item:'b',id:'1',subject:'buyer',text:'b'};
  t.observe(c);
  t.eligible(c);
  t.finish('b','已处理');
  assert.equal(t.advance(),'C');
  t.start();
  t.begin('c');
  t.added('c');
  t.finish('c','已处理');
  assert.equal(t.advance(),'C');
  assert.deepEqual(t.state.order,[2,1,0]);
  assert.match(t.state.orderReason,/原第 3 个词因单位时间获客较多/);
  assert.deepEqual(t.state.terms.map(x=>x.term),['A','B','C']);
  assert.equal(t.advance(),'B');
  const resume=restore();
  assert.equal(resume.current.term,'B');
  assert.equal(resume.skip('a'),true);
  assert.equal(resume.advance(),'A');
  assert.equal(resume.advance(),'C');
  assert.equal(resume.state.round,3);
  assert.equal(resume.state.suggestReview,false);
});
test('E1 单位时间命中优先于送审率，同等产出保持稳定，不使用未经确认的词',()=>{
  const restore=job(['A','B','C']);
  const t=restore();
  for(const term of ['A','B','C']){
    t.start();
    assert.equal(t.current.term,term);
    t.begin(term);
    for (let n=0;n<2;n++) {
      const c={item:term,id:String(n),text:'评论',subject:'u'};
      t.observe(c);
      if (n===0 || term==='A') t.eligible(c);
      if (n===0 && term!=='A') t.analyzed(c,{match:'yes'});
    }
    t.finish(term,'已处理');
    t.pause();
    t.current.ms=term==='B' ? 60000 : 30000;
    t.advance();
  }
  assert.deepEqual(restore().state.order,[2,1,0]);
  assert.match(t.state.orderReason,/单位时间命中较多/);
  assert.equal(t.advance(),'B');
  assert.equal(t.advance(),'A');
  t.current.ms=60000;
  assert.equal(t.advance(),'C');
  assert.equal(t.state.orderReason,'本轮沿用上轮顺序');
});

test('E1 两轮低产只提示补词，不自动更改搜索范围，坏顺序不能恢复',()=>{
  const restore=job(['A','B']);
  const t=restore();
  for (let i=0;i<4;i++) {
    finish(t,String(i));
    t.advance();
  }
  const n=restore();
  assert.ok(n.state.suggestReview);
  assert.deepEqual(n.state.terms.map(x=>x.term),['A','B']);
  assert.equal(n.skip('0'),true);
  n.advance();
  finish(n,'new');
  assert.equal(n.advance(),'B');
  assert.deepEqual(n.state.order,[1,0]);
  n.added('new');
  assert.equal(n.state.suggestReview,false);
  for(const order of [[0,0],[0,2],[0],['0',1]]) {
    const state=JSON.stringify({...n.state,order});
    assert.throws(()=>new SearchProgress(['A','B'],state,null,()=>{}),/INVALID_JOB/);
  }
});

test('两条没有可送审评论的视频即换词，零入库进度可恢复',()=>{
  const restore=job();
  const t=restore();
  t.start();
  finish(t,'1');
  assert.equal(t.yieldTurn(),false);
  finish(t,'2');
  assert.ok(t.yieldTurn());
  assert.equal(t.advance(),terms[1]);
  const next=restore();
  assert.equal(next.current.term,terms[1]);
  assert.ok(next.skip('1'));
  assert.ok(next.skip('2'));
  assert.equal(next.current.duplicates,2);
  assert.equal(job()().skip('1'),false);
});
test('单视频只计一百条不同评论，两页无候选时提前结束，未完成的视频可再次处理',()=>{
  const restore=job();
  const t=restore();
  t.begin('a');
  for(let i=0;i<100;i++) assert.ok(t.observe({item:'a',id:String(i)}));
  assert.ok(t.observe({item:'a',id:'1'}));
  assert.equal(t.observe({item:'a',id:'100'}),false);
  assert.equal(t.reads,100);
  assert.match(t.videoLimit(),/100/);
  t.save();
  const resumed=restore();
  assert.equal(resumed.skip('a'),false);
  resumed.begin('a');
  assert.ok(resumed.observe({item:'a',id:'1'}));
  assert.equal(resumed.reads,100);
  assert.equal(resumed.videoLimit(),'');
  for(let i=0;i<100;i++) assert.ok(resumed.observe({item:'a',id:String(i)}));
  assert.match(resumed.videoLimit(),/100/);
  assert.equal(resumed.reads,100);
  resumed.finish('a','已处理');
  resumed.begin('b');
  resumed.page(false);
  resumed.page(true);
  resumed.page(false);
  assert.equal(resumed.videoLimit(),'');
  resumed.page(false);
  assert.match(resumed.videoLimit(),/两页/);
});
test('视频数到达轮换上限时有客户也推进，任务总量独立于单词',()=>{
  const t=job()();
  for(const id of ['1','2','3']){
    t.begin(id);
    t.observe({item:id,id:'c'});
    t.eligible({item:id,id:'c'});
    t.added(id);
    t.finish(id,'已处理');
  }
  assert.equal(t.current.saved,3);
  assert.equal(t.yieldTurn(),true);
  assert.equal(t.advance(),terms[1]);
  assert.equal(t.yieldTurn(),false);
});
test('连续两轮没有新视频才结束，重复前缀不能永远阻挡新结果',()=>{
  const t=job(['A','B'])();
  // Complete ten videos across several productive turns before B finds them.
  for (let i=0;i<10;i++) {
    const id=String(i);
    t.begin(id);
    t.observe({item:id,id:'c'});
    t.eligible({item:id,id:'c'});
    t.added(id);
    t.finish(id,'已处理');
    if (t.yieldTurn()) {
      assert.equal(t.advance(),'B');
      assert.equal(t.advance(),'A');
    }
  }
  assert.equal(t.advance(),'B');
  for(let i=0;i<10;i++) assert.ok(t.skip(String(i)));
  assert.ok(t.yieldTurn());
  assert.equal(t.advance(),'A');
  for(let i=0;i<10;i++) assert.ok(t.skip(String(i)));
  assert.equal(t.yieldTurn(),false);
  assert.equal(t.advance(),'B');
  assert.equal(t.advance(),'A');
  assert.equal(t.advance(),'B');
  assert.equal(t.advance(),undefined);
  assert.match(t.state.ended,/没有新视频/);
});
test('已有视频统计不能当完成标记，跨脚本仅继承已完成视频',()=>{
  let cache;
  const save=new SearchProgress(terms,null,null,(_,value)=>{cache=value});
  finish(save,'a');
  save.begin('b');
  const changed=new SearchProgress(terms,null,JSON.stringify({videos:JSON.parse(cache).videos,inherited:1}),()=>{});
  assert.ok(changed.skip('a'));
  assert.equal(changed.skip('b'),false);
  assert.equal(changed.reads,0);
});
test('R1 五词两轮均有新视频，零获客仍然进入第三轮并跳过全部旧作品',()=>{
  const restore=job(['A','B','C','D','E']);
  const t=restore();
  for(let i=0;i<10;i++){
    t.start();
    finish(t,String(2*i));
    finish(t,String(2*i+1));
    assert.equal(t.advance(),'BCDEA'[i%5]);
  }
  const next=restore();
  assert.equal(next.state.round,3);
  assert.equal(next.state.ended,'');
  for(let i=0;i<20;i++) assert.equal(next.skip(String(i)),true);
});
test('R3 所有词都有可靠空结果才可提前结束，手动继续保留旧视频',()=>{
  const restore=job(['A','B']);
  const t=restore();
  finish(t,'1');
  t.advance();
  t.emptyList();
  assert.equal(t.advance(),'A');
  t.emptyList();
  assert.equal(t.advance(),'B');
  t.emptyList();
  assert.equal(t.advance(),undefined);
  assert.match(t.state.ended,/没有结果/);
  const next=restore();
  assert.ok(next.skip('1'));
  assert.equal(next.state.ended,'');
});
test('J4 同一视频在本次执行中跨词只补读一次，失败不得当完成或未达标',()=>{
  const restore=job(['A','B']);
  const t=restore();
  for(let i=0;i<2;i++){
    assert.equal(t.skip('v'),false);
    t.begin('v');
    t.defer('v');
    t.advance();
  }
  assert.equal(t.skip('v'),true);
  assert.equal(t.current.duplicates,0);
  for(let i=0;i<3;i++) t.advance();
  assert.throws(()=>t.advance(),/COMMENTS_UNCONFIRMED/);
  assert.equal(t.state.ended,'');
  assert.equal(restore().skip('v'),false);
});
test('J5 列表异常每词每轮只重建一次，全部失败不可报空结果',()=>{
  const restore=job(['A','B']);
  const t=restore();
  const code='PLATFORM_COLLECTION_LIST_UNCONFIRMED';
  assert.equal(t.recover(code),'rebuild');
  const next=restore();
  assert.equal(next.recover(code),'next');
  assert.equal(next.advance(),'B');
  assert.equal(next.recover(code),'rebuild');
  assert.equal(next.recover(code),'next');
  assert.throws(()=>next.advance(),/LIST_UNCONFIRMED/);
  assert.equal(next.state.ended,'');
});
test('J6 未知错误、身份改变、验证、待处理草稿或写入结果不明不自动恢复',()=>{
  const t=job()();
  for(const code of ['CHANGED','PLATFORM_SOURCE_INVALID','PLATFORM_SOURCE_IDENTITY_MISMATCH',
      'PLATFORM_VERIFICATION_REQUIRED','AI_UNKNOWN','STOP','LEASE_LOST','PLATFORM_SEND_RESULT_UNKNOWN','OTHER'])
    assert.equal(t.recover(code),'stop');
  t.recoverDraft('v');
  assert.equal(t.recover('PLATFORM_COLLECTION_LIST_UNCONFIRMED'),'stop');
});
test('重启后沿用已用时间，每词三分钟、单视频一分钟，暂停不消耗预算',()=>{
  const t=job()();
  t.start();
  t.pause();
  t.state.turnMs=120000;
  t.begin('a');
  t.state.turnMs+=60000;
  assert.match(t.videoLimit(),/60 秒/);
  t.finish('a','单个视频已采集 60 秒');
  assert.ok(t.yieldTurn());
  assert.match(t.state.reason,/3 分钟/);
  assert.equal(t.advance(),terms[1]);
  assert.equal(t.state.turnMs,0);
  assert.equal(t.running,false);
});
test('刚开始就停止，不增加执行次数，已过轮换时间仍可找回未完成的草稿视频',()=>{
  const restore=job();
  restore().start();
  const t=restore();
  t.start();
  assert.equal(t.current.turns,1);
  t.state.turnMs=180001;
  t.recoverDraft('2');
  assert.equal(t.yieldTurn(),false);
  assert.equal(t.skip('1'),true);
  assert.equal(t.skip('2'),false);
  assert.throws(()=>t.advance(),/WORKFLOW_REVIEW_REQUIRED/);
  t.begin('2');
  t.page(false);
  t.page(false);
  assert.equal(t.videoLimit(),'');
  t.finish('2','已处理');
  assert.ok(t.yieldTurn());
});
test('进度只能用于原顺序的搜索词，不能换词套用',()=>{
  const t=job()();
  const [state,cache]=t.snapshot();
  assert.throws(()=>new SearchProgress([...terms].reverse(),state,cache,()=>{}),/INVALID_JOB/);
});
test('旧任务没有完整视频记录，保留原已读基数，新统计在续跑后仍可累加',()=>{
  const restore=job();
  const t=restore();
  t.state.previousReads=663;
  t.begin('a');
  assert.ok(t.observe({item:'a',id:'1'}));
  t.save();
  const next=restore();
  next.begin('a');
  assert.ok(next.observe({item:'a',id:'1'}));
  assert.ok(next.observe({item:'a',id:'2'}));
  assert.equal(next.current.reads,2);
  assert.equal(next.reads,665);
});
test('同一个视频反复出现在同一屏只计一次重复，不会误触高重复率换词',()=>{
  const t=job()();
  finish(t,'1');
  t.advance();
  for(let i=0;i<12;i++) assert.equal(t.skip('1'),true);
  assert.equal(t.current.duplicates,1);
  assert.equal(t.yieldTurn(),false);
});
