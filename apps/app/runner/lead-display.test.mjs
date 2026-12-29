import { test } from 'node:test';
import assert from 'node:assert/strict';
import { highlightLeadComment, leadTime, leadRegion, leadDateBounds, leadStats, parseLeadSearch } from '../src/workspace/leadDisplay.ts';

test('一句话搜索只解析支持的日期、下限、任务、账号与关键词', () => {
  assert.deepEqual(parseLeadSearch('今天 80 分以上'), { day: 'today', min: 80 });
  assert.deepEqual(parseLeadSearch('昨天任务 #42，装修小王账号，提到「能上门吗」', {
    tasks: [42], accounts: [{ id: 'account-1', name: '装修小王' }, { id: 'account-2', name: '小王' }],
  }), { day: 'yesterday', task: '42', account: 'account-1', q: '能上门吗' });
  assert.deepEqual(parseLeadSearch('最近 3 天问过报价的客户'), { day: '3d', q: '价,钱,报价,预算,费用' });
  assert.deepEqual(parseLeadSearch('最近七天的高分客户'), { day: '7d', min: 80 });
  assert.deepEqual(parseLeadSearch('本周 ０ 分以上'), { day: 'week' });
  assert.deepEqual(parseLeadSearch('80 分以下、任务 #999、发送消息', { tasks: [42] }), {});
  assert.deepEqual(parseLeadSearch('最低 8 分'), { min: 8 });
  assert.deepEqual(parseLeadSearch('1000 分以上'), {});
});

test('汇总跳过缺分记录但保留真实零分，日期以本地日历为准', () => {
  assert.deepEqual(leadStats([{ detail: { fit: { total: 80 } } }, { detail: { score: 3 } }, { detail: { fit: { total: 0 } } }]),
    { count: 3, scored: 2, high: 1, average: 40 });
  assert.deepEqual(leadStats([{ detail: { score: 3 } }]), { count: 1, scored: 0, high: 0, average: null });
  const now = new Date(2026, 11, 20, 13, 22);
  assert.deepEqual(leadDateBounds('week', now), [+new Date(2026, 11, 14), +new Date(2026, 11, 21)]);
  assert.deepEqual(leadDateBounds('yesterday', now), [+new Date(2026, 11, 19), +new Date(2026, 11, 20)]);
  assert.equal(leadDateBounds('invalid', now), undefined);
});

test('只高亮在原评论与依据或需求里共同出现的原文片段', () => {
  assert.deepEqual(highlightLeadComment('求报价，在杭州', ['客户问过报价', '杭州装修']), [
    { text: '求', hit: false }, { text: '报价', hit: true }, { text: '，在', hit: false }, { text: '杭州', hit: true },
  ]);
  assert.deepEqual(highlightLeadComment('<b>原话</b>', []), [{ text: '<b>原话</b>', hit: false }]);
});

test('评论时间按本地时区展示到秒，缺失时不借用采集时间或筛选属地', () => {
  const time = new Date(2026, 11, 23, 1, 9, 23);
  assert.equal(leadTime(time.toISOString()), '2026-12-23 01:09:23');
  assert.equal(leadTime(+time, true), '12-23 01:09');
  assert.equal(leadTime(null), '未记录');
  assert.equal(leadTime('invalid'), '时间不明');
  assert.equal(leadRegion({}), '未记录');
  assert.equal(leadRegion({detail: {commentRegion: null}}), '未知');
  assert.equal(leadRegion({detail: {commentRegion: '上海'}}), '上海');
});

test('同一平台按客户标识保留所有来源，异平台、同名和缺标识不能误合并', async () => {
  const { customerSources, customerKey, contactState } = await import('../src/workspace/leadDisplay.ts');
  const rows = [
    {id: 5, platform: 'douyin', subject: '11', name: '甲', task: 3},
    {id: 4, platform: 'douyin', subject: '11', name: '乙', task: 1},
    {id: 3, platform: 'kuaishou', subject: '11', name: '甲'},
    {id: 2, platform: 'douyin', name: '甲'},
    {id: 1, platform: 'douyin', name: '甲'},
  ];
  const groups = customerSources(rows);
  assert.equal(groups.size, 4);
  assert.deepEqual(groups.get(customerKey(rows[0])).map(r => r.task), [3, 1]);
  assert.equal(contactState(rows[0]), 'untouched');
  assert.equal(contactState({localReply: {text: '草稿'}}), 'local');
  assert.equal(contactState({localReply: {text: '草稿'}, detail: {delivery:'unknown'}}), 'unknown');
  assert.equal(contactState({ detail: {delivery:'unknown'} }), 'unknown');
  assert.equal(contactState({ confirmedAt: 1, detail: {delivery:'unknown'} }), 'confirmed');
  assert.equal(contactState({ confirmedAt: 1, detail: {delivery:'verified'} }), 'verified');
});
