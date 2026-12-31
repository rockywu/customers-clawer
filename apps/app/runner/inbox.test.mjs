import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const load = name => import(new URL(`./dist/${name}`, import.meta.url));
const time = 1800000000000;
const account = 'a'.repeat(32);
const local = 'b'.repeat(32);
const conversationId = '0:1:11:22';
const contact = {uid: '22', secUid: 'test_customer_22'};
const row = (serverId, at = time + 1, changes = {}) => ({conversationId, serverId, clientId: '',
  peer: '22', direction: 'in', type: 'text', text: 'test text', timestamp: new Date(at).toISOString(), ...changes});

async function fixture(mode = 'first', path = ':memory:') {
  const { InboxStore, recordOutbound } = await load('inbox-store.js');
  const db = new DatabaseSync(path);
  db.exec(`CREATE TABLE jobs(id INTEGER PRIMARY KEY, account_id TEXT, platform TEXT, deleted_at INTEGER, owner TEXT);
           CREATE TABLE leads(job INTEGER, subject TEXT, local_path TEXT, detail TEXT);`);
  db.exec(readFileSync(new URL('./inbox-schema.sql', import.meta.url), 'utf8'));
  db.prepare("INSERT INTO jobs VALUES(1,?,'douyin',1,'11'),(2,'other','douyin',NULL,'55')").run(local);
  db.prepare('INSERT INTO leads VALUES(1,?,?,NULL),(2,?,NULL,NULL)').run(contact.secUid, '{"uid":"22"}', 'test_outside_33');
  db.prepare(`INSERT INTO inbox_settings(account, settings, activation, activated_at, last_active)
    VALUES(?,?,?,?,?)`).run(account, JSON.stringify({mode:'draft', audience:'leads'}), mode, time, mode === 'resume' ? time : 0);
  let now = time + 10;
  const open = (database = db) => new InboxStore(database, account, local, '11', () => now);
  return {db, open, store:open(), recordOutbound, advance: ms => now += ms, now: () => now,
    messages: () => db.prepare('SELECT server_id, disposition, body FROM inbox_messages ORDER BY server_id').all().map(Object.values)};
}

test('A3 草稿：合并截止时间按 10/6/60 秒写库', async () => {
  const {db, store, advance} = await fixture();
  const wait = () => db.prepare('SELECT wait_started_at,wait_until FROM inbox_conversations').get();
  store.peers([contact]);
  store.receive(row('101'));
  assert.equal(wait().wait_started_at, time + 10);
  assert.equal(wait().wait_until, time + 10 + 10_000);
  for (let index = 1; index <= 12; index++) {
    advance(4950);
    store.receive(row(String(101 + index), time + 10 + index * 4950));
    assert.equal(wait().wait_until, time + 10 + Math.min(60_000, index * 4950 + 6000));
  }
  db.close();
});

async function draftFixture({path = ':memory:', quietStart = '00:00', quietEnd = '00:00', mode = 'first'} = {}) {
  const {db, open, ...fixtureData} = await fixture(mode,path);
  const {InboxDrafts} = await load('inbox-drafts.js');
  db.exec(`CREATE TABLE workspace_meta(key TEXT PRIMARY KEY,value TEXT NOT NULL);
    INSERT INTO workspace_meta VALUES('keyword-digest','words-v1'),('inbox-keyword-revision','1');
    CREATE TABLE keyword_entries(kind TEXT,platform TEXT,text TEXT);`);
  db.prepare("UPDATE inbox_settings SET status='listening',settings=?").run(JSON.stringify({
    mode:'draft',audience:'leads',requirements:'Reply clearly',humanWords:['退款'],quietStart,quietEnd,
  }));
  const store = open();
  store.peers([contact]);
  const history = (current = store, coverage = {}) => current.history({status:'complete',coverage},current.checkpoints());
  const signal = new AbortController().signal;
  const calls = [];
  let response = () => ({text:'a draft'});
  const drafts = (database = db, current = store) => new InboxDrafts(database,account,current,fixtureData.now,
    async (op,body,_signal,timeout,beforePost) => {
      beforePost();
      assert.ok(timeout > 0 && timeout <= 98_000);
      const input = JSON.parse(body);
      const saved = database.prepare('SELECT model_request_id,request_digest,state FROM inbox_drafts ORDER BY rowid DESC LIMIT 1').get();
      assert.equal(saved.model_request_id,input.requestId);
      assert.equal(saved.state,'receipt');
      if (op === 'receipt') assert.equal(saved.request_digest,input.digest);
      calls.push({op,input});
      return response(op,input);
    });
  const processor = drafts();
  return {...fixtureData,db,store,open,history,signal,calls,drafts,tick:() => processor.tick(signal),
    respond: callback => response = callback,
    states: () => db.prepare('SELECT state,body,reason FROM inbox_drafts ORDER BY rowid').all().map(Object.values),
    conversation: () => db.prepare('SELECT * FROM inbox_conversations WHERE account=? AND conversation=?').get(account,conversationId)};
}

