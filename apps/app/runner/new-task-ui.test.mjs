import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { preview } from 'vite';

test('新建任务：六个入口共用筛选流程', { timeout: 40000 }, async (suite) => {
  const server = await preview({ configFile: false, preview: { host: '127.0.0.1', port: 0 } });
  let browser;
  try {
    const url = server.resolvedUrls.local[0];
    browser = await chromium.launch({ channel: 'chrome', timeout: 7000, args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
    await page.route('**/*', route => route.request().url().startsWith(url) ? route.continue() : route.abort());
    page.setDefaultTimeout(2500);
    page.setDefaultNavigationTimeout(5000);
    await page.addInitScript(() => {
      window.isTauri = true;
      window.calls = [];
      window.actions = [];
      const accounts = [
        { id: 'a', platform: 'douyin', name: '已核验账号', state: 'ok', verified: 1, handle: 'home_design' },
        { id: 'b', platform: 'douyin', name: '待核验账号', state: 'unverified', verified: 0 },
        { id: 'c', platform: 'douyin', name: '备用账号', state: 'running', verified: 1 },
        { id: 'd', platform: 'douyin', name: '待人工验证账号', state: 'captcha', verified: 1 },
        { id: 'e', platform: 'douyin', name: '登录失效账号', state: 'relogin', verified: 1 },
        { id: 'f', platform: 'douyin', name: '已核验测试号', state: 'ok', verified: 1, remark: '家装账号' },
        { id: 'g', platform: 'douyin', name: '已停用账号', state: 'ok', verified: 1,
          policy: { paused: true, reason: '管理员正在复核账号', limits: { lead: 8, comment: 5, message: 3 }, used: { lead: 2, comment: 1, message: 0 } } },
      ].map(account => ({ color: 0, today: 0, cap: 10, handle: '', remark: '', ...account }));
      const schedules = [{
        id: 'rule-1', name: '早间家装', platform: 'douyin', mode: 'peer', target: 15, source: 'https://www.douyin.com/user/local',
        accounts: ['a'], enabled: true, jitter: 0, missed: 'skip', grace: 30, conflict: 'wait', last: null,
        rule: { type: 'daily', times: ['09:00'], weekdays: [], every: 120, from: '', to: '', at: '' },
        words: '旧评论条件', ai: { target: '主动咨询报价的业主', goal: '', keywords: '', forbidden: '', strict: false, send: false,
          rules: [], profile: { version: 1, industry: '家装服务', description: '排除单纯夸赞', minimum: 70, clarity: 60 } },
      }];
      window.__TAURI_INTERNALS__ = { metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } }, invoke: async (cmd, args) => {
        if (cmd === 'software_session') return { username: 'test', sessionId: 'local' };
        if (cmd === 'snapshot') return { accounts, tasks: [], leads: [], runs: [], schedules, settings: { windows: 1 } };
        if (cmd === 'preview_profile') {
          window.calls.push(args.target);
          if (window.holdPreview) await new Promise(resolve => { window.releasePreview = resolve; });
          return { profile: { version: 1, industry: '家装服务', description: '询问整装报价，排除同行', minimum: 60, clarity: 40 }, missing: [], advice: '' };
        }
        if (cmd === 'workspace_action') {
          window.actions.push(args.action);
          return { tasks: [1], failures: [] };
        }
        throw Error(cmd);
      } };
    });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const dialog = page.getByRole('dialog');
    const button = name => dialog.getByRole('button', { name, exact: true });
    const target = dialog.getByLabel('你想找什么样的客户？', { exact: true });
    const standard = dialog.getByRole('region', { name: '筛选标准', exact: true });
    const open = async () => {
      await page.goto(`${url}#/tasks?new=1`);
      await page.reload();
      await dialog.waitFor();
    };
    const enter = async (platform, mode) => {
      await button('切换').click();
      await button(`${platform} · ${mode}`).click();
    };

    await suite.test('执行账号使用勾选卡片，人数使用步进器', async () => {
      await open();
      const account = dialog.getByRole('checkbox', { name: /已核验账号/ });
      assert.equal(await account.count(), 1, '执行账号应为可勾选的卡片');
      assert.equal(await account.getAttribute('aria-checked'), 'true');
      await account.getByText('@home_design', { exact: true }).waitFor();
      const running = dialog.getByRole('checkbox', { name: /备用账号/ });
      await running.getByText('运行中 · 请等当前任务结束后再手动启动', { exact: true }).waitFor();
      await running.press('Space');
      assert.equal(await running.getAttribute('aria-checked'), 'true');
      await running.press('Space');
      const needsVerification = dialog.getByRole('checkbox', { name: /待人工验证账号.*需人工验证/ });
      await needsVerification.press('Space');
      assert.equal(await needsVerification.getAttribute('aria-checked'), 'true');
      await needsVerification.press('Space');
      assert.equal(await needsVerification.getAttribute('aria-checked'), 'false');
      assert.ok(await dialog.getByRole('checkbox', { name: /登录失效账号.*需重新登录/ }).isDisabled());
      await dialog.getByRole('checkbox', { name: /已核验测试号.*家装账号/ }).waitFor();
      const increase = button('增加人数');
      const decrease = button('减少人数');
      const count = dialog.getByRole('spinbutton', { name: '每个账号的目标线索数' });
      await increase.click();
      await dialog.getByText('1 个账号，找 40 人', { exact: true }).waitFor();
      await decrease.click();
      await dialog.getByText('1 个账号，找 30 人', { exact: true }).waitFor();
      assert.deepEqual(await dialog.getByRole('list', { name: '任务摘要' }).getByRole('listitem').allTextContents(),
        ['抖音 · 关键词找客', 'AI 筛选 · 待确认标准', '1 个账号 × 30 人', '只保存客户']);
      await count.fill('6');
      await decrease.click();
      assert.equal(await count.inputValue(), '1');
      assert.ok(await decrease.isDisabled());
      await count.fill('9996');
      await increase.click();
      assert.equal(await count.inputValue(), '10000');
      assert.ok(await increase.isDisabled());
    });

    await suite.test('停用账号显示原因，使用账号链接也不能选来新建任务', async () => {
      await page.goto(`${url}#/accounts?open=g`);
      const detail = page.getByRole('dialog', { name: '账号详情', exact: true });
      await detail.getByRole('status').getByText('该账号已被管理员停用：管理员正在复核账号', { exact: true }).waitFor();
      assert.equal(await detail.getByRole('button', { name: '用此账号开始获客', exact: true }).count(), 0);
      await page.goto(`${url}#/tasks?new=1&pf=douyin&acc=g`);
      const stopped = dialog.getByRole('checkbox', { name: '已停用账号 该账号已被管理员停用', exact: true });
      assert.ok(await stopped.isDisabled());
      assert.equal(await stopped.getAttribute('aria-checked'), 'false');
      assert.equal(await dialog.getByRole('checkbox', { checked: true }).count(), 0);
      await target.fill('找正在问施工报价的业主');
      await target.blur();
      await standard.waitFor();
      assert.ok(await button('确认筛选标准并开始获客').isDisabled());
      assert.deepEqual(await page.evaluate(() => window.actions), []);
    });

    await suite.test('切换六个入口，均保留同一个主输入', async () => {
      await open();
      for (const platform of ['抖音', '快手']) for (const mode of ['关键词找客', '同行找客', '直播找客']) {
        await enter(platform, mode);
        await target.waitFor();
        assert.equal(await target.count(), 1);
        assert.equal(await target.getAttribute('required'), '');
        assert.equal(await dialog.getByRole('button', {name: /不用 AI|改用 AI/}).count(), 0);
        await dialog.locator('header').getByText(`${platform} · ${mode}`, { exact: true }).waitFor();
      }
      await page.waitForURL('**/#/tasks?new=1&pf=kuaishou&way=live');
      await page.reload();
      await dialog.locator('header').getByText('快手 · 直播找客').waitFor();
      await page.goBack();
      await dialog.locator('header').getByText('快手 · 同行找客').waitFor();
      await page.goForward();
      await dialog.locator('header').getByText('快手 · 直播找客').waitFor();
    });

    await suite.test('失焦整理；改原话作废；查看标准不创建任务', async () => {
      await open();
      await target.fill('找正在比较整装报价的业主');
      assert.deepEqual(await page.evaluate(() => window.calls), []);
      await target.blur();
      await standard.waitFor();
      assert.match(await standard.innerText(), /家装服务/);
      await target.fill('找正在咨询设计师的业主');
      await standard.waitFor({ state: 'hidden' });
      await dialog.getByText(/旧的筛选标准已作废/).waitFor();
      await page.evaluate(() => { window.holdPreview = true; });
      await button('查看筛选标准').click();
      await page.waitForFunction(() => window.calls.length === 2 && !!window.releasePreview);
      await page.evaluate(() => window.releasePreview());
      await standard.waitFor();
      assert.deepEqual(await page.evaluate(() => window.actions), []);
    });

    await suite.test('同行链接必填，旧评论条件不再出现', async () => {
      await open();
      assert.doesNotMatch(await dialog.innerText(), /评论关键词/);
      await enter('抖音', '同行找客');
      await dialog.getByText('请填写同行主页链接。', { exact: true }).waitFor();
      const source = dialog.getByRole('textbox', { name: /同行主页链接/ });
      await source.fill('https://www.douyin.com/user/123/extra');
      await source.blur();
      await dialog.getByText('请填写有效的抖音同行主页链接。', { exact: true }).waitFor();
      await source.fill('https://www.douyin.com/user/abc_123');
      await source.blur();
      assert.equal(await dialog.getByRole('alert').count(), 0);
      await target.fill('找想装修的业主');
      await target.blur();
      await standard.waitFor();
      await source.fill('');
      await button('确认筛选标准并开始获客').click();
      await dialog.getByRole('alert').filter({ hasText: '请填写同行主页链接。' }).waitFor();
      assert.deepEqual(await page.evaluate(() => window.actions), []);
    });

    await suite.test('执行账号、渠道和直播限制；仅明确确认后提交', async () => {
      await open();
      await target.fill('找正在问施工报价的业主');
      await target.blur();
      await standard.waitFor();
      assert.ok(await dialog.getByRole('checkbox', { name: /待核验账号/ }).isDisabled());
      await button('更改').click();
      await button('生成草稿').click();
      const channels = dialog.getByRole('group', { name: '回复渠道' }).getByRole('button');
      assert.deepEqual(await channels.allTextContents(), ['私信', '回复原评论']);
      const limit = dialog.getByLabel('每个作品最多自动发送人数');
      assert.equal(await limit.count(), 0);
      await button('自动发送').click();
      assert.equal(await limit.inputValue(), '1');
      assert.equal(await limit.locator('option').count(), 50);
      await limit.selectOption('50');
      await button('确认标准并开始获客，自动发私信').waitFor();
      await button('回复原评论').click();
      await dialog.getByText('生成评论草稿，不发送').waitFor();
      await button('自动发送').click();
      await button('确认标准并开始获客，自动回复评论').waitFor();
      await dialog.getByRole('checkbox', { name: /备用账号/ }).click();
      await dialog.getByText('2 个账号，各找 30 人，分别执行').waitFor();
      await dialog.getByText('生成评论草稿，不发送').waitFor();
      assert.equal(await limit.count(), 0);
      await enter('抖音', '直播找客');
      await dialog.getByText('直播找客只保存客户，不生成回复，也不会自动发送。').waitFor();
      assert.equal(await button('自动发送').count(), 0);
      await enter('抖音', '关键词找客');
      await dialog.getByText('只保存客户，不发送消息', { exact: true }).waitFor();
      const term = dialog.getByRole('region', { name: '搜索词', exact: true }).getByRole('textbox', { name: '搜索词 1', exact: true });
      await term.fill('装修');
      assert.equal(await target.inputValue(), '找正在问施工报价的业主');
      assert.equal(await term.inputValue(), '装修');
      await button('确认筛选标准并开始获客').click();
      await page.waitForFunction(() => window.actions.length === 1);
      const [{ op, form }] = await page.evaluate(() => window.actions);
      assert.equal(op, 'start');
      assert.equal(form.words, '');
      assert.equal(form.source, '装修');
      assert.deepEqual(form.searchTerms, ['装修']);
      assert.equal(form.ai.profile.minimum, 60);
      assert.equal(form.ai.send, false);
      assert.equal(form.channel, 'manual');
      assert.deepEqual(form.accounts, ['a', 'c']);
    });

    await suite.test('定时规则可预填，刷新不会重跑整理或继承旧评论条件', async () => {
      await page.goto(`${url}#/schedules?edit=rule-1`);
      await button('按此规则新建获客任务').click();
      await page.waitForURL('**/#/tasks?new=1&fromSchedule=rule-1');
      await page.reload();
      await standard.getByText('精准 · 最低 70 分').waitFor();
      assert.equal(await target.inputValue(), '主动咨询报价的业主');
      assert.equal(await dialog.getByRole('textbox', { name: /同行主页链接/ }).inputValue(), 'https://www.douyin.com/user/local');
      assert.equal(await dialog.getByLabel('每个账号的目标线索数').inputValue(), '15');
      await dialog.getByText('只保存客户，不发送消息', { exact: true }).waitFor();
      assert.deepEqual(await page.evaluate(() => window.calls), []);
      assert.doesNotMatch(await dialog.innerText(), /旧评论条件|评论关键词/);
      await button('改为定时执行').click();
      await page.waitForURL('**/#/schedules?new=1');
      await standard.getByText('精准 · 最低 70 分').waitFor();
      await dialog.getByPlaceholder('例如：早间关键词找客').fill('新定时规则');
      await target.fill('找主动询问整装报价的业主');
      await dialog.getByText(/旧的筛选标准已作废/).waitFor();
      assert.equal(await button('保存定时任务').count(), 0);
      await button('确认筛选标准').click();
      await standard.getByText('待确认', { exact: true }).waitFor();
      assert.deepEqual(await page.evaluate(() => window.actions), []);
      await button('确认筛选标准').click();
      await standard.getByText('已确认', { exact: true }).waitFor();
      assert.deepEqual(await page.evaluate(() => window.actions), []);
      await button('保存定时任务').click();
      await page.waitForFunction(() => window.actions.length === 1);
      const [{ op, schedule }] = await page.evaluate(() => window.actions);
      assert.equal(op, 'schedule');
      assert.equal(schedule.words, '');
      assert.equal(schedule.ai.send, false);
      assert.equal(schedule.ai.profile.minimum, 60);
    });

    await suite.test('三套主题的对话框均在窗口内，主提示具有足够对比度', async () => {
      for (const [theme, label] of [['neon', '深色霓虹'], ['mono', '深色极简'], ['light', '浅色科技']]) {
        await page.goto(`${url}#/home`);
        await page.getByRole('button', { name: label, exact: true }).click();
        await open();
        assert.equal(await page.locator('html').getAttribute('data-theme'), theme);
        await target.focus();
        assert.match(await target.locator('..').evaluate(element => getComputedStyle(element).backgroundImage), /linear-gradient/);
        assert.equal(await page.locator('.new-task-scrim').evaluate(element => getComputedStyle(element).backdropFilter), 'blur(4px)');
        await target.fill('找正在比较整装报价的业主');
        await target.blur();
        await standard.waitFor();
        const { left, top, width, height } = await dialog.boundingBox().then(({ x, y, ...size }) => ({ left: x, top: y, ...size }));
        assert.ok(left >= 0 && top >= 0 && left + width <= 1440 && top + height <= 900, theme);
        const contrast = await dialog.evaluate(element => {
          const luminance = color => color.match(/[\d.]+/g).slice(0, 3).map(channel => {
            const value = Number(channel) / 255;
            return value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4;
          }).reduce((total, channel, index) => total + channel * [.2126, .7152, .0722][index], 0);
          const hint = element.querySelector('#nt-ai-hint');
          const colors = [getComputedStyle(hint).color, getComputedStyle(element).backgroundColor].map(luminance);
          return (Math.max(...colors) + .05) / (Math.min(...colors) + .05);
        });
        assert.ok(contrast >= 4.5, `${theme}: ${contrast.toFixed(2)}`);
        if (process.env.NEW_TASK_SHOTS) await dialog.screenshot({ path: `${process.env.NEW_TASK_SHOTS}/${theme}.png` });
      }
    });
    assert.deepEqual(errors, []);
  } finally {
    try { await browser?.close(); } finally { await server.close(); }
  }
});
