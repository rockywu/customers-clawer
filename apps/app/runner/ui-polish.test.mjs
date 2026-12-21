import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { test } from 'node:test';
import { chromium } from 'playwright';

const base = 'http://127.0.0.1:1420';
const evidence = new URL('../../../demo/evidence/ui-polish/', import.meta.url);

test('桌面应用 Vite 预览：滚动、弹窗、线索分页与图文对齐', { timeout: 55000 }, async suite => {
  let browser;
  const deadline = setTimeout(() => { void browser?.close(); }, 48000);
  try {
    browser = await chromium.launch({ channel: 'chrome', timeout: 5000 });
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
    await page.route('**/*', route => new URL(route.request().url()).origin === base ? route.continue() : route.abort());
    page.setDefaultTimeout(3000);
    page.setDefaultNavigationTimeout(5000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    if (process.env.UI_POLISH_EVIDENCE) await mkdir(evidence, { recursive: true });
    const screenshot = async name => {
      if (!process.env.UI_POLISH_EVIDENCE) return;
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      await page.screenshot({ path: new URL(`${name}.png`, evidence).pathname, animations: 'disabled' });
    };
    const main = page.locator('main');
    const open = async hash => {
      await page.goto(`${base}/#/${hash}`);
      await page.locator('.content').waitFor();
      await page.locator('.content').evaluate(content => { content.style.zoom = ''; content.closest('main').scrollTo(0, 0); });
    };
    const closeDialog = async name => {
      await page.getByRole('dialog', { name }).getByRole('button', { name: /^(关闭|关闭详情)$/ }).click();
      await page.getByRole('dialog').waitFor({ state: 'hidden' });
      assert.equal(await main.evaluate(element => getComputedStyle(element).overflowY), 'auto');
      assert.equal(await page.locator('body').evaluate(body => body.style.overflow), '');
    };
    const atBottom = async () => {
      await page.mouse.move(1180, 760);
      await page.mouse.wheel(0, 30000);
      await page.waitForFunction(() => {
        const root = document.querySelector('main');
        return root.scrollTop > 0 && root.scrollHeight - root.clientHeight - root.scrollTop <= 2;
      });
    };

    await suite.test('抽屉切换到另一种弹窗再关闭，长页仍可用滚轮滚动', async () => {
      await open('accounts?open=a1');
      const account = page.getByRole('dialog', { name: '账号详情' });
      await account.getByRole('link', { name: /早间关键词找客/ }).waitFor();
      assert.equal(await main.evaluate(element => getComputedStyle(element).overflowY), 'hidden');
      await screenshot('account-drawer');
      await account.getByRole('link', { name: /早间关键词找客/ }).click();
      await closeDialog('编辑定时任务');
      await page.getByRole('link', { name: '线索', exact: true }).click();
      await page.mouse.move(1180, 760);
      await page.getByRole('link', { name: '客户列表' }).click();
      await page.locator('tbody tr').first().waitFor();
      await page.mouse.move(1180, 760);
      await page.mouse.wheel(0, 700);
      await page.waitForFunction(() => document.querySelector('main').scrollTop > 100);
      assert.equal(await page.evaluate(() => window.scrollY), 0);
    });

    await suite.test('线索自动从 30 加载到 300 条，原生抽屉关闭后保留位置', async () => {
      await open('leads?view=list');
      const rows = page.locator('.lead-table tbody tr');
      assert.equal(await rows.count(), 30);
      for (let count = 60; count <= 300; count += 30) {
        await page.mouse.move(1180, 760);
        await page.mouse.wheel(0, 30000);
        await page.waitForFunction(expected => document.querySelectorAll('.lead-table tbody tr').length >= expected, count);
      }
      await atBottom();
      await page.getByText('已经到底了', { exact: true }).waitFor();
      await screenshot('leads-bottom');
      const scrollBefore = await main.evaluate(element => element.scrollTop);
      await rows.last().locator('.customer-link').click();
      await page.getByRole('dialog', { name: '客户详情' }).waitFor();
      assert.equal(await main.evaluate(element => getComputedStyle(element).overflowY), 'hidden');
      await screenshot('lead-drawer');
      await closeDialog('客户详情');
      assert.ok(Math.abs(await main.evaluate(element => element.scrollTop) - scrollBefore) <= 2);
      await page.mouse.wheel(0, -600);
      await page.waitForFunction(before => document.querySelector('main').scrollTop < before - 100, scrollBefore);
    });

    await suite.test('任务、定时任务、设置、平台账号的内容能到页尾', async () => {
      for (const hash of ['tasks', 'schedules', 'settings', 'accounts']) {
        await open(hash);
        const normalRange = await main.evaluate(element => element.scrollHeight - element.clientHeight);
        if (normalRange <= 2) {
          await screenshot(`${hash}-fits`);
          await page.locator('.content').evaluate(content => { content.style.zoom = '2'; });
        }
        await atBottom();
        await screenshot(`${hash}-bottom${normalRange <= 2 ? '-zoom200' : ''}`);
        suite.diagnostic(`${hash}: 1440×900 正常滚动范围 ${normalRange}px${normalRange <= 2 ? '，原尺寸可完整展示；内容 200% 放大后可滚到底' : '，滚到底通过'}`);
      }
    });

    await suite.test('三套主题、六个页面和主要弹窗的图文中心偏差不超过 1px', async () => {
      let measured = 0;
      let maxDelta = 0;
      async function check(label) {
        const results = await page.evaluate(() => {
          const items = document.querySelectorAll('button, a, summary, .tag, .chip, .platform-pill, .entry-chip, .icon-label, .browser-heading, .nt-entry');
          return Array.from(items).flatMap(item => {
            const icon = item.querySelector(':scope > svg.ui-icon');
            if (!icon?.getClientRects().length || item.closest('[inert]') || (document.querySelector('dialog[open]') && !item.closest('dialog'))) return [];
            const text = Array.from(item.childNodes).filter(node => node !== icon && node.textContent.trim() && !node.matches?.('button, svg, [aria-hidden]')).flatMap(node => {
              const range = document.createRange();
              range.selectNodeContents(node);
              return Array.from(range.getClientRects()).filter(rect => rect.height > 0);
            });
            if (!text.length) return [];
            const glyph = icon.getBoundingClientRect();
            const center = (Math.min(...text.map(rect => rect.top)) + Math.max(...text.map(rect => rect.bottom))) / 2;
            return [[item.textContent.trim().replace(/\s+/g, ' '), Math.abs(center - (glyph.top + glyph.bottom) / 2)]];
          });
        });
        assert.ok(results.length, `${label} 没有测到图文控件`);
        measured += results.length;
        maxDelta = Math.max(maxDelta, ...results.map(([, delta]) => delta));
        assert.deepEqual(results.filter(([, delta]) => delta > 1), [], label);
      }
      for (const [theme, name] of [['neon', '深色霓虹'], ['mono', '深色极简'], ['light', '浅色科技']]) {
        await open('home');
        await page.getByRole('button', { name, exact: true }).click();
        await screenshot(`theme-${theme}`);
        for (const hash of ['home', 'accounts', 'tasks', 'schedules', 'leads', 'settings', 'tasks?new=1', 'schedules?edit=s1', 'accounts?open=a1']) {
          await open(hash);
          await check(`${theme}/${hash}`);
        }
      }
      suite.diagnostic(`测量 ${measured} 组图文，最大中心偏差 ${maxDelta.toFixed(3)}px`);
    });
    assert.deepEqual(errors, []);
  } finally {
    clearTimeout(deadline);
    await browser?.close();
  }
});
