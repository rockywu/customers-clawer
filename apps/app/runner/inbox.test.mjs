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
  return {db, open, store:open(), recordOutbound, advance: ms => now += ms,
    messages: () => db.prepare('SELECT server_id, disposition, body FROM inbox_messages ORDER BY server_id').all().map(Object.values)};
}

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
