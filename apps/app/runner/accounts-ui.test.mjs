import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { preview } from 'vite';

test('平台账号：卡片、详情和登录弹窗', { timeout: 40000 }, async (suite) => {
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
    const dialog = page.getByRole('dialog');

    await suite.test('平台胶囊、三格统计和渐变方形头像', async () => {
      await page.goto(`${url}#/accounts`);
      assert.equal(await page.locator('.platform-pill').getByText('抖音 · 3 个账号', { exact: true }).count(), 1, '应显示平台分组胶囊');
      const card = page.getByRole('article', { name: /装修小王/ });
      assert.deepEqual(await card.locator('.stats > div').allTextContents(), ['34今日线索', '200每日上限', '1定时任务']);
      const avatar = await card.locator('.avatar').evaluate(element => {
        const style = getComputedStyle(element);
        return { width: style.width, height: style.height, radius: style.borderRadius, fill: style.backgroundImage };
      });
      assert.equal(avatar.width, '52px');
      assert.equal(avatar.width, avatar.height);
      assert.equal(avatar.radius, '16px');
      assert.match(avatar.fill, /linear-gradient/);
      await page.getByRole('progressbar', { name: '获客进度' }).first().waitFor();
      await page.getByRole('button', { name: '添加抖音账号', exact: true }).waitFor();
    });

    await suite.test('详情链接刷新后仍显示绑定任务，可整行进入编辑', async () => {
      await page.goto(`${url}#/accounts?open=a1`);
      await page.reload();
      assert.equal(await dialog.getAttribute('aria-label'), '账号详情');
      await dialog.getByRole('heading', { name: /绑定的定时任务/ }).waitFor();
      await dialog.getByRole('link', { name: /早间关键词找客/ }).click();
      await page.waitForURL('**/#/schedules?edit=s1');
      await page.goBack();
      await page.getByRole('dialog', { name: '账号详情' }).waitFor();
    });

    await suite.test('添加弹窗显示平台卡片，选择可随浏览器历史恢复且不画二维码', async () => {
      await page.goto(`${url}#/accounts?add=1`);
      const kuaishou = dialog.getByRole('button', { name: /快手.*已添加 2 个/ });
      assert.equal(await kuaishou.count(), 1, '应显示带真实数量的平台选择卡片');
      await kuaishou.click();
      await page.waitForURL('**/#/accounts?add=1&pf=kuaishou');
      await page.reload();
      await dialog.getByRole('button', { name: '打开快手登录页' }).waitFor();
      assert.equal(await dialog.locator('canvas').count(), 0);
      await page.goBack();
      await dialog.getByRole('button', { name: '打开抖音登录页' }).waitFor();
      await page.goForward();
      await kuaishou.waitFor();
      assert.equal(await kuaishou.getAttribute('aria-pressed'), 'true');
    });

    await suite.test('重新登录与人工验证使用 fix 路由，不渲染平台验证控件', async () => {
      await page.goto(`${url}#/accounts`);
      await page.getByRole('article', { name: /整装严选/ }).getByRole('button', { name: '重新登录', exact: true }).click();
      await page.waitForURL('**/#/accounts?fix=a5');
      await page.reload();
      await page.getByRole('dialog', { name: '重新登录' }).getByRole('button', { name: '打开快手登录页' }).waitFor();
      await page.goBack();
      await page.getByRole('article', { name: /小户型改造日记/ }).getByRole('button', { name: '核验登录', exact: true }).click();
      await page.waitForURL('**/#/accounts?fix=a3');
      const verify = page.getByRole('dialog', { name: '核验登录状态', exact: true });
      await verify.getByText('此处只核验账号登录状态。采集时出现的验证需要在任务原窗口完成。', { exact: true }).waitFor();
      await verify.getByRole('button', { name: '打开账号专用浏览器', exact: true }).waitFor();
      assert.equal(await verify.locator('canvas, [role="slider"]').count(), 0);
    });

    await suite.test('恢复登录进度时没有后端阶段就停在浏览器登录提示', async () => {
      await page.goto(`${url}#/accounts?add=1&pf=douyin&login=a1`);
      await page.reload();
      await dialog.getByText('请在打开的浏览器窗口里登录', { exact: true }).waitFor();
      assert.equal(await dialog.locator('[aria-current="step"]').textContent(), '2扫码登录');
      assert.equal(await dialog.locator('.steps .done, canvas').count(), 0);
      assert.equal(await dialog.getByText('账号已核验', { exact: true }).count(), 0);
    });

    await suite.test('键盘和拖动均可在组内重排，账号详情不另换头像色', async () => {
      await page.goto(`${url}#/accounts`);
      const group = page.getByRole('region', { name: /抖音 · 3 个账号/ });
      const first = group.getByRole('article', { name: /装修小王/ });
      const firstColor = await first.locator('.avatar').evaluate(element => getComputedStyle(element).backgroundImage);
      await first.press('Alt+ArrowRight');
      assert.match(await group.getByRole('article').nth(1).getAttribute('aria-label'), /装修小王/);
      await first.locator('.handle').dragTo(group.getByRole('article').first());
      assert.match(await group.getByRole('article').first().getAttribute('aria-label'), /装修小王/);
      await first.press('Enter');
      assert.equal(await dialog.locator('.account-drawer-head .avatar').evaluate(element => getComputedStyle(element).backgroundImage), firstColor);
    });

    await suite.test('三套主题在两个桌面尺寸均为三列，抽屉和弹窗不溢出', async () => {
      await page.goto(`${url}#/accounts`);
      const localStamp = await page.evaluate(() => {
        const now = new Date();
        const time = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' }).format(now);
        return `${now.getMonth() + 1}月${now.getDate()}日 ${time}`;
      });
      await page.getByText(`ACCOUNTS · ${localStamp}`, { exact: true }).waitFor();
      for (const [width, height] of [[1440, 900], [2560, 1080]]) {
        await page.setViewportSize({ width, height });
        for (const theme of ['neon', 'mono', 'light']) {
          await page.locator(`button.sw.${theme}`).click();
          assert.equal(await page.locator('.acc-grid').first().evaluate(element => getComputedStyle(element).gridTemplateColumns.split(' ').length), 3);
          for (const query of ['', '?open=a3', '?add=1&pf=kuaishou', '?fix=a5']) {
            await page.goto(`${url}#/accounts${query}`);
            if (query) await dialog.waitFor();
            else await dialog.waitFor({ state: 'hidden' });
            const fits = await page.evaluate(() => {
              const panel = document.querySelector('[role="dialog"]');
              const bounds = panel?.getBoundingClientRect();
              return document.documentElement.scrollWidth <= innerWidth && (!bounds ||
                (bounds.left >= 0 && bounds.right <= innerWidth + 1 && bounds.top >= 0 && bounds.bottom <= innerHeight + 1 && panel.scrollWidth <= panel.clientWidth + 1));
            });
            assert.ok(fits, `${width}×${height} ${theme} ${query} 溢出视口`);
          }
          await page.goto(`${url}#/accounts`);
          await dialog.waitFor({ state: 'hidden' });
        }
      }
    });
    assert.deepEqual(errors, []);
  } finally {
    try { await browser?.close(); } finally { await server.close(); }
  }
});
