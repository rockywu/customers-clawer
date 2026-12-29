import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import assert from 'node:assert/strict';
import { deliveryLedger, dayKey } from './dist/delivery-ledger.js';

function createPolicies(db) {
  db.exec(`CREATE TABLE platform_account_policies(account_id TEXT PRIMARY KEY, server_id TEXT, paused INTEGER, reason TEXT,
    lead INTEGER, comment INTEGER, message INTEGER, interval_min INTEGER, interval_max INTEGER, revision INTEGER);
    CREATE TABLE keyword_entries(kind TEXT,platform TEXT,text TEXT);`);
}

test('current platform words block saving drafts and a word added while reserving blocks sending', async () => {
  const db = new DatabaseSync(':memory:');
  try {
    createPolicies(db);
    db.exec(`CREATE TABLE workspace_meta(key TEXT PRIMARY KEY,value TEXT NOT NULL);
      CREATE TABLE deliveries(platform TEXT,owner TEXT,subject TEXT,job INTEGER,PRIMARY KEY(platform,owner,subject));
      CREATE TABLE leads(job INTEGER,subject TEXT,comment_id TEXT,comment TEXT,detail TEXT,workflow_pending INTEGER);
      INSERT INTO platform_account_policies VALUES('local','server',0,'',200,50,50,50,100,1);
      INSERT INTO leads VALUES(1,'s','c','question','{"contentId":"work"}',1);
      INSERT INTO keyword_entries VALUES('forbidden','douyin','not allowed'),('forbidden','xhs','ok reply');`);
    const candidate = { subject: 's', id: 'c', text: 'question', item: 'work' };
    let reserving = false;
    const ledger = deliveryLedger(db, '1', 'douyin',
      { channel: 'comment_reply', mode: 'keyword', ai: { send: true, strict: false, forbidden: 'private offer' } },
      true, async () => {
        if (reserving) db.exec("INSERT INTO keyword_entries VALUES('forbidden','','ok reply')");
        return 'owner';
      }, 'local');
    await assert.rejects(ledger.draft(candidate, 'NOT   Allowed today'), /REPLY_BLOCKED/);
    await assert.rejects(ledger.draft(candidate, 'PRIVATE   OFFER today'), /REPLY_BLOCKED/);
    await ledger.draft(candidate, 'ok   reply');
    reserving = true;
    await assert.rejects(ledger.reserve(candidate, 'ok   reply'), /REPLY_BLOCKED/);
    assert.equal(db.prepare('SELECT count(*) AS total FROM deliveries').get().total, 0);
    assert.equal(db.prepare("SELECT json_extract(detail,'$.delivery') AS state FROM leads").get().state, 'blocked');
    assert.equal(db.prepare("SELECT json_extract(detail,'$.draft') AS draft FROM leads").get().draft, null);
  } finally {
    db.close();
  }
});

test('daily budget switches at midnight in Shanghai', () => {
  assert.equal(dayKey(Date.parse('2026-12-31T15:59:59Z')), 'delivery-day:2026-12-31');
  assert.equal(dayKey(Date.parse('2026-12-31T16:00:00Z')), 'delivery-day:2027-01-01');
});

