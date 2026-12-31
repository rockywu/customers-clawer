import { createHash, createPublicKey, generateKeyPairSync, randomBytes, verify } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { compactDecrypt, compactVerify, importPKCS8, importSPKI } from 'jose'

const web = 'https://radar.wujialei.com:8000'
const api = 'https://api-radar.wujialei.com:8000'
const full = process.argv.includes('--acceptance')
const paid = process.argv.includes('--model')
const failedModels = []
let count = 0
function check(ok, message) {
	if (!ok) throw Error(message)
}
check(!paid || full, '模型调用仅限独立验收库')
function secret(name) {
	const path = homedir() + '/.config/codex/secrets/customers-clawer-prod-' + name
	check((statSync(path).mode & 0o077) === 0, '凭据文件权限不正确')
	return readFileSync(path, 'utf8').trim()
}
const random = () => randomBytes(16).toString('hex')
const digest = data => createHash('sha256').update(data).digest('hex')
const bearer = token => ({authorization: 'Bearer ' + token})
async function request(base, path, headers = {}, body, expected = 200, method = body === undefined ? 'GET' : 'POST') {
	const res = await fetch(base + path, {
		method, headers: {'content-type':'application/json', ...headers}, body: JSON.stringify(body),
		redirect: 'manual', signal: AbortSignal.timeout(paid ? 105000 : 15000),
	})
	const text = await res.text()
	const data = res.headers.get('content-type')?.includes('application/json') ? JSON.parse(text) : text
	const label = method + ' ' + path.split('/').map(x => /^[0-9a-f]{32,}$/.test(x) ? ':id' : x).join('/')
	check(res.status === expected, label + ' HTTP ' + res.status + ' 预期 ' + expected + ' ' +
		(/^[a-z_]{1,50}$/.test(data?.error) ? data.error : ''))
	if (full) check(res.headers.get('x-radar-acceptance') === '1', '验收标记缺失，停止写入')
	if (expected === 302) check(res.headers.get('location') === '/admin/', '跳转错误')
	count++
	return data
}
const admin = (path, ...args) => request(web, '/api/v2/admin/' + path, ...args)
const client = (path, ...args) => request(api, '/api/v2/' + path, ...args)
const model = (op, ...args) => request(api, '/api/' + op, ...args)
const origin = {origin:web}
const password = secret('admin-password')
const creds = {username:'admin',password}
await request(web, '/', {}, undefined, 302)
check((await request(web, '/admin/')).includes('id="admin-username"'), '密码表单未加载')
for (const file of ['admin.css','admin.js']) check((await request(web,'/admin/'+file)).length > 500, file)
await admin('users', {}, undefined, 403)
await admin('login', {origin:api}, {}, 403)
await request(web, '/api/v2/me', {}, undefined, 404)
await request(api, '/admin/', {}, undefined, 404)
await client('admin/users', {}, undefined, 404)
await request(api, '/internal/model-auth', {}, undefined, 404)
check((await request(api,'/')).status === 'ok', '服务健康检查失败')
const id = random()
const taskPath = 'acquisitions/' + id
for (const path of ['me','keywords','acquisitions/release',taskPath,taskPath+'/leads/'+digest(id)]) {
	await client(path,{},undefined,401)
}
for (const path of [
	'auth/challenge','auth/login','auth/refresh','auth/logout','acquisition-grants','acquisitions',
	'platform-accounts/claim','platform-accounts/renew','platform-accounts/sync','inbox/claim','inbox/renew','inbox/release',
	...['keywords','stop-ack','delete','interruptions','leads','claim','events','cancel'].map(op=>taskPath+'/'+op),
]) await client(path,{},{},401)
for (const path of ['users','users/'+id+'/reset-password','sessions/'+id+'/revoke','keywords',
	'workflows','workflows/activate','workflows/revoke']) await admin(path,{},{},403)
for (const path of ['users/'+id+'/acquisition-access','platform-accounts/'+id,'keywords/'+id]) {
	await admin(path,{},{},403,'PUT')
}
for (const op of ['profile','analyze','search','reply','inbox-reply','receipt']) await model(op, {}, {}, 401)
console.log('PASS 域名、后台资源、未登录和跨域隔离')
const auth = {...origin, ...bearer((await admin('login',origin,creds)).token)}
try {
	const dashboard = await admin('users',auth)
	check(Array.isArray(dashboard.users) && dashboard.programs?.length === 10, '账号或脚本数量异常')
	console.log('软件用户',dashboard.users.length,'启用',dashboard.users.filter(u=>u.enabled).length)
	if (process.argv.includes('--empty')) check(!dashboard.users.length,'正式库存在软件账号')
	const publisher = createPublicKey(readFileSync(new URL('../../../internal/control/publisher.pub',import.meta.url)))
	for (const {sha256} of dashboard.programs) {
		const p = await admin('programs/'+sha256,auth)
		const signed = ['clawer-program-v1',p.version,p.entry,sha256].join('\n')
		check(digest(p.code) === sha256 && verify(null,Buffer.from(signed),publisher,Buffer.from(p.signature,'base64')), '脚本校验失败')
	}
	for (const path of ['platform-accounts','keywords','keyword-stats','workflows']) {
		check(typeof await admin(path,auth) === 'object',path)
	}
	console.log('PASS 管理员、平台账号、词库、统计、工作流、10 份脚本与发布签名')
	if (full) await acceptance()
} finally {
	await admin('logout',auth,undefined,200,'POST')
	await admin('users',auth,undefined,403)
}
check(!failedModels.length,'模型检查失败 '+failedModels.join(','))
console.log('PASS 退出及会话失效，共',count,'个 HTTP 检查')

