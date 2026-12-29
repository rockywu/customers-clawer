import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { preview } from 'vite';

test('任务列表和整页详情', { timeout: 40000 }, async (suite) => {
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

    await suite.test('列表显示想找的客户和找到客户后', async () => {
      await page.goto(`${url}#/tasks`);
      for (const name of ['想找的客户', '找到客户后']) {
        assert.equal(await page.getByRole('columnheader', { name, exact: true }).count(), 1, `应显示「${name}」列`);
      }
      const times = await page.locator('.task-time').allTextContents();
      assert.ok(times.some(value => /^今天 \d{2}:\d{2}$/.test(value)));
      assert.ok(times.some(value => /^\d{1,2}月\d{1,2}日 \d{2}:\d{2}$/.test(value)));
    });

    const row = page.getByRole('row').filter({ hasText: /#\d+/ }).first();
    const id = (await row.innerText()).match(/#(\d+)/)[1];
    const detail = page.getByRole('article', { name: '任务详情' });

    await suite.test('整行打开详情，刷新和历史导航恢复整页', async () => {
      await row.click();
      assert.equal(new URL(page.url()).hash, `#/tasks/${id}`);
      await detail.getByRole('progressbar', { name: '获客进度' }).waitFor();
      await detail.getByRole('heading', { name: '本任务的运行记录' }).waitFor();
      assert.equal(await page.getByRole('dialog').count(), 0);
      assert.doesNotMatch(await detail.innerText(), /正在判断的弹幕/);
      await page.reload();
      await detail.waitFor();
      await page.goBack();
      await row.waitFor();
      await page.goForward();
      await detail.waitFor();
    });

    await suite.test('旧详情链接替换为新路径', async () => {
      await page.goto(`${url}#/tasks`);
      await page.goto(`${url}#/tasks?open=${id}`);
      await page.waitForFunction(expected => location.hash === expected, `#/tasks/${id}`);
      assert.equal(new URL(page.url()).hash, `#/tasks/${id}`);
      await detail.waitFor();
      await page.goBack();
      await row.waitFor();
    });

    await suite.test('任务内打开和关闭线索抽屉时保留筛选、详情和滚动位置', async () => {
      await page.getByRole('button', { name: '运行中', exact: true }).click();
      await page.waitForURL(current => current.hash === '#/tasks?state=running');
      await page.getByRole('combobox', { name: '按账号筛选' }).selectOption('a4');
      await page.waitForURL(current => current.hash === '#/tasks?state=running&account=a4');
      await page.getByRole('combobox', { name: '按找客方式筛选' }).selectOption('kuaishou/live');
      const search = '?state=running&account=a4&entry=kuaishou%2Flive';
      await page.waitForURL(current => current.hash === `#/tasks${search}`);
      await page.reload();
      const link = row.getByRole('link');
      const selected = await link.getAttribute('href');
      assert.match(await row.innerText(), /快手 · 直播找客/);
      await link.press('Enter');
      await page.waitForURL(current => current.hash === selected);
      await detail.getByRole('link', { name: '返回任务列表' }).click();
      await page.waitForURL(current => current.hash === `#/tasks${search}`);
      await link.click();
      const lead = detail.locator('button.lead-mini').first();
      await lead.scrollIntoViewIfNeeded();
      const scrollPosition = () => page.locator('main').evaluate(element => element.scrollTop);
      const before = await scrollPosition();
      await lead.click();
      const leadDetail = page.getByRole('dialog', { name: '客户详情' });
      await leadDetail.getByRole('heading', { name: '客户需求' }).waitFor();
      assert.equal(new URL(page.url()).hash, selected);
      assert.equal(await page.locator('.lead-navigation').count(), 0);
      await leadDetail.getByRole('button', { name: '返回任务', exact: true }).click();
      await leadDetail.waitFor({ state: 'hidden' });
      assert.equal(await scrollPosition(), before);
      await lead.press('Enter');
      await leadDetail.waitFor();
      await page.keyboard.press('Escape');
      await leadDetail.waitFor({ state: 'hidden' });
      assert.equal(new URL(page.url()).hash, selected);
      assert.equal(await scrollPosition(), before);
      await detail.waitFor();
      assert.equal(await detail.locator('.radar-sweep').evaluate(element => getComputedStyle(element).animationName), 'none');
      assert.equal(await detail.locator('.radar-point').count(), await detail.locator('.lead-mini').count());
    });

    await suite.test('三套主题在两个桌面尺寸均不横向溢出，详情保持三栏', async () => {
      await page.goto(`${url}#/tasks/${id}`);
      await page.reload();
      await detail.waitFor();
      for (const viewport of [{ width: 1440, height: 900 }, { width: 2560, height: 1080 }]) {
        await page.setViewportSize(viewport);
        for (const name of ['深色霓虹', '深色极简', '浅色科技']) {
          await page.getByRole('button', { name, exact: true }).click();
          const checkOverflow = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
          assert.equal(await checkOverflow(), true, `${name} ${viewport.width} 详情溢出`);
          const panels = await detail.locator('.task-panels').evaluate(element => {
            const cards = [...element.children].map(card => card.getBoundingClientRect());
            return { positions: cards.map(card => card.top), inset: element.getBoundingClientRect().right - cards.at(-1).right };
          });
          assert.equal(new Set(panels.positions).size, 1);
          assert.ok(panels.inset < 1, `${name} ${viewport.width} 三栏没有铺满`);
          const taskUrl = page.url();
          await page.goto(`${url}#/tasks`);
          await row.waitFor();
          assert.equal(await checkOverflow(), true, `${name} ${viewport.width} 列表溢出`);
          assert.equal(await page.locator('.table-scroll').evaluate(element => element.scrollWidth <= element.clientWidth), true);
          await page.goto(taskUrl);
          await detail.waitFor();
        }
      }
    });

    assert.deepEqual(errors, []);
  } finally {
    try { await browser?.close(); } finally { await server.close(); }
  }
});
