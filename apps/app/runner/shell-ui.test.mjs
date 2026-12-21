import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { preview } from 'vite';

test('workspace shell routes, persists themes and fits PC viewports', { timeout: 40000 }, async (suite) => {
  const server = await preview({ configFile: false, preview: { host: '127.0.0.1', port: 0 } });
  let browser;
  try {
    browser = await chromium.launch({ channel: 'chrome', timeout: 7000, args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
    page.setDefaultTimeout(3000);
    page.setDefaultNavigationTimeout(5000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const url = server.resolvedUrls.local[0];
    await page.route('**/*', route => route.request().url().startsWith(url) ? route.continue() : route.abort());
    const pages = [
      ['home', '工作台'], ['accounts', '平台账号'], ['tasks', '获客任务'],
      ['schedules', '定时任务'], ['leads', '线索'], ['settings', '设置'],
    ];
    const nav = page.getByRole('navigation', { name: '工作区' });
    const assertPage = async (key, title) => {
      const current = nav.locator('[aria-current="page"]');
      await page.getByRole('heading', { level: 1, name: title, exact: true }).waitFor();
      assert.equal(await current.getAttribute('aria-label') ?? (await current.innerText()).trim().replace(/\s*\d+$/, ''), title);
      assert.equal(new URL(page.url()).hash.split('?')[0], `#/${key}`);
    };

    await suite.test('six routes, browser history, refresh and copied query', async () => {
      await page.goto(url);
      for (const [key, title] of pages) {
        await nav.getByRole('link', { name: title, exact: true })
          .or(nav.getByRole('button', { name: new RegExp(`^${title}(?:\\s*\\d+)?$`) })).click();
        await assertPage(key, title);
      }
      await page.reload();
      await assertPage('settings', '设置');
      await page.goBack();
      await assertPage('leads', '线索');
      await page.goForward();
      await assertPage('settings', '设置');
      await page.getByRole('main').getByRole('button', { name: '新建任务', exact: true }).click();
      await page.getByRole('dialog').waitFor();
      const copiedUrl = page.url();
      assert.equal(new URL(copiedUrl).hash, '#/tasks?new=1');
      await page.goto(`${url}#/settings`);
      await assertPage('settings', '设置');
      await page.goto(copiedUrl);
      await page.getByRole('dialog').waitFor();
      await page.reload();
      await page.getByRole('dialog').waitFor();
      assert.equal(new URL(page.url()).hash, '#/tasks?new=1');
    });

    await suite.test('theme defaults to neon and each selection survives refresh', async () => {
      await page.goto(`${url}#/home`);
      const html = page.locator('html');
      await page.getByRole('heading', { level: 1, name: '工作台' }).waitFor();
      assert.equal(await html.getAttribute('data-theme'), 'neon');
      for (const [theme, label] of [['mono', '深色极简'], ['light', '浅色科技'], ['neon', '深色霓虹']]) {
        const button = page.getByRole('button', { name: label, exact: true });
        await button.click();
        assert.equal(await html.getAttribute('data-theme'), theme);
        assert.equal(await page.evaluate(() => localStorage.getItem('cc-theme')), theme);
        await page.reload();
        assert.equal(await html.getAttribute('data-theme'), theme);
        assert.equal(await button.getAttribute('aria-pressed'), 'true');
      }
    });

    await suite.test('all six pages fit 1440×900 and 2560×1080', async () => {
      for (const [width, height] of [[1440, 900], [2560, 1080]]) {
        await page.setViewportSize({ width, height });
        for (const [key, title] of pages) {
          await page.goto(`${url}#/${key}`);
          await assertPage(key, title);
          const overflow = await page.evaluate(() => {
            const main = document.querySelector('main');
            const root = document.documentElement;
            return Math.max(root.scrollWidth - root.clientWidth, main.scrollWidth - main.clientWidth);
          });
          assert.ok(overflow <= 1, `${key} 在 ${width}×${height} 横向溢出 ${overflow}px`);
        }
      }
    });
    assert.deepEqual(errors, []);
  } finally {
    try { await browser?.close(); } finally { await server.close(); }
  }
});
