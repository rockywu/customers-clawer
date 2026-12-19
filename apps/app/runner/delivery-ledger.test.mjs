import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import assert from 'node:assert/strict';
import { deliveryLedger } from './dist/delivery-ledger.js';

test('draft, reservation, uncertain and confirmed are distinct; never resend after lost confirmation', async () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(`CREATE TABLE leads(job INTEGER,subject TEXT,comment_id TEXT,comment TEXT,detail TEXT,workflow_pending INTEGER DEFAULT 0);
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
