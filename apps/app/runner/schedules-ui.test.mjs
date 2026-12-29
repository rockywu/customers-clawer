import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { preview } from 'vite';

test('定时任务列表与编辑', { timeout: 40000 }, async suite => {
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
    const open = (query = '') => page.goto(`${url}#/schedules${query}`);
    const dialog = page.getByRole('dialog');
    const button = name => dialog.getByRole('button', { name, exact: true });
    const row = page.getByRole('article', { name: '早间关键词找客' });

    await suite.test('列表显示规则、入口、头像、下次和上次结果，开关不打开编辑', async () => {
      await open();
      await row.getByText(/每天 09:00、14:30/).waitFor();
      await row.getByText('抖音 · 关键词找客').waitFor();
      await row.getByText('今天 14:30', { exact: true }).waitFor();
      await row.getByText(/保存 48 人/).waitFor();
      assert.equal(await row.getByRole('group', { name: '绑定账号' }).getByRole('img').count(), 2);
      await page.getByRole('article', { name: '同行主页巡检' }).getByText(/部分失败/).waitFor();
      const weekend = page.getByRole('article', { name: '周末促销活动' });
      await weekend.getByRole('switch').click();
      assert.equal(await weekend.getByRole('switch').getAttribute('aria-checked'), 'true');
      await weekend.getByText('12月20日 09:00', { exact: true }).waitFor();
      assert.equal(new URL(page.url()).hash, '#/schedules');
      await row.getByText(/每天 09:00、14:30/).click();
      await page.waitForURL('**/#/schedules?edit=s1');
      await page.reload();
      await page.getByRole('dialog', { name: '编辑定时任务' }).waitFor();
      assert.equal(await dialog.getByLabel('名称', { exact: true }).inputValue(), '早间关键词找客');
      assert.equal(await dialog.getByRole('checkbox', { checked: true }).count(), 2);
      assert.ok(await button('立即运行一次').isDisabled(), '浏览器预览不得执行获客');
    });

    await suite.test('视图筛选写入 URL，日历和记录可进入规则，关闭后保留筛选', async () => {
      await open();
      await page.getByRole('button', { name: '未来 7 天', exact: true }).click();
      await page.waitForURL('**/#/schedules?view=week');
      await page.reload();
      await page.getByRole('button', { name: /14:30.*早间关键词找客/ }).first().click();
      await page.waitForURL('**/#/schedules?view=week&edit=s1');
      await button('取消').click();
      await page.waitForURL('**/#/schedules?view=week');
      await page.getByRole('button', { name: '运行记录', exact: true }).click();
      await page.waitForURL('**/#/schedules?view=history');
      await page.getByRole('link', { name: '同行主页巡检' }).first().press('Enter');
      await page.waitForURL('**/#/schedules?view=history&edit=s2');
      await page.reload();
      await dialog.getByRole('heading', { name: '最近运行' }).waitFor();
      await dialog.press('Escape');
      await page.waitForURL('**/#/schedules?view=history');
    });

    await suite.test('新建链接刷新恢复，未确认筛选标准不能保存，时间规则可编辑', async () => {
      await open();
      await page.getByRole('button', { name: '新建定时', exact: true }).click();
      await page.waitForURL('**/#/schedules?new=1');
      await page.reload();
      await page.getByRole('dialog', { name: '新建定时任务' }).waitFor();
      await button('确认筛选标准').click();
      await dialog.getByText('请填写你想找的客户。', { exact: true }).waitFor();
      assert.equal(await button('保存定时任务').count(), 0);
      await dialog.getByRole('group', { name: '运行频率' }).getByRole('button', { name: '每周' }).click();
      const saturday = dialog.getByRole('button', { name: '周六', exact: true });
      await saturday.click();
      assert.equal(await saturday.getAttribute('aria-pressed'), 'true');
      await dialog.getByLabel('添加运行时间').fill('14:30');
      await button('添加时间').click();
      await button('删除 14:30').waitFor();
      assert.equal(await dialog.getByRole('button', {name: /不用 AI|改用 AI/}).count(), 0);
      await dialog.getByLabel('名称', { exact: true }).fill('周末找客');
      await dialog.getByRole('textbox', { name: '搜索词 1', exact: true }).fill('小户型装修');
      await dialog.getByRole('checkbox', { name: /装修小王/ }).click();
      await dialog.getByText('接下来 5 次运行', { exact: true }).waitFor();
      await button('确认筛选标准').click();
      await dialog.getByText('请填写你想找的客户。', {exact:true}).waitFor();
      assert.equal(await button('保存定时任务').count(), 0);
    });

    await suite.test('删除需要二次确认，可取消', async () => {
      await open('?edit=s1');
      const confirmation = dialog.getByRole('alertdialog', { name: '确定删除定时任务「早间关键词找客」吗？', exact: true });
      const confirm = confirmation.getByRole('button', { name: '确认删除', exact: true });
      await button('删除').click();
      await confirm.waitFor();
      assert.equal(await row.count(), 1);
      await confirmation.getByRole('button', { name: '取消删除', exact: true }).click();
      await confirmation.waitFor({ state: 'hidden' });
      await dialog.waitFor();
      assert.equal(new URL(page.url()).hash, '#/schedules?edit=s1');
      assert.equal(await row.count(), 1);
      await button('删除').click();
      await confirm.click();
      await page.waitForURL('**/#/schedules');
      await row.waitFor({ state: 'detached' });
    });

    await suite.test('三套主题在两种桌面尺寸下正文可读、抽屉和操作栏不溢出', async () => {
      for (const viewport of [{ width: 1440, height: 900 }, { width: 2560, height: 1080 }]) {
        await page.setViewportSize(viewport);
        for (const name of ['深色霓虹', '深色极简', '浅色科技']) {
          await open();
          await page.getByRole('button', { name, exact: true }).click();
          assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${name} 列表`);
          await page.getByRole('button', { name: '新建定时', exact: true }).click();
          const box = await dialog.boundingBox();
          assert.ok(box && box.x >= 0 && box.y >= 0 && box.x + box.width <= viewport.width && box.y + box.height <= viewport.height, name);
          const fit = await dialog.evaluate(element => ['.schedule-body', '.schedule-footer'].every(selector => {
            const region = element.querySelector(selector);
            return region.scrollWidth <= region.clientWidth;
          }));
          assert.ok(fit, `${name} 抽屉`);
          const contrast = await dialog.evaluate(element => {
            const luminance = color => color.match(/[\d.]+/g).slice(0, 3).map(channel => {
              const value = Number(channel) / 255;
              return value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4;
            }).reduce((total, channel, index) => total + channel * [.2126, .7152, .0722][index], 0);
            const colors = [getComputedStyle(element.querySelector('#nt-ai-hint')).color, getComputedStyle(element).backgroundColor].map(luminance);
            return (Math.max(...colors) + .05) / (Math.min(...colors) + .05);
          });
          assert.ok(contrast >= 4.5, `${name} 对比度 ${contrast.toFixed(2)}`);
        }
      }
    });
    assert.deepEqual(errors, []);
  } finally {
    try {
      await browser?.close();
    } finally {
      await new Promise(resolve => server.httpServer.close(resolve));
    }
  }
});