test('A3 草稿：重启后继续原截止，未 listening 或未完成补查不调用', async () => {
  const directory = await mkdtemp(join(tmpdir(),'clawer-a3-drafts-'));
  const path = join(directory,'collection.sqlite');
  let database;
  try {
    const context = await draftFixture({path});
    database = context.db;
    context.store.receive(row('101'));
    const deadline = context.conversation().wait_until;
    await context.tick();
    database.close();
    database = new DatabaseSync(path);
    const restored = context.open(database);
    restored.peers([contact]);
    context.advance(9999);
    const drafts = context.drafts(database,restored);
    await drafts.tick(context.signal);
    assert.equal(context.calls.length,0);
    context.history(restored);
    await drafts.tick(context.signal);
    assert.equal(context.calls.length,0);
    context.advance(1);
    database.exec("UPDATE inbox_settings SET status='waiting'");
    await drafts.tick(context.signal);
    assert.equal(context.calls.length,0);
    assert.equal(database.prepare('SELECT wait_until FROM inbox_conversations').get().wait_until,deadline);
    database.exec("UPDATE inbox_settings SET status='listening'");
    await drafts.tick(context.signal);
    assert.equal(context.calls.length,1);
    assert.equal(database.prepare('SELECT state FROM inbox_drafts').get().state,'pending');
  } finally {
    database?.close();
    await rm(directory,{recursive:true,force:true});
  }
});

test('A3 草稿：跨午夜按北京时间，结束只处理未过期消息，过期清空草稿正文', async context => {
  const {inboxQuiet} = await load('inbox-drafts.js');
  assert.equal(inboxQuiet(Date.parse('2026-12-30T22:00:00+08:00'),'22:00','08:00'),true);
  assert.equal(inboxQuiet(Date.parse('2026-12-31T07:59:59+08:00'),'22:00','08:00'),true);
  assert.equal(inboxQuiet(Date.parse('2026-12-31T08:00:00+08:00'),'22:00','08:00'),false);
  const fixtureData = await draftFixture({quietStart:'22:00',quietEnd:'08:00'});
  const {db,store,history,now,advance,tick,calls,states,conversation} = fixtureData;
  context.after(() => db.close());
  const opening = new Date(now()).setUTCHours(24,0,0,0);
  advance(opening-45*60_000-now());
  history();
  store.receive(row('101',now()));
  advance(10_000);
  await tick();
  assert.equal(calls.length,0);
  advance(30*60_000);
  await tick();
  assert.equal(conversation().manual_reason,'expired');
  assert.equal(calls.length,0);
  store.receive(row('102',now()));
  advance(opening-now());
  await tick();
  assert.equal(calls.length,1);
  assert.deepEqual(states(),[['pending','a draft',null]]);
  advance(30*60_000);
  await tick();
  assert.deepEqual(states(),[['obsolete',null,'expired']]);
});

for (const change of ['new_message','other_reply','settings_changed','keyword_version']) {
  test(`A3 草稿：模型进行中 ${change} 不保存旧结果`, async context => {
    const {db,store,history,now,advance,tick,calls,states,respond,conversation} = await draftFixture();
    context.after(() => db.close());
    history();
    store.receive(row('101'));
    advance(10_000);
    respond(() => {
      if (change === 'new_message') store.receive(row('102',now()));
      if (change === 'other_reply') store.receive(row('102',now(),{direction:'out'}));
      if (change === 'settings_changed') db.exec("UPDATE inbox_settings SET version=version+1; UPDATE inbox_drafts SET state='obsolete',reason='settings_changed'");
      if (change === 'keyword_version') db.exec("UPDATE workspace_meta SET value='3' WHERE key='inbox-keyword-revision'");
      return {text:'stale'};
    });
    if (change === 'settings_changed') await assert.rejects(tick(),/settings_changed/);
    else await tick();
    assert.deepEqual(states(),[['obsolete',null,change === 'keyword_version' ? 'settings_changed' : change]]);
    if (change === 'other_reply') assert.equal(conversation().other_until,now()+24*60*60_000);
    if (change === 'keyword_version') await tick();
    if (change === 'new_message') {
      respond(() => ({text:'current'}));
      advance(9999);
      await tick();
      assert.equal(calls.length,1);
      advance(1);
      await tick();
      assert.equal(calls.length,2);
      assert.deepEqual(states().at(-1),['pending','current',null]);
    } else assert.equal(calls.length,1);
  });
}

