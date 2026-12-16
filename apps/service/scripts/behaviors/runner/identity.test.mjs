import { test } from 'node:test';
import assert from 'node:assert/strict';
import { identityFromSelfResponse } from './dist/identity.js';
import { kuaishouSelfIdentity } from './dist/local-login.js';
import { matchedLiveOwner } from './dist/kuaishou-live-owner.js';

test('抖音核验只接受成功的官方本人资料，拒绝游客和被访问用户', () => {
  const self = 'https://www.douyin.com/aweme/v1/web/user/profile/self/';
  const response = { status_code: 0, user: { uid: '123', nickname: '用户' } };
  const parse = (url, data) => identityFromSelfResponse('douyin', url, data);
  assert.equal(parse(self, response)?.web_id, '123');
  assert.equal(parse(self.replace('self', 'other'), response), null);
  assert.equal(parse(self.replace('www.douyin.com', 'example.com'), response), null);
  assert.equal(parse(self, { ...response, status_code: 1 }), null);
  assert.equal(parse(self, { ...response, user: { ...response.user, guest: true } }), null);
  assert.equal(parse(self, { ...response, user: { ...response.user, uid: '0' } }), null);
});

test('快手核验需要当前站点身份与本人资料一致', () => {
  const data = { result: 1, user: { userId: 123, eid: 'abc', userName: '用户' } };
  const cookie = { domain: '.kuaishou.com', expires: -1, name: 'userId', value: '123' };
  assert.equal(kuaishouSelfIdentity(data, [cookie], null)?.identity.web_id, 'abc');
  assert.equal(kuaishouSelfIdentity(data, [cookie], '456'), null);
  assert.equal(kuaishouSelfIdentity(data, [{ ...cookie, expires: 1 }], null), null);
  assert.equal(kuaishouSelfIdentity(data, [{ ...cookie, value: '456' }], null), null);
});

test('快手直播身份存在冲突时拒绝采集', () => {
  const live = (ownerInfo) => matchedLiveOwner({ result: 1, ownerInfo }, 'abc', '123');
  assert.equal(live({ id: '789', eid: 'abc', userId: '123' }), '789');
  assert.equal(live({ id: '789', eid: 'abc', userId: '456' }), null);
  assert.equal(live({ id: '789' }), null);
});
