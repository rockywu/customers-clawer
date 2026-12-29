import assert from 'node:assert/strict';
import { test } from 'node:test';

test('刷新错误保留可操作提示，不展示底层诊断', async () => {
  const { workspaceError } = await import('../src/workspace/workspaceError.ts');
  assert.equal(workspaceError('软件会话已失效，请重新登录。', 'refresh'), '登录已过期，请重新登录后再刷新。');
  assert.equal(workspaceError(new Error('SQLITE_BUSY: /private/data'), 'refresh'), '暂时读不到最新数据，可以重试刷新。');
  assert.match(workspaceError('ipc error: request lost', 'action', '启动任务'), /启动任务.*刷新.*不要重复/);
});

test('账号策略拦住启动时显示明确原因，不提示重复启动', async () => {
  const { workspaceError } = await import('../src/workspace/workspaceError.ts');
  for (const reason of ['该账号已被管理员停用', '本次同步未返回该平台账号，请重新同步后重试。',
    '平台账号同步失败，请检查服务连接后重试。', '该账号今日不允许采集线索。']) {
    assert.equal(workspaceError(reason, 'action', '启动任务'), reason);
  }
});

test('刷新失败后仍轮询，重试成功会清除错误，多次触发只读一次', async () => {
  const { createWorkspaceRefresh } = await import('../src/workspace/workspaceRefresh.ts');
  const states = [];
  let reads = 0;
  let recovered;
  const success = new Promise(resolve => { recovered = resolve; });
  const refresh = createWorkspaceRefresh(async () => {
    if (++reads === 1) throw new Error('first request failed');
  }, {
    interval: 5,
    onResult: error => { states.push(error?.message); if (!error) recovered(); },
  });
  let deadline;
  try {
    await Promise.all([refresh.run(), refresh.run()]);
    assert.equal(reads, 1);
    await Promise.race([success, new Promise((_, reject) => { deadline = setTimeout(() => reject(new Error('刷新未恢复')), 500); })]);
    assert.deepEqual(states, ['first request failed', undefined]);
  } finally {
    clearTimeout(deadline);
    refresh.stop();
  }
});

test('读取超时先提示，不堆积调用；原请求返回后自动刷新', { timeout: 1000 }, async () => {
  const { createWorkspaceRefresh } = await import('../src/workspace/workspaceRefresh.ts');
  const { promise: original, resolve: finishOriginal } = Promise.withResolvers();
  const { promise: nextResult, resolve: finishNext } = Promise.withResolvers();
  const reports = [];
  let reads = 0;
  const refresh = createWorkspaceRefresh(async () => {
    if (++reads === 1) await original;
  }, {
    interval: 100,
    timeout: 5,
    onResult: error => { reports.push(error?.message); if (!error) finishNext(); },
  });
  try {
    await refresh.run();
    assert.deepEqual(reports, ['WORKSPACE_REFRESH_TIMEOUT']);
    await refresh.run();
    assert.equal(reads, 1);
    finishOriginal();
    await nextResult;
    assert.equal(reads, 2);
    assert.deepEqual(reports, ['WORKSPACE_REFRESH_TIMEOUT', undefined]);
  } finally {
    refresh.stop();
    finishOriginal();
  }
});