test('A3 草稿：拒绝漏消息、范围失效、转人工词和非文字；补查旧消息不覆盖等候中的末条', async context => {
  for (const block of ['gap','scope','human_keyword','unsupported_message','older_history']) {
    const {db,store,history,advance,tick,calls,conversation} = await draftFixture();
    context.after(() => db.close());
    store.receive(row('102',time+2,block === 'human_keyword' ? {text:'退款'} : block === 'unsupported_message' ? {type:'unknown'} : {}));
    if (block === 'older_history') store.receive(row('101',time+1,{historical:true,text:'older'}));
    if (block === 'gap') store.history({status:'partial',coverage:{}},{[conversationId]:'100'});
    else history();
    if (block === 'scope') db.exec('DELETE FROM leads');
    advance(10_000);
    await tick();
    if (block === 'older_history') {
      assert.equal(calls.length,1);
      assert.deepEqual(calls[0].input.messages.map(message => message.text),['older','test text']);
    } else {
      assert.equal(calls.length,0);
      if (block === 'human_keyword' || block === 'unsupported_message') assert.equal(conversation().manual_reason,block);
    }
  }
});

test('A3 草稿：handoff、非法输出、禁用词均转人工，且不重复请求', async context => {
  for (const [output,reason] of [[{handoff:true},'model_handoff'],[{text:'line 1\nline 2'},'invalid_model_output'],
    [{text:'字'.repeat(101)},'invalid_model_output'],[{text:'  '},'invalid_model_output'],
    [Error('AI_OUTPUT'),'invalid_model_output'],[{text:'Try SPECIAL\u3000offer'},'forbidden_word']]) {
    const {db,store,history,advance,tick,calls,states,respond,conversation} = await draftFixture();
    context.after(() => db.close());
    db.exec("INSERT INTO keyword_entries VALUES('forbidden','douyin','special offer')");
    history();
    store.receive(row('101'));
    advance(10_000);
    respond(() => { if (output instanceof Error) throw output; return output; });
    await tick();
    assert.equal(conversation().manual_reason,reason);
    assert.equal(conversation().manual,1);
    assert.deepEqual(states(),[['obsolete',null,reason]]);
    advance(10_000);
    await tick();
    assert.equal(calls.length,1);
  }
});

test('A3 草稿：结果不明和回执缺失只查回执，重启后不重新请求模型', async context => {
  const directory = await mkdtemp(join(tmpdir(),'clawer-a3-receipt-'));
  const path = join(directory,'collection.sqlite');
  let database;
  context.after(async () => { database?.close(); await rm(directory,{recursive:true,force:true}); });
  const {db,store,open,history,advance,tick,calls,respond,drafts,signal} = await draftFixture({path});
  database = db;
  history();
  store.receive(row('101'));
  advance(10_000);
  respond(() => { throw Error('AI_TRANSPORT'); });
  await tick();
  database.close();
  database = new DatabaseSync(path);
  const restored = open(database);
  restored.peers([contact]);
  history(restored,{[conversationId]:true});
  const processor = drafts(database,restored);
  for (const outcome of ['AI_PENDING','AI_MISSING',null]) {
    advance(10_000);
    respond(() => { if (outcome) throw Error(outcome); return {text:'recovered'}; });
    await processor.tick(signal);
  }
  assert.deepEqual(calls.map(entry => entry.op),['inbox-reply','receipt','receipt','receipt']);
  assert.equal(new Set(calls.map(entry => entry.input.requestId)).size,1);
  assert.equal(database.prepare('SELECT body FROM inbox_drafts').get().body,'recovered');
});