test('account policy is read for every reservation without widening the existing daily cap', async () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(`CREATE TABLE leads(job INTEGER,subject TEXT,comment_id TEXT,comment TEXT,detail TEXT,workflow_pending INTEGER DEFAULT 0);
      CREATE TABLE workspace_meta(key TEXT PRIMARY KEY,value TEXT NOT NULL);
      CREATE TABLE deliveries(platform TEXT,owner TEXT,subject TEXT,job INTEGER,PRIMARY KEY(platform,owner,subject));`);
    createPolicies(db);
    db.exec(`INSERT INTO platform_account_policies VALUES('local','server',0,'',200,0,1,120,120,1),
      ('other-local','other-server',0,'',200,1,1,120,120,1)`);
    const daily = dayKey(Date.now());
    db.prepare('INSERT INTO workspace_meta VALUES(?,?)').run(daily, '48');
    const candidate = { subject: 'subject', id: 'comment', text: 'question', item: 'work' };
    const add = db.prepare('INSERT INTO leads VALUES(1,?,?,?,?,0)');
    for (const subject of ['subject', 'second', 'third'])
      add.run(subject, candidate.id, candidate.text, JSON.stringify({ contentId: candidate.item }));
    const make = (channel, account = 'local', owner = 'owner') => deliveryLedger(db, '1', 'douyin',
      { channel, mode: 'keyword', ai: { send: true, strict: false, forbidden: '' } }, true, async () => owner, account);
    const comment = make('comment_reply');
    const message = make('private_message');
    const legacy = db.prepare('INSERT INTO workspace_meta VALUES(?,?)');
    legacy.run('delivery-next:douyin:owner', String(Date.now() + 20_000));
    assert.ok(message.remainingDelay('owner') > 0);
    db.exec("DELETE FROM workspace_meta WHERE key='delivery-next:douyin:owner'");
    await comment.draft(candidate, 'reply');
    await assert.rejects(comment.reserve(candidate, 'reply'), /DELIVERY_ACCOUNT_LIMIT/);
    assert.equal(db.prepare('SELECT count(*) AS n FROM deliveries').get().n, 0);
    assert.equal(db.prepare('SELECT value FROM workspace_meta WHERE key=?').get(daily).value, '48');
    const second = { ...candidate, subject: 'second' };
    await message.draft(second, 'reply');
    const before = Date.now();
    await message.reserve(second, 'reply');
    assert.equal(db.prepare('SELECT value FROM workspace_meta WHERE key=?').get(`${daily}:server:message`).value, '1');
    db.exec('UPDATE platform_account_policies SET message=2, comment=1, revision=2');
    assert.ok(message.remainingDelay('owner') > 0);
    assert.ok(comment.remainingDelay('owner') > 0);
    await assert.rejects(comment.reserve(candidate, 'reply'), /DELIVERY_INTERVAL/);
    assert.equal(make('comment_reply', 'other-local', 'other-owner').remainingDelay('other-owner'), 0);
    assert.equal(db.prepare('SELECT count(*) AS n FROM deliveries').get().n, 1);
    assert.equal(db.prepare('SELECT value FROM workspace_meta WHERE key=?').get(`${daily}:server:comment`), undefined);
    const next = Number(db.prepare('SELECT value FROM workspace_meta WHERE key=?').get('delivery-next:server').value);
    assert.ok(next >= before + 120_000 && next <= Date.now() + 120_000);
    db.exec("UPDATE workspace_meta SET value='0' WHERE key='delivery-next:server'");
    await comment.reserve(candidate, 'reply');
    assert.equal(db.prepare('SELECT value FROM workspace_meta WHERE key=?').get(`${daily}:server:comment`).value, '1');
    await assert.rejects(message.reserve(second, 'reply'), /DELIVERY_DUPLICATE/);
    db.exec('UPDATE platform_account_policies SET paused=1, revision=3');
    const third = { ...candidate, subject: 'third' };
    await message.draft(third, 'reply');
    await assert.rejects(message.reserve(third, 'reply'), /ACCOUNT_PAUSED/);
    db.exec('UPDATE platform_account_policies SET paused=0, message=1, revision=4');
    await assert.rejects(message.reserve(third, 'reply'), /DELIVERY_ACCOUNT_LIMIT/);
    db.exec('UPDATE platform_account_policies SET message=2, revision=5');
    await assert.rejects(message.reserve(third, 'reply'), /DELIVERY_DAILY_LIMIT/);
    db.exec('DELETE FROM platform_account_policies');
    await assert.rejects(message.reserve(third, 'reply'), /ACCOUNT_POLICY_MISSING/);
    assert.equal(db.prepare('SELECT value FROM workspace_meta WHERE key=?').get(daily).value, '50');
    assert.equal(db.prepare('SELECT count(*) AS n FROM deliveries').get().n, 2);
    assert.equal(db.prepare("SELECT json_extract(detail,'$.delivery') AS state FROM leads WHERE subject='third'").get().state, 'draft');
  } finally {
    db.close();
  }
});