async function acceptance() {
	const dev = {'x-device-token':secret('desktop-token')}
	const key = await importPKCS8(secret('desktop.pem'),'ECDH-ES')
	const signer = await importSPKI(secret('signing.pub'),'EdDSA')
	const decrypt = async (jwe, k) => Buffer.from((await compactDecrypt(jwe,k,{
		keyManagementAlgorithms:['ECDH-ES'],contentEncryptionAlgorithms:['A256GCM']
	})).plaintext).toString()
	let ephemeral
	async function proof() {
		const pair = generateKeyPairSync('ec',{namedCurve:'prime256v1'})
		ephemeral = pair.privateKey
		const publicKeySpki = pair.publicKey.export({type:'spki',format:'der'}).toString('base64')
		const {challenge} = await client('auth/challenge',dev,{publicKeySpki})
		return decrypt(await decrypt(challenge,key),ephemeral)
	}
	const username = 'api-check-'+random().slice(0,10)
	let pw = random()
	const reason = '部署验收'
	const u = await admin('users',auth,{username,password:pw})
	check(u.enabled && u.mustChangePassword && u.userId,'开户失败')
	const path = 'users/'+u.userId+'/'
	const access = enabled => admin(path+'acquisition-access',auth,{enabled,reason},200,'PUT')
	const login = async(newPassword='') => {
		const result = await client('auth/login',dev,{username,password:pw,newPassword,proof:await proof()})
		if (newPassword) pw = newPassword
		return {...dev,...bearer(result.sessionToken),'x-grant-id':result.grantId}
	}
	try {
		await admin('users',auth,{username,password:pw},409)
		await client('auth/login',dev,{username,password:pw},403)
		const next = random()
		const s = await client('auth/login',dev,{username,password:pw,newPassword:next,proof:await proof()})
		pw=next
		const h = {...dev,...bearer(s.sessionToken),'x-grant-id':s.grantId}
		check((await client('me',h)).userId===u.userId,'软件登录身份不符')
		await admin('users',h,undefined,403)
		const refresh = {requestId:random(),refreshToken:s.refreshToken}
		const rotated = await client('auth/refresh',h,refresh)
		check(rotated.refreshToken && (await client('auth/refresh',h,refresh)).refreshToken===rotated.refreshToken,'刷新幂等性')
		const grant = await client('acquisition-grants',h,{proof:await proof()})
		await client('keywords',h,undefined,403)
		h['x-grant-id']=grant.grantId
		console.log('PASS 开户、重复开户拒绝、首次改密、设备挑战、刷新、换钥、权限边界')
		const unseal = async (envelope,nonce) => {
			const signed = await compactVerify(envelope,signer,{algorithms:['EdDSA']})
			const m = JSON.parse(await decrypt(Buffer.from(signed.payload).toString(),ephemeral))
			check(m.nonce===nonce && m.userId===u.userId && m.grantId===grant.grantId && m.deviceId===s.deviceId &&
			m.sessionId===s.sessionId && m.expiresAt>Date.now()/1000 && digest(m.program.code)===m.program.sha256,'领取包身份或摘要不符')
			return m
		}
		const nonce=random()
		const account = await unseal((await client('platform-accounts/claim',h,{platform:'douyin',operation:'verify',schema:3,nonce})).envelope,nonce)
		await client('platform-accounts/renew',h,{ticket:account.ticket,sha256:account.program.sha256})
		const word = '书法入门'
		const batch={kind:'search',userId:u.userId,platform:'douyin',texts:[word,word],note:'',reason}
		const added = await admin('keywords',auth,batch)
		check(added.added===1 && added.skipped===1,'关键词去重失败')
		check((await client('keywords',h)).search.some(k=>k.text===word),'关键词同步失败')
		const entry = (await admin('keywords',auth)).keywords.find(k=>k.userId===u.userId)
		const edit = {revision:entry.revision,enabled:false,note:'',reason}
		await admin('keywords/'+entry.id,auth,edit,200,'PUT')
		await admin('keywords/'+entry.id,auth,edit,409,'PUT')
		check((await client('acquisitions/release',h)).version===5,'当前脚本版本异常')
		const input={requestId:random(),platform:'douyin',mode:'keyword',filter:'semantic',schema:3,target:1}
		const job=await client('acquisitions',h,input)
		check(job.acquisitionId && (await client('acquisitions',h,input)).acquisitionId===job.acquisitionId,'任务幂等性')
		const task='acquisitions/'+job.acquisitionId
		const claim={schema:3,nonce:random(),saved:0}
		const result=await client(task+'/claim',h,claim)
		const manifest=await unseal(result.envelope,claim.nonce)
		const attemptId=result.attemptId
		check(manifest.acquisitionId===job.acquisitionId && manifest.attemptId===attemptId,'任务绑定不符')
		await client(task+'/events',h,{attemptId,seq:1,type:'progress',saved:0})
		check((await client(task,h)).seq===1,'进度未保存')
		await client(task+'/cancel',h,{})
		await client(task+'/stop-ack',dev,{attemptId,type:'stopped',stopToken:result.stopToken})
		check((await client(task,h)).state==='cancelled','取消失败')
		await client(task+'/delete',h,{attemptId})
		check((await admin('users',auth)).requests.some(x=>x.userId===u.userId),'无客户端请求记录')
		console.log('PASS 词库、平台脚本领取、续租、任务创建与幂等、验签解密、进度、取消、删除、请求记录')
		await model('receipt',{...h,'x-grant-id':random()},{},403)
		await model('receipt',h,{op:'search',requestId:random(),digest:digest('')},404)
		if (paid) {
			const probe=await modelChecks(h)
			check(probe,'所有模型调用均缺少有效回执')
			const otherName='isolation-'+random().slice(0,10)
			const initial=random()
			const other=await admin('users',auth,{username:otherName,password:initial})
			try {
				const session=await client('auth/login',dev,{username:otherName,password:initial,newPassword:random(),proof:await proof()})
				const headers={...dev,...bearer(session.sessionToken),'x-grant-id':session.grantId,'x-model-user':u.userId}
				const result=await model('receipt',headers,probe,404)
				check(result.error==='receipt_missing','跨账号回执隔离失败')
				console.log('PASS 模型回执按软件用户隔离')
			} finally {
				await admin('users/'+other.userId+'/acquisition-access',auth,{enabled:false,reason},200,'PUT')
			}
		}
		await client('auth/logout',h,{})
		await client('me',h,undefined,401)
		const second=await login()
		const {sessionId}=await client('me',second)
		await admin('sessions/'+sessionId+'/revoke',auth,{reason})
		await client('me',second,undefined,401)
		const third=await login()
		pw=random()
		await admin(path+'reset-password',auth,{password:pw,reason})
		await client('me',third,undefined,401)
		const last=await login(random())
		await access(false)
		await model('receipt',last,{},401)
		await access(true)
		await client('me',last,undefined,401)
		check((await admin('users',auth)).audit.some(a=>a.userId===u.userId && a.action==='reset' && a.actor==='admin'),'重置审计缺失')
		console.log('PASS 登出、强退、重置密码、停用、恢复、旧会话拒绝、审计')
	} finally {
		await access(false)
	}
}