test('A3 草稿：确定离线按间隔、同 ID 同正文重试，不转人工', async context => {
  const {db,store,history,advance,tick,calls,states,respond,conversation} = await draftFixture();
  context.after(() => db.close());
  history();
  store.receive(row('101'));
  advance(10_000);
  respond(() => { throw Error('AI_OFFLINE'); });
  await tick();
  assert.equal(conversation().manual,0);
  advance(9999);
  await tick();
  assert.equal(calls.length,1);
  advance(1);
  respond(() => ({text:'online'}));
  await tick();
  assert.deepEqual(calls[0],calls[1]);
  assert.deepEqual(states(),[['pending','online',null]]);
});

test('A3 草稿：截取最近 20 条与 8000 Unicode 字，不传会话、昵称或其他身份字段', async context => {
  for (const width of [1,2000]) {
    const {db,store,recordOutbound,history,advance,tick,calls} = await draftFixture();
    context.after(() => db.close());
    history();
    for (let index=1; index<=25; index++) {
      const outgoing = index === 24;
      const serverId = String(100+index);
      if (outgoing) recordOutbound(db,account,{conversationId,peer:'22',clientId:'known',serverId,result:'confirmed'});
      store.receive(row(serverId,time+index,{direction:outgoing ? 'out' : 'in',clientId:outgoing ? 'known' : '',
        text:String.fromCodePoint(0x1F600+index).repeat(width)}));
    }
    advance(10_000);
    await tick();
    const {input} = calls[0];
    assert.deepEqual(Object.keys(input).sort(),['instruction','messages','requestId']);
    assert.ok(input.messages.every(message => Object.keys(message).sort().join() === 'role,text'));
    const count = width === 1 ? 20 : 4;
    assert.equal(input.messages.length,count);
    assert.equal(input.messages.reduce((sum,message) => sum+Array.from(message.text).length,0),width*count);
    assert.equal(input.messages[0].text.codePointAt(0),0x1F600+26-count);
    assert.equal(input.messages.at(-2).role,'self');
    assert.equal(input.messages.at(-1).role,'customer');
  }
});

test('A3 草稿：恢复时间界线拒绝后来补到的旧消息，只有新消息可生成', async context => {
  const {db,store,history,now,advance,tick,calls,conversation} = await draftFixture();
  context.after(() => db.close());
  history();
  store.receive(row('101'));
  advance(1000);
  db.prepare(`UPDATE inbox_conversations SET version=version+1,resumed_at=?,manual=0,manual_reason=NULL,gap=0,
    other_until=NULL,wait_started_at=NULL,wait_until=NULL,wait_server_id=NULL,wait_expires_at=NULL`).run(now());
  store.receive(row('102',now(),{historical:true}));
  store.receive(row('104',now(),{historical:true,timestamp:null,direction:'out'}));
  advance(10_000);
  await tick();
  assert.equal(calls.length,0);
  assert.equal(conversation().wait_server_id,null);
  assert.equal(conversation().other_until,null);
  store.receive(row('103',now()));
  advance(10_000);
  await tick();
  assert.equal(calls.length,1);
});

test('A3 草稿：等待期间新增转人工词，在恢复监听后按新设置检查末条', async context => {
  const {db,store,open,history,advance,conversation,drafts,signal,calls} = await draftFixture();
  context.after(() => db.close());
  history();
  store.receive(row('101',time+1,{text:'new rule'}));
  db.exec(`UPDATE inbox_settings SET version=version+1,settings=json_set(settings,'$.humanWords',json('["new rule"]'));
    UPDATE inbox_conversations SET version=version+1`);
  const restored = open();
  restored.peers([contact]);
  history(restored,{[conversationId]:true});
  advance(10_000);
  await drafts(db,restored).tick(signal);
  assert.equal(calls.length,0);
  assert.equal(conversation().manual_reason,'human_keyword');
});

test('A3 草稿：新消息直接作废已待查看的草稿并清空正文', async context => {
  const {db,store,history,now,advance,tick,states} = await draftFixture();
  context.after(() => db.close());
  history();
  store.receive(row('101'));
  advance(10_000);
  await tick();
  assert.deepEqual(states(),[['pending','a draft',null]]);
  store.receive(row('102',now()));
  assert.deepEqual(states(),[['obsolete',null,'new_message']]);
});

