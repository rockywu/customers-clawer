import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickerBridge } from './dist/browse.js';
import { douyinLiveReturnState, douyinPickerTarget, targetPickerTransientStatus } from '../../service/scripts/behaviors/runner/dist/douyin-target-picker.js';
const pickerTarget = (mode, url) => douyinPickerTarget(mode, url) ?? '';
test('同行仅选择抖音主页，拒绝本人、作品浮层和混淆域名', () => {
  assert.equal(pickerTarget('peer','https://www.douyin.com/user/a_bc-0/?from=search'), 'https://www.douyin.com/user/a_bc-0');
  for (const url of ['http://www.douyin.com/user/a', 'https://www.douyin.com/user/self',
    'https://name@www.douyin.com/user/a', 'https://www.douyin.com/user/a?modal_id=1',
    'https://www.douyin.com/user/a?vid=2', 'https://www.douyin.com/user/a%2Fb',
    'https://www.douyin.com.example.com/user/a', 'https://live.douyin.com/123']) assert.equal(pickerTarget('peer',url),'');
});
test('直播不接受搜索结果、非数字房间或其他域名', () => {
  assert.equal(pickerTarget('live','https://live.douyin.com/123?from=search'),'https://live.douyin.com/123');
  for (const url of ['https://www.douyin.com/search/123','https://live.douyin.com/a','https://live.douyin.com/123/456','https://live.douyin.com:8800/123']) assert.equal(pickerTarget('live',url),'');
});

test('直播间直接退到首页才恢复原搜索，其他导航取消返回意图', () => {
  const room = douyinLiveReturnState('idle','https://live.douyin.com/123');
  assert.equal(room, 'room');
  const home = 'https://www.douyin.com/';
  assert.equal(douyinLiveReturnState(room,home),'restore');
  for (const url of [home + '?modal_id=1',home + 'user/abc',home + 'search/abc','https://www.douyin.com.example.org/']) {
    assert.equal(douyinLiveReturnState(douyinLiveReturnState(room,url),home),'idle');
  }
});
test('只对临时网关错误重试，不能自动重试账号或平台拒绝', () => {
  for (const status of [502,503,504]) assert.equal(targetPickerTransientStatus(status), true);
  for (const status of [401,403,429]) assert.equal(targetPickerTransientStatus(status), false);
});
test('同地址刷新、换房或暂不可选均作废旧点击，当前点击只消费一次', () => {
  let offer;
  const bridge = pickerBridge(line => {
    assert.ok(line.startsWith('picker:'));
    offer = JSON.parse(line.slice(7));
  });
  const room = 'https://live.douyin.com/123';
  bridge.offer(room,1);
  const first = offer.token;
  bridge.command('pick:' + first);
  assert.equal(bridge.offer(room,2),false);
  assert.notEqual(offer.token,first);
  bridge.command('pick:' + first);
  assert.equal(bridge.offer(room,2),false);
  bridge.command('pick:' + offer.token);
  assert.equal(bridge.offer('',2),false);
  assert.equal(offer.token,'');
  bridge.offer(room,2);
  bridge.command('pick:' + offer.token);
  assert.equal(bridge.offer(room+'4',3),false);
  bridge.command('pick:' + offer.token);
  assert.equal(bridge.offer(room+'4',3),true);
  assert.equal(bridge.offer(room+'4',3),false);
});
test('不能确认与当前候选不符的链接', async () => {
  const bridge = pickerBridge(() => {});
  bridge.offer('https://live.douyin.com/123',1);
  await assert.rejects(bridge.confirm('https://live.douyin.com/456',undefined,AbortSignal.timeout(1000)),/BROWSE_CHANGED/);
});
