import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
const { chromium } = createRequire(new URL('../../../../app/package.json', import.meta.url))(
	'playwright',
)
const { url, token, output } = JSON.parse(readFileSync(0, 'utf8'))
const browser = await chromium.launch({
	channel: 'chrome', timeout: 10000,
	args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost', '--disable-component-update'],
})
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
	async function signIn() {
		await page.fill('#token', token)
		await click('#signin button')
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
	await signIn()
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
	await button('平台账号')
	const nickname = '<img src=x onerror="window.injected=true">'
	await text(nickname)
	assert.equal(await page.locator('tbody img').count(), 0)
	await page.fill('#query', '不匹配的平台编号')
	await text('没有匹配的记录')
	await page.fill('#query', 'platform-owner-private')
	await text(nickname)
	await page.reload()
	await signIn()
	await text(nickname)
	assert.equal(await page.locator('nav [aria-current="page"]').innerText(), '平台账号')
	await button('停用')
	await click('#confirm')
	assert(await page.locator('#reason').evaluate((input) => input.validity.valueMissing))
	await page.fill('#reason', '账号核验')
	await submit()
	await text('已停用')
	await button('修改限额')
	const adminAPI = url + '/api/v2/admin/platform-accounts'
	const headers = { Authorization: 'Bearer ' + token }
	const listed = await page.request.get(adminAPI, { headers })
	assert.equal(listed.status(), 200)
	const [current] = (await listed.json()).accounts
	const changed = await page.request.put(adminAPI + '/' + current.id, {
		headers,
		data: { revision: current.revision, paused: current.paused, limits: current.limits, reason: '另一管理员已保存' },
	})
	assert.equal(changed.status(), 200)
	await page.getByLabel('每日私信上限').fill('12')
	await page.fill('#reason', '降低每日私信上限')
	await click('#confirm')
	await text('这条记录已被修改。请关闭弹窗并刷新后重试。')
	await button('取消')
	const refreshed = page.waitForResponse((r) => r.url() === adminAPI && r.request().method() === 'GET')
	await click('#refresh')
	assert.equal((await refreshed).status(), 200)
	await page.locator('#refresh:enabled').waitFor()
	await button('修改限额')
	await page.getByLabel('每日私信上限').fill('12')
	await page.fill('#reason', '降低每日私信上限')
	await submit()
	await text('私信 12 条')
	await button('启用')
	await page.fill('#reason', '核验通过')
	await submit()
	await text('已启用')
	await screenshot('platform-accounts')
	await button('设备与会话')
	await button('强制退出')
	await page.fill('#reason', '设备更换')
	await submit()
	await text('已撤销')
	await button('任务监控')
	await page.locator('tbody').getByText('待确认停止').waitFor()
	await text('未登记账号')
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