test('首次与重新开启按开启时间区分旧消息和订阅期间新消息，历史和重启不重复', async () => {
  for (const mode of ['first', 'reopen']) {
    const { db, store, open, messages } = await fixture(mode);
    store.peers([contact]);
    store.receive(row('102'));
    store.receive(row('101', time - 1, {historical:true}));
    store.receive(row('102', time + 1, {historical:true}));
    const restarted = open();
    restarted.peers([contact]);
    restarted.receive(row('102'));
    assert.deepEqual(messages(), [['101','baseline','test text'],['102','new','test text']]);
    db.close();
  }
});

test('对应晚到、双向冲突、等待过期及其他账号的线索不写正文', async () => {
  const { db, store, messages, advance } = await fixture();
  store.receive(row('101'));
  assert.deepEqual(messages(), []);
  store.peers([contact]);
  store.receive(row('102', time + 2));
  store.peers([{uid:'55', secUid:'test_outside_33'}]);
  store.receive(row('106', time + 2, {peer:'55', conversationId:'0:1:11:55', text:'outside'}));
  store.peers([{...contact, uid:'33'}, {uid:'33', secUid:'test_outside_33'}]);
  store.receive(row('103', time + 3));
  store.receive(row('104', time + 4, {peer:'33', conversationId:'0:1:11:33', text:'outside'}));
  store.receive(row('105', time + 5, {peer:'44', conversationId:'0:1:11:44', text:'unverified'}));
  advance(16_000);
  store.expire();
  assert.deepEqual(messages().map(msg => msg[0]), ['101','102']);
  assert.equal(db.prepare('SELECT unmatched FROM inbox_settings').get().unmatched, 1);
  db.close();
});

test('平台快五分钟仍是新消息并推进检查点，超出才待人工', async () => {
  const {db, store, messages} = await fixture();
  store.peers([contact]);
  const boundary = time + 10 + 5 * 60_000;
  store.receive(row('101', boundary));
  store.receive(row('102', boundary + 1));
  store.history({status:'complete', coverage:{}}, {});
  assert.deepEqual(messages().map(message => message.slice(0, 2)), [['101','new'],['102','manual']]);
  assert.equal(store.checkpoints()[conversationId], '101');
  db.close();
});

test('同一时间但平台编号不同的消息不是旧消息', async () => {
  const {db, store, messages} = await fixture();
  store.peers([contact]);
  store.receive(row('101'));
  store.history({status:'complete', coverage:{}}, {});
  store.receive(row('102', time + 1, {historical:true}));
  store.receive(row('103'));
  store.receive(row('103'));
  assert.deepEqual(messages().map(message => message.slice(0, 2)), [['101','new'],['102','new'],['103','new']]);
  db.close();
});

test('仅范围内的本人文字保存正文', async () => {
  const {db, store, messages} = await fixture();
  store.peers([contact, {uid:'55', secUid:'test_outside_33'}]);
  store.receive(row('101', time + 1, {direction:'out', text:'self'}));
  store.receive(row('102', time + 1, {direction:'out', peer:'55', conversationId:'0:1:11:55', text:'outside'}));
  assert.deepEqual(messages(), [['101','other_reply','self']]);
  assert.equal(db.prepare('SELECT direction FROM inbox_messages').get().direction, 'out');
  db.close();
});

test('转人工词复用归一比较，忽略大小写与多余空格', async () => {
  const {db, open, messages} = await fixture();
  db.prepare('UPDATE inbox_settings SET settings=?').run(JSON.stringify({mode:'draft', audience:'leads', humanWords:['  VIP\u3000Help  ']}));
  const store = open();
  store.peers([contact]);
  store.receive(row('101', time + 1, {text:'need vip   HELP please'}));
  assert.equal(messages()[0][1], 'manual');
  assert.equal(db.prepare('SELECT manual FROM inbox_conversations').get().manual, 1);
  db.close();
});

