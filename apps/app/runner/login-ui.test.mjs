import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { preview } from 'vite';

test('网页登录预览复用桌面登录界面，不调用认证', { timeout: 35000 }, async suite => {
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
    const openLogin = () => page.goto(`${url}#/login`);
    const card = page.getByRole('form', { name: '登录智能获客' });
    const username = card.getByRole('textbox', { name: '软件账号' });
    const password = card.getByLabel('密码', { exact: true });
    const submit = card.getByRole('button', { name: '登录', exact: true });

    await suite.test('显示雷达品牌、共享网格背景和渐变焦点样式', async () => {
      await openLogin();
      await card.getByRole('heading', { name: '登录智能获客' }).waitFor();
      await card.getByText('获客雷达', { exact: true }).waitFor();
      await card.getByText('CUSTOMERS CLAWER', { exact: true }).waitFor();
      await card.locator('.signin-orb').waitFor();
      assert.equal(await page.locator('html').evaluate(root => getComputedStyle(root).pointerEvents), 'auto');
      assert.equal(await card.evaluate(form => getComputedStyle(form, '::after').pointerEvents), 'none');
      assert.equal(await page.locator('.workspace-backdrop canvas').count(), 1);
      assert.match(await page.locator('.workspace-grid').evaluate(grid => getComputedStyle(grid).backgroundImage), /linear-gradient/);
      assert.ok(await username.evaluate(input => input === document.activeElement));
      assert.match(await username.evaluate(input => getComputedStyle(input).backgroundImage), /linear-gradient.*linear-gradient/);
      assert.match(await submit.evaluate(button => getComputedStyle(button).backgroundImage), /linear-gradient/);
      assert.equal((await submit.boundingBox()).height, 42);
    });

    await suite.test('密码默认遮挡，可显隐；回车提交但不会登录或写入凭据', async () => {
      await openLogin();
      assert.equal(await password.getAttribute('type'), 'password');
      const previewPassword = 'not-a-real-password';
      await password.fill(previewPassword);
      await card.getByRole('button', { name: '显示密码' }).click();
      assert.equal(await password.getAttribute('type'), 'text');
      assert.equal(await password.inputValue(), previewPassword);
      await card.getByRole('button', { name: '隐藏密码' }).press('Enter');
      assert.equal(await password.getAttribute('type'), 'password');
      assert.equal(await card.getByRole('alert').count(), 0);
      await username.fill('preview-only');
      await card.getByRole('button', { name: '显示密码' }).click();
      await password.press('Enter');
      const notice = card.getByRole('alert');
      await notice.waitFor();
      assert.match(await notice.innerText(), /请在桌面应用中登录/);
      assert.equal(await password.getAttribute('type'), 'password');
      assert.equal(await password.inputValue(), '');
      assert.ok(await submit.isEnabled());
      assert.match(page.url(), /#\/login$/);
      const persisted = await page.evaluate(() => JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage } }));
      assert.ok(!persisted.includes(previewPassword));
      assert.ok(!persisted.includes('preview-only'));
    });

    await suite.test('从设置保存三套主题后，登录预览在两个窗口尺寸均居中且可读', async () => {
      for (const [key, label] of [['neon', '深色霓虹'], ['mono', '深色极简'], ['light', '浅色科技']]) {
        await page.goto(`${url}#/settings`);
        await page.getByRole('group', { name: '选择主题' }).getByRole('button', { name: label }).click();
        await openLogin();
        await page.reload();
        await card.waitFor();
        assert.equal(await page.locator('html').getAttribute('data-theme'), key);
        for (const [width, height] of [[1440, 900], [2560, 1080]]) {
          await page.setViewportSize({ width, height });
          const layout = await card.evaluate(form => {
            const { x, y, width, height } = form.getBoundingClientRect();
            const label = form.querySelector('label');
            const styles = getComputedStyle(form);
            const canvas = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
            const luminance = (...layers) => {
              canvas.clearRect(0, 0, 1, 1);
              for (const color of layers) {
                canvas.fillStyle = color;
                canvas.fillRect(0, 0, 1, 1);
              }
              return [...canvas.getImageData(0, 0, 1, 1).data.slice(0, 3)].reduce((sum, channel, index) => {
                const normal = channel / 255;
                const linear = normal <= .04045 ? normal / 12.92 : ((normal + .055) / 1.055) ** 2.4;
                return sum + linear * [.2126, .7152, .0722][index];
              }, 0);
            };
            const foreground = luminance(getComputedStyle(label).color);
            const background = luminance(styles.getPropertyValue('--bg').trim(), styles.backgroundColor);
            return { width, height, dx: x + width / 2 - innerWidth / 2, dy: y + height / 2 - innerHeight / 2,
              scrollWidth: document.documentElement.scrollWidth, scrollHeight: document.documentElement.scrollHeight,
              contrast: (Math.max(foreground, background) + .05) / (Math.min(foreground, background) + .05) };
          });
          assert.ok(layout.width === 400 && layout.height < height && Math.abs(layout.dx) <= 1 && Math.abs(layout.dy) <= 1 &&
            layout.scrollWidth === width && layout.scrollHeight === height && layout.contrast >= 4.5,
          `${key} ${width}×${height}: ${JSON.stringify(layout)}`);
        }
      }
    });
    assert.deepEqual(errors, []);
  } finally {
    try { await browser?.close(); } finally { await server.close(); }
  }
});
