import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import assert from 'node:assert/strict';
import { deliveryLedger, dayKey } from './dist/delivery-ledger.js';

test('daily budget switches at midnight in Shanghai', () => {
  assert.equal(dayKey(Date.parse('2026-12-31T15:59:59Z')), 'delivery-day:2026-12-31');
  assert.equal(dayKey(Date.parse('2026-12-31T16:00:00Z')), 'delivery-day:2027-01-01');
});

test('draft, reservation, uncertain and confirmed are distinct; never resend after lost confirmation', async () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(`CREATE TABLE leads(job INTEGER,subject TEXT,comment_id TEXT,comment TEXT,detail TEXT,workflow_pending INTEGER DEFAULT 0);
  CREATE TABLE workspace_meta(key TEXT PRIMARY KEY,value TEXT NOT NULL);
  CREATE TABLE deliveries(platform TEXT,owner TEXT,subject TEXT,job INTEGER,PRIMARY KEY(platform,owner,subject));`);
    const add = db.prepare("INSERT INTO leads(job,subject,comment_id,comment,detail) VALUES(?, 's','c','question',?)");
    for (const i of [1, 2, 3])
      add.run(i, JSON.stringify({ contentId: 'work', scenario: i === 3 ? '' : 'fee' }));
    const c = { subject: 's', id: 'c', text: 'question', item: 'work' };
    const make = (job, send, manual = true, check = async () => 'owner') =>
      deliveryLedger(
        db,
        String(job),
        'douyin',
        { channel: 'comment_reply', mode: 'keyword', ai: { send, strict: true, forbidden: '禁止' } },
        manual,
        check,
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
    assert.equal(make(1, true).remainingDelay('another-owner'), 0);
    assert.equal(db.prepare("SELECT value FROM workspace_meta WHERE key GLOB 'delivery-day:*'").get().value, '1');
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
    const make=send=>deliveryLedger(db,'1','douyin',{channel:'comment_reply',ai:{send}},true,async()=>'owner');
    await assert.rejects(make(true).blockDraft(c),/INVALID_JOB/);
    await assert.rejects(make(false).blockDraft({...c,item:'wrong'}),/INVALID_JOB/);
    await make(false).blockDraft(c);
    const row=db.prepare('SELECT detail,workflow_pending FROM leads').get();
    assert.equal(row.workflow_pending,0);
    assert.deepEqual(JSON.parse(row.detail),{contentId:'work',delivery:'blocked'});
    await assert.rejects(make(false).blockDraft(c),/INVALID_JOB/);
  } finally {db.close();}
});
