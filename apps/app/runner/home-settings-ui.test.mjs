import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { preview } from 'vite';

test('工作台与设置按现有数据和路由展示', { timeout: 40000 }, async suite => {
  const server = await preview({ configFile: false, preview: { host: '127.0.0.1', port: 0 } });
  let browser;
  try {
    const url = server.resolvedUrls.local[0];
    browser = await chromium.launch({ channel: 'chrome', timeout: 7000, args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
    await page.route('**/*', route => route.request().url().startsWith(url) ? route.continue() : route.abort());
    page.setDefaultTimeout(2500);
    page.setDefaultNavigationTimeout(5000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const open = target => page.goto(`${url}#/${target}`);
    const hud = page.getByRole('region', { name: '工作台概览' });
    const running = page.getByRole('region', { name: '正在运行' });
    const issues = page.getByRole('region', { name: '需要处理' });
    const upcoming = page.getByRole('region', { name: '接下来的定时' });
    const recent = page.getByRole('region', { name: '最近线索' });
    const appearance = page.getByRole('group', { name: '选择主题' });

    await suite.test('HUD 直接显示减弱动态效果下的真实计数', async () => {
      await open('home');
      await hud.waitFor();
      assert.match(await hud.innerText(), /今日新客户\s+119\b/);
      assert.match(await hud.innerText(), /已读评论\s+2,?463\b/);
      assert.match(await hud.innerText(), /运行中任务\s+2\b/);
    });

    await suite.test('普通动态效果下，HUD 数字从小到大变化', async () => {
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      try {
        await open('tasks');
        const samples = await page.evaluate(async () => {
          const values = [];
          const finished = new Promise(resolve => {
            const observer = new MutationObserver(() => {
              const text = document.querySelector('.hud-value')?.textContent;
              if (text === undefined) return;
              values.push(Number(text.replaceAll(',', '')));
              if (values.at(-1) === 119) {
                observer.disconnect();
                resolve(values);
              }
            });
            observer.observe(document.querySelector('.content'), { childList: true, subtree: true, characterData: true });
            setTimeout(() => { observer.disconnect(); resolve(values); }, 2000);
          });
          location.hash = '#/home';
          return finished;
        });
        assert.ok(samples.some(value => value > 0 && value < 119), `未观察到变化：${samples.join(', ')}`);
        assert.equal(samples.at(-1), 119);
      } finally {
        await page.emulateMedia({ reducedMotion: 'reduce' });
      }
    });

    await suite.test('运行进度、需处理事项、定时和线索通往既有处理入口', async () => {
      await open('home');
      const task = running.getByRole('link').filter({ hasText: '正在读取第 7 个作品的评论' });
      assert.match(await task.innerText(), /60%[\s\S]*家居设计·阿琳[\s\S]*今天 10:04/);
      await task.getByText('抖音 · 同行找客', { exact: true }).waitFor();
      assert.equal(await running.getByText('打开任务画面').count(), 0);
      await task.press('Enter');
      await page.getByRole('heading', { name: '任务 #128', exact: true }).waitFor();
      await open('home');
      await issues.getByRole('link', { name: /小户型改造日记.*需人工验证/ }).click();
      await page.getByRole('dialog', { name: '账号详情' }).waitFor();
      assert.match(page.url(), /#\/accounts\?open=a3$/);
      await open('home');
      await issues.getByRole('link', { name: /整装严选.*需重新登录/ }).waitFor();
      await issues.getByRole('link', { name: /任务 #130.*已中断/ }).click();
      await page.getByRole('heading', { name: '任务 #130', exact: true }).waitFor();
      await open('home');
      await upcoming.getByText('12月17日 09:00', { exact: true }).waitFor();
      await upcoming.getByRole('link', { name: /今天 14:30.*早间关键词找客/ }).click();
      await page.getByRole('dialog', { name: /编辑定时/ }).waitFor();
      assert.match(page.url(), /#\/schedules\?edit=s1$/);
      await open('home');
      assert.equal(await recent.getByRole('link', { name: /全部线索/ }).count(), 1);
      await recent.getByRole('link', { name: /林\*\*\*.*今天 10:20/ }).click();
      await page.getByRole('dialog', { name: '客户详情' }).waitFor();
      assert.match(page.url(), /open=0$/);
    });

    await suite.test('设置保留现有窗口边界和自动执行，不显示未支持的控件', async () => {
      await open('settings');
      const settings = page.getByRole('heading', { name: '软件账号与授权' });
      await settings.waitFor();
      await page.getByRole('region', { name: '软件账号与授权' }).getByText('rocky', { exact: true }).waitFor();
      assert.equal(await page.getByRole('switch').count(), 1);
      assert.equal(await page.getByText(/开机自动启动|保留在托盘|防止电脑休眠|发系统通知|演示开关|动态效果/).count(), 0);
      const more = page.getByRole('button', { name: '增加' });
      const less = page.getByRole('button', { name: '减少' });
      await more.click();
      await more.click();
      assert.ok(await more.isDisabled());
      for (let step = 0; step < 3; step++) await less.click();
      assert.ok(await less.isDisabled());
      await more.click();
      const autorun = page.getByRole('switch', { name: '自动执行定时任务' });
      await autorun.click();
      assert.equal(await autorun.getAttribute('aria-checked'), 'false');
      await open('home');
      await upcoming.getByText(/自动执行定时任务已关闭/).waitFor();
      assert.equal(await upcoming.getByRole('link', { name: /早间关键词找客/ }).count(), 0);
      await open('settings');
      await autorun.click();
    });

    await suite.test('三套主题在两个宽度保持可读、无横向溢出，并和顶部同步', async () => {
      for (const [key, label] of [['neon', '深色霓虹'], ['mono', '深色极简'], ['light', '浅色科技']]) {
        await open('settings');
        const choice = appearance.getByRole('button', { name: label });
        await choice.click();
        assert.equal(await choice.getAttribute('aria-pressed'), 'true');
        assert.equal(await page.locator('html').getAttribute('data-theme'), key);
        assert.equal(await page.getByRole('group', { name: '界面主题' }).getByRole('button', { name: label }).getAttribute('aria-pressed'), 'true');
        for (const [width, height] of [[1440, 900], [2560, 1080]]) {
          await page.setViewportSize({ width, height });
          for (const [route, anchor] of [['settings', appearance], ['home', hud]]) {
            await open(route);
            await anchor.waitFor();
            const layout = await anchor.evaluate((element, route) => {
              const content = element.closest('.content');
              const grid = route === 'settings' ? element.closest('.settings-grid') : element;
              const item = route === 'settings' ? element.querySelector('.theme-card b') : element.querySelector('.hud-label');
              const canvas = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
              const luminance = color => {
                canvas.clearRect(0, 0, 1, 1);
                canvas.fillStyle = color;
                canvas.fillRect(0, 0, 1, 1);
                return [...canvas.getImageData(0, 0, 1, 1).data.slice(0, 3)].map(channel => {
                  const normal = channel / 255;
                  return normal <= .04045 ? normal / 12.92 : ((normal + .055) / 1.055) ** 2.4;
                }).reduce((sum, value, channel) => sum + value * [.2126, .7152, .0722][channel], 0);
              };
              const colors = [getComputedStyle(item).color, getComputedStyle(item).getPropertyValue('--panel-solid').trim()].map(luminance);
              return { overflow: document.documentElement.scrollWidth - innerWidth, contentWidth: content.clientWidth,
                width: grid.getBoundingClientRect().width, contrast: (Math.max(...colors) + .05) / (Math.min(...colors) + .05) };
            }, route);
            assert.ok(layout.overflow <= 1 && layout.width >= layout.contentWidth * .85 && layout.contrast >= 4.5,
              `${key} ${width}×${height} ${route}: ${JSON.stringify(layout)}`);
          }
        }
        await page.reload();
        assert.equal(await page.locator('html').getAttribute('data-theme'), key);
      }
    });
    assert.deepEqual(errors, []);
  } finally {
    try { await browser?.close(); } finally { await server.close(); }
  }
});
