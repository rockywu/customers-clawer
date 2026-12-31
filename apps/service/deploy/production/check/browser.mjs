import {createRequire} from 'node:module'
import {readFileSync} from 'node:fs'
import {randomBytes} from 'node:crypto'
import {homedir} from 'node:os'
import {strict as assert} from 'node:assert'
const {chromium}=createRequire(new URL('../../../../app/package.json',import.meta.url))('playwright')
const acceptance=process.argv.includes('--acceptance')
const origin='https://radar.wujialei.com:8000'
const failures=[]
let browser
const timer=setTimeout(async()=>{
	console.error('后台验收超时')
	process.exitCode=1
	await browser?.close()
},75000)
try {
	browser=await chromium.launch({channel:'chrome',headless:true,timeout:15000})
	const page=await browser.newPage({viewport:{width:1440,height:900}})
	page.setDefaultTimeout(10000)
	page.on('pageerror',e=>failures.push(e.name))
	page.on('response',r=>{
		if(r.status()>=400 && !r.url().endsWith('/favicon.ico')) failures.push(new URL(r.url()).pathname+' '+r.status())
	})
	const response=await page.goto(origin+'/',{waitUntil:'domcontentloaded'})
	assert.equal(page.url(),origin+'/admin/')
	assert.equal(response.headers()['x-radar-acceptance'],acceptance?'1':undefined)
	await page.fill('#admin-username','admin')
	await page.fill('#admin-password',readFileSync(homedir()+'/.config/codex/secrets/customers-clawer-prod-admin-password','utf8').trim())
	await page.click('#signin button')
	await page.waitForSelector('#create')
	if (acceptance) {
		const username='browser-check-'+randomBytes(5).toString('hex')
		await page.click('#create')
		await page.fill('#username',username)
		await page.fill('#password',randomBytes(24).toString('hex'))
		await page.click('#confirm')
		await page.locator('tbody').getByText(username,{exact:true}).waitFor()
		console.log('PASS Chrome 管理员开户及列表回读')
	} else {
		await page.click('#create')
		await page.waitForSelector('#username')
		await page.click('#dismiss')
	}
	const tabs=page.locator('nav [data-tab]')
	assert.equal(await tabs.count(),9)
	for (const item of await tabs.all()) {
		const tab=await item.getAttribute('data-tab')
		const endpoint={'platform-accounts':'platform-accounts',keywords:'keywords',programs:'workflows'}[tab]
		const wait=endpoint && page.waitForResponse(origin+'/api/v2/admin/'+endpoint)
		await item.click()
		if (wait) assert.ok((await wait).ok())
		assert.equal(await item.getAttribute('aria-current'),'page')
	}
	await page.reload()
	await page.waitForSelector('#console')
	const logout=page.waitForResponse(origin+'/api/v2/admin/logout')
	await page.click('#logout')
	assert.ok((await logout).ok())
	await page.waitForSelector('#admin-username')
	assert.deepEqual(failures,[])
	console.log('PASS Chrome 登录、开户窗口、9 个栏目、刷新恢复、退出')
} finally {
	await browser?.close()
	clearTimeout(timer)
}
