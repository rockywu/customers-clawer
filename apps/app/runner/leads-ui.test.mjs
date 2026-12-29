import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { preview } from 'vite';

test('线索汇总、客户列表与详情抽屉', { timeout: 40000 }, async suite => {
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
    const open = (query = '') => page.goto(`${url}#/leads${query}`);
    const dialog = page.getByRole('dialog', { name: '客户详情' });
    const rows = page.getByRole('table', { name: '客户列表' }).locator('tbody tr');
    const search = page.getByRole('textbox', { name: '用一句话找客户' });

    await suite.test('工作区链接默认无下划线，键盘焦点和悬停仍有提示', async () => {
      await open();
      const tab = page.getByRole('group', { name: '查看线索' }).getByRole('link', { name: '客户列表' });
      await tab.waitFor();
      assert.equal(await tab.evaluate(element => getComputedStyle(element).textDecorationLine), 'none');
      await tab.focus();
      await page.keyboard.press('Tab');
      await page.keyboard.press('Shift+Tab');
      assert.ok(await tab.evaluate(element => element.matches(':focus-visible') && getComputedStyle(element).outlineStyle !== 'none'));
      const day = page.locator('.chart-grid.days a').first();
      const original = await day.locator('.chart-label').evaluate(element => getComputedStyle(element).color);
      await day.hover();
      assert.notEqual(await day.locator('.chart-label').evaluate(element => getComputedStyle(element).color), original);
      await tab.click();
      await rows.first().getByRole('link').press('Enter');
      await dialog.waitFor();
      assert.ok(await dialog.locator('a').evaluateAll(links => links.every(link => getComputedStyle(link).textDecorationLine === 'none')));
      await dialog.press('Escape');
      await dialog.waitFor({ state: 'hidden' });
      await page.mouse.move(0, 0);
      for (const route of ['home', 'tasks', 'schedules', 'accounts', 'leads', 'leads?view=list']) {
        await page.goto(`${url}#/${route}`);
        await page.locator(`.rail a[aria-current="page"][href="#/${route.split('?')[0]}"]`).waitFor();
        if (route === 'leads?view=list') await rows.first().waitFor();
        const links = page.locator('.app a[href]');
        const offTheme = await links.evaluateAll(elements => elements.flatMap(element => {
          const style = getComputedStyle(element);
          return style.textDecorationLine !== 'none' || ['rgb(0, 0, 238)', 'rgb(85, 26, 139)'].includes(style.color) ? [element.textContent.trim()] : [];
        }));
        assert.deepEqual(offTheme, [], route);
      }
    });

    await suite.test('1440 宽下筛选项、客户计数和导出在同一行', async () => {
      await open('?view=list');
      const toolbar = page.locator('.lead-toolbar').filter({ has: page.getByRole('button', { name: '导出表格', exact: true }) });
      await toolbar.getByText('300 位客户 · 300 条记录', { exact: true }).waitFor();
      const positions = await toolbar.locator(':scope > *').evaluateAll(elements => elements.map(element => {
        const rect = element.getBoundingClientRect();
        return rect.top + rect.height / 2;
      }));
      assert.ok(Math.max(...positions) - Math.min(...positions) <= 2, `筛选栏控件不在同一行：${positions.join(', ')}`);
    });

    await suite.test('汇总以已有线索为准，未评分显示空值', async () => {
      await open();
      const summary = page.getByRole('group', { name: '线索汇总' });
      await summary.getByRole('link', { name: /今天新增.*[1-9]/ }).waitFor();
      await summary.getByRole('link', { name: /本周新增.*[1-9]/ }).waitFor();
      await summary.getByText('今天平均分').waitFor();
      assert.match(await summary.innerText(), /今天平均分\s+—/);
      await page.getByRole('heading', { name: '最近 7 天' }).waitFor();
    });

    await suite.test('一句话解析写入 URL，刷新保留胶囊，删除条件后显示匹配客户', async () => {
      await open();
      const requests = [];
      const record = request => { if (['fetch', 'xhr'].includes(request.resourceType())) requests.push(request.url()); };
      page.on('request', record);
      try {
        await search.fill('今天 80 分以上、问过报价的客户');
        await search.press('Enter');
        await page.getByRole('button', { name: '去掉条件：80 分以上' }).waitFor();
        const params = new URLSearchParams(new URL(page.url()).hash.split('?')[1]);
        assert.equal(params.get('day'), 'today');
        assert.equal(params.get('min'), '80');
        assert.ok(params.get('q').includes('报价'));
        assert.deepEqual(requests, []);
      } finally {
        page.off('request', record);
      }
      await page.getByText('没有符合条件的客户').waitFor();
      await page.reload();
      await page.getByRole('button', { name: '去掉条件：80 分以上' }).click();
      await rows.first().waitFor();
      assert.ok((await rows.allTextContents()).every(text => /钱|价|报价|预算|费用/.test(text)));
      assert.doesNotMatch(new URL(page.url()).hash, /[?&]min=/);
    });

    await suite.test('保留手动筛选，点击非链接单元格也能打开详情，刷新和关闭保留筛选', async () => {
      await open('?view=list');
      await page.getByLabel('按账号筛选').selectOption({ index: 1 });
      await page.getByLabel('按任务筛选').selectOption({ index: 1 });
      await page.getByLabel('按意向筛选').selectOption('0');
      await page.getByLabel('最低匹配分').fill('80');
      await page.getByText('没有符合条件的客户').waitFor();
      await page.getByRole('button', { name: '去掉条件：80 分以上' }).click();
      const listHash = new URL(page.url()).hash;
      const row = rows.first();
      await row.getByRole('cell').nth(2).click();
      await dialog.waitFor();
      assert.match(new URL(page.url()).hash, /[?&]open=\d+/);
      await dialog.getByRole('heading', { name: '客户需求' }).waitFor();
      await dialog.getByRole('heading', { name: /来源作品|来源直播间/ }).waitFor();
      assert.match(await dialog.locator('.facts').innerText(), /评论发布时间|互动时间/);
      assert.doesNotMatch(await dialog.innerText(), /IP\s*(?:属地|所属)/);
      await dialog.getByText('未评估', { exact: true }).waitFor();
      await page.reload();
      await dialog.waitFor();
      await dialog.press('Escape');
      await dialog.waitFor({ state: 'hidden' });
      assert.equal(new URL(page.url()).hash, listHash);
    });

    await suite.test('列表滚动自动追加，三套主题在两种桌面尺寸下无横向溢出', async () => {
      await open('?view=list');
      await rows.first().waitFor();
      const initial = await rows.count();
      await rows.last().scrollIntoViewIfNeeded();
      await page.waitForFunction(count => document.querySelectorAll('.lead-table tbody tr').length > count, initial);
      const loaded = await rows.count();
      const link = rows.nth(initial).getByRole('link');
      await link.press('Enter');
      await dialog.waitFor();
      const first = page.url();
      await dialog.getByRole('button', { name: '下一条' }).click();
      await page.waitForURL(url => url.href !== first);
      await dialog.getByRole('button', { name: '上一条' }).click();
      await page.waitForURL(first);
      await dialog.press('Escape');
      await dialog.waitFor({ state: 'hidden' });
      assert.ok(await rows.count() >= loaded, '关闭详情不应重置自动加载的列表');
      assert.ok(await link.evaluate(element => element === document.activeElement), '关闭详情应归还键盘焦点');
      const times = await page.locator('.lead-time').allTextContents();
      assert.ok(times.length && times.every(value => /^(发布|互动).*(采集|任务创建)/.test(value)));
      assert.equal(await page.getByRole('button', { name: '加载更多' }).count(), 0);
      for (const viewport of [{ width: 1440, height: 900 }, { width: 2560, height: 1080 }]) {
        await page.setViewportSize(viewport);
        for (const theme of ['深色霓虹', '深色极简', '浅色科技']) {
          await open();
          await page.getByRole('button', { name: theme, exact: true }).click();
          const summary = page.getByRole('group', { name: '线索汇总' });
          assert.ok((await summary.boundingBox()).width > viewport.width * 0.8, theme);
          await page.getByRole('link', { name: '查看全部客户' }).click();
          assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), theme);
          await rows.first().getByRole('link').press('Enter');
          await dialog.waitFor();
          assert.ok(await dialog.evaluate(element => {
            const box = element.getBoundingClientRect();
            const scroll = element.querySelector('.scroll');
            return box.left >= 0 && box.right <= innerWidth && box.bottom <= innerHeight && scroll.scrollWidth <= scroll.clientWidth;
          }), theme);
          const contrast = await dialog.evaluate(element => {
            const luminance = color => color.match(/[\d.]+/g).slice(0, 3).map(channel => {
              const value = Number(channel) / 255;
              return value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4;
            }).reduce((total, channel, index) => total + channel * [.2126, .7152, .0722][index], 0);
            const colors = [getComputedStyle(element.querySelector('.lead-heading .muted')).color, getComputedStyle(element).backgroundColor].map(luminance);
            return (Math.max(...colors) + .05) / (Math.min(...colors) + .05);
          });
          assert.ok(contrast >= 4.5, `${theme} 对比度 ${contrast.toFixed(2)}`);
          await dialog.getByRole('button', { name: '关闭详情' }).click();
        }
      }
    });
    assert.deepEqual(errors, []);
  } finally {
    try { await browser?.close(); } finally { await new Promise(resolve => server.httpServer.close(resolve)); }
  }
});