async function modelChecks(h) {
	const target='成人书法培训，寻找咨询毛笔入门课程、开课时间与费用的学员，排除同行推广。'
	const instruction='仅根据咨询内容简短回答，不虚构价格和时间。'
	const comment={id:'question',text:'成人零基础书法课程怎么报名？',candidate:1}
	const persona={target}
	const cases=[
		['search',{target,instruction:'给出书法初学者常用的搜索词'},r=>!!r.term],
		['profile',{target},r=>!!r.profile?.description],
		['analyze',{version:4,channel:'manual',complete:true,persona,instruction:'判断是否有课程报名意向',comments:[comment],replyLimit:1},r=>r.decisions?.length===1],
		['analyze',{version:4,persona,instruction:'判断是否有课程报名意向',comments:[comment],keywords:['书法入门'],
			scenarios:['询问报名流程'],video:{title:'零基础书法课程介绍'}},r=>r.decisions?.length===1 && r.decisions[0].index===1],
		['reply',{channel:'comment_reply',instruction,persona,comment},r=>r.commentId===comment.id && !!r.text],
		['inbox-reply',{instruction,messages:[{role:'customer',text:comment.text}]},r=>!!r.text || r.handoff===true],
	]
	let probe
	for (const [op,fields,validate] of cases) {
		const body={requestId:random(),...fields}
		try {
			const output=await model(op,h,body)
			check(validate(output),'模型响应字段异常')
			probe={op,requestId:body.requestId,digest:digest(JSON.stringify(body))}
			const receipt=await model('receipt',h,probe)
			check(JSON.stringify(receipt)===JSON.stringify(output),'回执不符')
			console.log('PASS MiniMax',op,'及回执')
		} catch (err) {
			failedModels.push(op)
			console.error(op,err.message)
		}
	}
	return probe
}