test('draft, reservation, uncertain and confirmed are distinct; never resend after lost confirmation', async () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(`CREATE TABLE leads(job INTEGER,subject TEXT,comment_id TEXT,comment TEXT,detail TEXT,workflow_pending INTEGER DEFAULT 0);
  CREATE TABLE workspace_meta(key TEXT PRIMARY KEY,value TEXT NOT NULL);
  CREATE TABLE deliveries(platform TEXT,owner TEXT,subject TEXT,job INTEGER,PRIMARY KEY(platform,owner,subject));`);
    createPolicies(db);
    db.exec(`INSERT INTO platform_account_policies VALUES('local','server',0,'',200,50,50,50,100,1),
      ('another','another-server',0,'',200,50,50,50,100,1)`);
    const add = db.prepare("INSERT INTO leads(job,subject,comment_id,comment,detail) VALUES(?, 's','c','question',?)");
    for (const i of [1, 2, 3])
      add.run(i, JSON.stringify({ contentId: 'work', scenario: i === 3 ? '' : 'fee' }));
    const c = { subject: 's', id: 'c', text: 'question', item: 'work' };
    const make = (job, send, manual = true, check = async () => 'owner', account = 'local') =>
      deliveryLedger(
        db,
        String(job),
        'douyin',
        { channel: 'comment_reply', mode: 'keyword', ai: { send, strict: true, forbidden: '禁止' } },
        manual,
        check,
        account,
      );
    const read = () => JSON.parse(db.prepare('SELECT detail FROM leads WHERE job=1').get().detail);
    const text = 'reply';
    await assert.rejects(make(3, true).draft(c, text), /INVALID_JOB/);
    await assert.rejects(make(1, true).draft(c, '禁止'), /REPLY_BLOCKED/);
    await make(1, false).draft(c, text);
    assert.equal(read().delivery, 'draft');
    await assert.rejects(make(1, false).reserve(c, text), /INVALID_JOB/);
    await assert.rejects(make(1, true, false).reserve(c, text), /INVALID_JOB/);
    await assert.rejects(
      make(1, true, true, async () => {
        throw Error('STOP');
      }).reserve(c, text),
      /STOP/,
    );
    await assert.rejects(make(1, true).reserve(c, 'tamper'), /INVALID_JOB/);
    assert.equal(read().delivery, 'draft');
    await make(1, true).reserve(c, text);
    assert.equal(read().delivery, 'unknown');
    assert.ok(make(1, true).remainingDelay('owner') > 0);
    assert.equal(make(1, true, true, undefined, 'another').remainingDelay('another-owner'), 0);
    assert.equal(db.prepare('SELECT value FROM workspace_meta WHERE key=?').get(dayKey(Date.now())).value, '1');
    await make(2, true).draft(c, text);
    await assert.rejects(make(2, true).reserve(c, text), /DELIVERY_DUPLICATE/);
    make(1, true).verify(c, 'accepted');
    assert.equal(read().delivery, 'verified');
    assert.equal(read().receipt, 'accepted');
    await assert.rejects(make(2, true).reserve(c, text), /DELIVERY_DUPLICATE/);
  } finally {
    db.close();
  }
});

test('blocked draft releases only its own pending lead without creating a delivery',async()=>{
  const db=new DatabaseSync(':memory:');
  try {
    db.exec(`CREATE TABLE leads(job INTEGER,subject TEXT,comment_id TEXT,comment TEXT,detail TEXT,workflow_pending INTEGER);
      INSERT INTO leads VALUES(1,'s','c','question','{"contentId":"work"}',1)`);
    const c={subject:'s',id:'c',text:'question',item:'work'};
    const make=send=>deliveryLedger(db,'1','douyin',{channel:'comment_reply',ai:{send}},true,async()=>'owner','local');
    await assert.rejects(make(true).blockDraft(c),/INVALID_JOB/);
    await assert.rejects(make(false).blockDraft({...c,item:'wrong'}),/INVALID_JOB/);
    await make(false).blockDraft(c);
    const row=db.prepare('SELECT detail,workflow_pending FROM leads').get();
    assert.equal(row.workflow_pending,0);
    assert.deepEqual(JSON.parse(row.detail),{contentId:'work',delivery:'blocked'});
    await assert.rejects(make(false).blockDraft(c),/INVALID_JOB/);
  } finally {db.close();}
});