test('中断期间超过三十分钟的本人回复仍按回复时间暂停，无时间用收到时间', async () => {
  const day = 24 * 60 * 60_000;
  const {db, store, messages, advance} = await fixture('resume');
  store.peers([contact]);
  const now = advance(60 * 60_000);
  store.receive(row('101', time + 1, {historical:true, direction:'out'}));
  const pause = () => db.prepare('SELECT other_until FROM inbox_conversations').get().other_until;
  assert.equal(pause(), time + 1 + day);
  store.receive(row('102', time, {direction:'out', timestamp:null}));
  assert.equal(pause(), now + day);
  assert.deepEqual(messages().map(message => message[1]), ['other_reply','other_reply']);
  db.close();
  const first = await fixture();
  first.store.peers([contact]);
  first.store.receive(row('101', time - 1, {historical:true, direction:'out'}));
  assert.equal(first.db.prepare('SELECT other_until FROM inbox_conversations').get().other_until, null);
  first.store.history({status:'complete', coverage:{}}, {});
  const restarted = first.open();
  restarted.peers([contact]);
  restarted.receive(row('102', time - 2, {direction:'out'}));
  assert.equal(first.db.prepare('SELECT other_until FROM inbox_conversations').get().other_until, null);
  first.db.close();
  const pending = await fixture();
  pending.store.receive(row('101', time, {direction:'out', timestamp:null}));
  pending.advance(1000);
  pending.store.peers([contact]);
  assert.equal(pending.db.prepare('SELECT other_until FROM inbox_conversations').get().other_until, time + 10 + day);
  pending.db.close();
});

test('关闭并重新打开 SQLite 后，实时和历史重放仍只留一条记录', async () => {
  const directory = await mkdtemp(join(tmpdir(),'clawer-a3-sqlite-'));
  const path = join(directory,'collection.sqlite');
  let database;
  try {
    const { db, store, open } = await fixture('resume',path);
    database = db;
    store.peers([contact]);
    store.receive(row('101'));
    database.close();
    database = new DatabaseSync(path);
    const restored = open(database);
    restored.peers([contact]);
    restored.receive(row('101',time+1,{historical:true}));
    assert.equal(database.prepare('SELECT count(*) AS count FROM inbox_messages').get().count,1);
  } finally {
    database?.close();
    await rm(directory,{recursive:true,force:true});
  }
});

test('临时恢复保留缺口、非文字无正文、只承认精确的程序出站回执', async () => {
  const { db, store, messages, recordOutbound } = await fixture('resume');
  store.peers([contact]);
  recordOutbound(db, account, {conversationId, peer:'22', clientId:'owned', serverId:'101', result:'confirmed'});
  store.receive(row('101', time + 1, {direction:'out', clientId:'owned'}));
  assert.equal(db.prepare('SELECT other_until FROM inbox_conversations').get().other_until, null);
  store.receive(row('102', time + 2, {direction:'out', clientId:'different'}));
  store.receive(row('103', time + 3, {type:'unknown', text:'media-url'}));
  store.receive(row('104', time - 31*60_000, {historical:true}));
  store.history({status:'partial', coverage:{}}, {[conversationId]:'100'});
  const state = db.prepare('SELECT gap, manual, other_until FROM inbox_conversations').get();
  assert.equal(state.gap, 1);
  assert.equal(state.manual, 1);
  assert.ok(state.other_until >= time + 24*60*60*1000);
  assert.deepEqual(messages(), [['101','program','test text'],['102','other_reply','test text'],['103','manual',null],['104','manual','test text']]);
  db.close();
});

test('严格消息解析：仅明确文字和单聊通过，媒体等仅保留身份与时间', async () => {
  const { inboxMessages, inboxHistoryResult } = await load('workflow-platform.mjs');
  const input = {conversationId, sender:'22', serverId:'101', createdAt:time};
  const parse = changes => inboxMessages({...input, ...changes}, '11');
  assert.equal(parse({messageType:7,content:'hello'})[0].type, 'text');
  for (const changes of [{}, {messageType:99,content:'hello'}, {messageType:7,content:''},
    {messageType:7,content:'x'.repeat(2001)}, {messageType:2,content:{url:'private',text:'caption'}},
    {type:7,messageType:2,content:'caption'}, {messageType:7,content:{image:'private',content:'caption'}}]) {
    const [message] = parse(changes);
    assert.equal(message.type,'unknown');
    assert.equal(message.text,'');
    assert.equal(message.debugMedia,undefined);
    assert.equal(message.serverId,'101');
    assert.ok(message.timestamp);
  }
  assert.deepEqual(parse({conversationId:'0:2:11:22'}), []);
  assert.deepEqual(parse({serverId:'0',messageType:7,content:'not confirmed'}), []);
  const positions = {[conversationId]:'101', '0:1:11:33':'404'};
  assert.deepEqual(inboxHistoryResult('complete',positions,parse({messageType:7,content:'hi'})),
    {status:'partial', coverage:{[conversationId]:true,'0:1:11:33':false}});
  for (const status of ['unavailable','failed']) {
    assert.deepEqual(inboxHistoryResult(status,positions,[]),
      {status,coverage:{[conversationId]:false,'0:1:11:33':false}});
  }
});

