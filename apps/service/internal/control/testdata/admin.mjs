import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
const { chromium } = createRequire(new URL('../../../../app/package.json', import.meta.url))(
	'playwright',
)
const { url, token, output } = JSON.parse(readFileSync(0, 'utf8'))
const browser = await chromium.launch({ channel: 'chrome', timeout: 10000 })
const timer = setTimeout(() => browser.close(), 45000)
try {
	const page = await browser.newPage({ ignoreHTTPSErrors: true, viewport: { width: 1280, height: 800 } })
	page.setDefaultTimeout(5000)
	const errors = []
	page.on('pageerror', () => errors.push('uncaught exception'))
	const click = (selector) => page.locator(selector).click()
	const button = async (name) => page.getByRole('button', { name, exact: true }).click()
	const text = async (value) => page.getByText(value, { exact: true }).first().waitFor()
	const screenshot = async (name) => {
		if (output) await page.screenshot({ path: output + '/' + name + '.png', fullPage: true })
	}
	async function submit() {
		const read = page.waitForResponse(
			(r) => r.url().endsWith('/admin/users') && r.request().method() === 'GET',
		)
		await click('#confirm')
		assert.equal((await read).status(), 200)
		await page.locator('#refresh:enabled').waitFor()
	}
	await page.goto(url + '/admin/')
	await screenshot('login')
	await page.fill('#token', token)
	await click('#signin button')
	await text('设备测试')
	await screenshot('admin')
	await button('客户端请求')
	const request = page.locator('tbody tr').filter({ hasText: '添加平台账号' })
	await request.getByText('已下发 v1', { exact: true }).waitFor()
	await request.getByRole('button', { name: '查看详情' }).click()
	const detail = page.getByRole('dialog', { name: '添加平台账号' })
	assert.match(await detail.locator('#request-json').innerText(), /"platform": "douyin"/)
	assert.match(await detail.locator('#script-json').innerText(), /account.open_official_login/)
	assert.match(await detail.locator('#encryption-json').innerText(), /ECDH-ES/)
	assert.match(await detail.locator('#encryption-json').innerText(), /A256GCM/)
	assert.match(await detail.locator('#encryption-json').innerText(), /EdDSA/)
	await screenshot('client-request')
	await detail.getByRole('button', { name: '关闭' }).click()
	await button('设备与会话')
	await button('强制退出')
	await page.fill('#reason', '设备更换')
	await submit()
	await text('已撤销')
	await button('任务监控')
	await page.locator('tbody').getByText('待确认停止').waitFor()
	await button('账号管理')
	await click('#create')
	await page.fill('#username', '新账号')
	await page.fill('#password', randomBytes(20).toString('hex'))
	await submit()
	await text('新账号')
	for (const name of ['停用获客', '启用获客', '重置密码']) {
		await button(name)
		await page.fill('#reason', '权限检查')
		if (name === '重置密码') await page.fill('#password', randomBytes(20).toString('hex'))
		await submit()
	}
	await button('操作审计')
	await text('设备更换')
	await page.setViewportSize({ width: 390, height: 844 })
	await button('账号管理')
	await page.fill('#query', '新账号')
	await text('新账号')
	assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
	await screenshot('mobile')
	assert(await page.evaluate(() => !localStorage.length && !sessionStorage.length))
	await button('退出')
	await text('管理员登录')
	assert.equal(await page.locator('#token').inputValue(), '')
	assert.deepEqual(errors, [])
} finally {
	clearTimeout(timer)
	await browser.close()
}