test('短租约过期不能被迟到续期复活，续期不设总时限', async () => {
  const { InboxLease } = await load('inbox-lease.js');
  let wall = 0, mono = 0;
  const lease = new InboxLease(() => wall, () => mono);
  assert.ok(lease.refresh(90_000));
  for (let count = 0; count < 8; count++) {
    wall += 60_000;
    mono += 60_000;
    assert.ok(lease.refresh(90_000));
  }
  mono += 90_000;
  assert.equal(lease.remaining(),0);
  assert.equal(lease.refresh(90_000),false);
  mono -= 1;
  assert.equal(lease.refresh(90_000),false);
});

test('补查被打断时，不把实时到达的新消息误当作已确认的新检查点', async () => {
  const { db, store, open } = await fixture('resume');
  db.prepare('INSERT INTO inbox_conversations(account,conversation,peer,sec_uid,checkpoint,checkpoint_at) VALUES(?,?,?,?,?,?)')
    .run(account,conversationId,'22',contact.secUid,'100',time);
  store.peers([contact]);
  store.receive(row('102', time + 2));
  assert.deepEqual(open().checkpoints(), {[conversationId]:'100'});
  store.receive(row('101', time + 1, {historical:true}));
  store.history({status:'complete',coverage:{[conversationId]:true}}, {[conversationId]:'100'});
  assert.deepEqual(open().checkpoints(), {[conversationId]:'102'});
  assert.equal(db.prepare("SELECT disposition FROM inbox_messages WHERE server_id='101'").get().disposition,'new');
  db.close();
});

test('旧签名主动私信允许按本账号已确认的原始平台回执归因', async () => {
  const { db, store, messages } = await fixture('resume');
  db.prepare('UPDATE leads SET detail=? WHERE job=1').run(JSON.stringify({channel:'private_message',delivery:'verified',receipt:'101'}));
  store.peers([contact]);
  store.receive(row('101', time+1, {direction:'out'}));
  assert.deepEqual(messages(), [['101','program','test text']]);
  assert.equal(db.prepare('SELECT other_until FROM inbox_conversations').get().other_until,null);
  db.close();
});

test('已启动的存储实例拒绝写入变更后的设置版本', async () => {
  const { db, store, messages } = await fixture();
  store.peers([contact]);
  db.exec('UPDATE inbox_settings SET version=version+1');
  assert.throws(() => store.receive(row('101')), /settings_changed/);
  assert.deepEqual(messages(), []);
  db.close();
});

test('监听进程收到控制行安全退出，未核验时拒绝启动监听', {timeout:8000}, async () => {
  const profile = await mkdtemp(join(tmpdir(),'clawer-a3-protocol-'));
  try {
    for (const [input, exit, status] of [['stop',0,'stopped'],['account_paused',1,'account_paused'],
      ['inbox_in_use',1,'inbox_in_use'],['authorization_lost',1,'authorization_lost'],
      ['network_interrupted',1,'network_interrupted'],['{"op":"listen","leaseMs":60000}',1,'authorization_lost']]) {
      const child = spawn(process.execPath,[fileURLToPath(new URL('./dist/worker.js',import.meta.url)),profile,'--inbox',local,account],
        {stdio:['pipe','pipe','pipe'], timeout:1000, killSignal:'SIGKILL'});
      const closed = once(child,'close');
      let output = '', error = '';
      child.stdout.on('data', data => output += data);
      child.stderr.on('data', data => error += data);
      child.stdin.on('error', () => {});
      child.stdin.end(input+'\n');
      try {
        assert.deepEqual(await closed,[exit,null]);
        assert.equal(error.trim(),'');
        assert.equal(output.trim(),status);
        assert.equal(child.exitCode,exit);
      } finally {
        if (child.exitCode === null && child.signalCode === null) {
          child.kill('SIGKILL');
          await closed;
        }
      }
    }
    assert.deepEqual(await readdir(profile),[]);
  } finally {
    await rm(profile,{recursive:true,force:true});
  }
});
