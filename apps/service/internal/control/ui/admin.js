'use strict'
const $ = (selector) => document.querySelector(selector)
const tabs = {
	users: ['账号管理', ['软件账号', '获客权限', '有效会话', '运行中', '待确认停止', '操作'], '账号'],
	sessions: [
		'设备与会话',
		['账号 / 设备', '软件会话', '获客授权', '最近联系', '登录 / 续期', '操作'],
		'账号、设备或会话',
	],
	tasks: [
		'任务监控',
		['账号 / 设备', '平台', '任务状态', '已保存', '最近心跳', '任务信息'],
		'账号、设备或任务',
	],
	requests: [
		'客户端请求',
		['时间', '账号 / 设备', '操作与接口', 'HTTP 状态', '脚本下发', '详情'],
		'接口、平台、请求编号或状态码',
	],
	audit: [
		'操作审计',
		['操作时间', '管理员', '软件账号', '操作', '权限版本', '原因 / 关联任务'],
		'账号、操作或原因',
	],
}
const actions = {
	create: '新建账号',
	reset: '重置密码',
	enable: '启用获客',
	disable: '停用获客',
	revoke: '强制退出',
}
const passwordLogin = Boolean($('#admin-username'))
const labels = {
	invalid_admin_login: '账号或密码错误，请重新输入。',
	admin_required: '登录已失效，请重新登录。',
	username_taken: '账号已存在，请更换账号名。',
	invalid_request: '请核对账号、初始密码长度和操作原因。',
	try_later: '请求频繁，请稍后重试。',
	not_found: '记录不存在，请刷新后重试。',
}
let token = '',
	snapshot,
	tab = 'users',
	page = 1,
	version = 0,
	busy = false,
	pending
const size = 10
const dialog = $('dialog')
const requestDetail = $('#request-detail')
const requestNames = {
	acquisition_create: '创建获客任务',
	acquisition_claim: '领取获客脚本',
}
function requestName(x) {
	if (x.kind === 'platform_account')
		return x.request?.operation === 'verify'
			? '重新核验账号'
			: x.request?.operation === 'add'
				? '添加平台账号'
				: '领取账号登录脚本'
	return requestNames[x.kind]
}
function showRequest(x) {
	$('#request-title').textContent = requestName(x)
	$('#request-meta').textContent = x.method + ' ' + x.path + ' · HTTP ' + x.status + ' · 请求 ' + x.id
	$('#request-json').textContent = JSON.stringify(x.request, null, 2)
	$('#response-json').textContent = JSON.stringify(x.response, null, 2)
	$('#request-script').hidden = !x.script
	$('#script-json').textContent = x.script ? JSON.stringify(x.script, null, 2) : ''
	$('#request-encryption').hidden = !x.envelope
	$('#encryption-json').textContent = x.envelope
		? JSON.stringify({ ...x.envelope, keyThumbprint: x.keyThumbprint }, null, 2)
		: ''
	requestDetail.showModal()
}
$('#request-close').onclick = () => requestDetail.close()
requestDetail.onclose = () => {
	for (const id of ['request-meta', 'request-json', 'response-json', 'script-json', 'encryption-json']) {
		$('#' + id).textContent = ''
	}
}
const node = (name, text, cls) => {
	const el = document.createElement(name)
	if (text != null) el.textContent = text
	if (cls) el.className = cls
	return el
}
function icon(id) {
	const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
	const use = document.createElementNS(svg.namespaceURI, 'use')
	use.setAttribute('href', '#' + id)
	svg.append(use)
	svg.classList.add('icon')
	svg.setAttribute('aria-hidden', true)
	return svg
}
const time = (s, full = false) =>
	s
		? new Date(s * 1000).toLocaleString('zh-CN', {
				year: full ? 'numeric' : undefined,
				month: '2-digit',
				day: '2-digit',
				hour: '2-digit',
				minute: '2-digit',
				second: '2-digit',
				hour12: false,
			})
		: '—'
function stack(...items) {
	const box = node('div')
	box.append(...items.filter(Boolean))
	return box
}
const badge = (text, style = 'off') => node('span', text, 'badge ' + style)
function details(title, ...fields) {
	const el = node('details')
	el.append(node('summary', title), ...fields.filter(Boolean).map((text) => node('code', text)))
	return el
}
function action(kind, item) {
	const el = node('button', actions[kind], ['disable', 'revoke'].includes(kind) ? 'danger' : '')
	el.onclick = () => edit(kind, item)
	return el
}
function select(key) {
	tab = key
	page = 1
	$('#query').value = ''
	for (const btn of $('nav').children) {
		if (btn.dataset.tab === tab) btn.setAttribute('aria-current', 'page')
		else btn.removeAttribute('aria-current')
	}
	$('#title').textContent = tabs[tab][0]
	$('#query').placeholder = '搜索' + tabs[tab][2]
	$('#create').hidden = tab !== 'users'
	const head = node('tr')
	head.append(...tabs[tab][1].map((text) => node('th', text)))
	$('thead').replaceChildren(head)
	render()
}
for (const [key, [name]] of Object.entries(tabs)) {
	const btn = node('button', name)
	btn.prepend(icon(key))
	btn.dataset.tab = key
	btn.onclick = () => select(key)
	$('nav').append(btn)
}
const valid = (s) => !s.revokedAt && s.sessionUntil > snapshot.serverTime
const online = (s) => valid(s) && s.lastSeenAt >= snapshot.serverTime - 60
function render() {
	if (!snapshot) return
	const { users, sessions, tasks, serverTime } = snapshot
	const names = new Map(users.map((u) => [u.userId, u.username]))
	const active = sessions.filter(valid)
	const running = tasks.filter((t) => t.state === 'running')
	const paused = tasks.filter((t) => t.state === 'stopping')
	const metrics = [
		['users', '软件账号', users.length],
		['sessions', '近 1 分钟在线', new Set(sessions.filter(online).map((s) => s.deviceId)).size],
		['tasks', '运行中任务', running.length],
		['stop', '待确认停止', paused.length],
	]
	$('#stats').replaceChildren(
		...metrics.map(([id, label, n]) => {
			const card = node('div', null, 'metric')
			card.append(icon(id), stack(label, node('strong', n)))
			return card
		}),
	)
	$('#refresh span').textContent = '更新于 ' + time(serverTime).slice(-8)
	const query = $('#query').value.trim().toLowerCase()
	const rows = (snapshot[tab] ?? []).filter((x) =>
		[
			names.get(x.userId),
			x.deviceId,
			x.userId,
			x.sessionId,
			x.grantId,
			x.acquisitionId,
			x.reason,
			x.actor,
			actions[x.action],
			x.kind && requestName(x),
			x.path,
			x.method,
			x.id,
			x.request?.platform,
			x.response?.acquisitionId,
			x.status,
			...(x.affectedTasks || []),
		].some((v) => v != null && String(v).toLowerCase().includes(query)),
	)
	if (tab === 'sessions') rows.sort((a, b) => b.lastSeenAt - a.lastSeenAt)
	if (tab === 'users') rows.sort((a, b) => a.username.localeCompare(b.username, 'zh-CN'))
	const pages = Math.max(1, Math.ceil(rows.length / size))
	page = Math.min(page, pages)
	const body = $('tbody')
	body.replaceChildren()
	for (const x of rows.slice((page - 1) * size, page * size)) {
		const name = node('b', names.get(x.userId))
		const count = (list) => String(list.filter((v) => v.userId === x.userId).length)
		let cells
		if (tab === 'users') {
			cells = [
				stack(name, node('small', x.mustChangePassword ? '待首次改密' : '权限版本 ' + x.accessVersion)),
				x.enabled ? badge('允许获客', 'good') : badge('已停用'),
				count(active),
				count(running),
				count(paused),
				stack(action('reset', x), action(x.enabled ? 'disable' : 'enable', x)),
			]
		} else if (tab === 'sessions') {
			const state = x.revokedAt ? '已撤销' : !valid(x) ? '已过期' : online(x) ? '最近在线' : '未见心跳'
			cells = [
				stack(
					name,
					details('设备 ' + x.deviceId.slice(0, 8), '设备 ' + x.deviceId, '会话 ' + x.sessionId),
				),
				stack(
					badge(state, online(x) ? 'good' : 'off'),
					node('small', x.reason || '截止 ' + time(x.sessionUntil)),
				),
				stack(
					valid(x) && x.grantUntil > serverTime ? badge('有效', 'good') : badge('已失效'),
					details(
						'授权详情',
						'授权 ' + x.grantId,
						'公钥指纹 ' + x.keyThumbprint,
						'签发 ' + time(x.issuedAt, true),
						'失效 ' + time(x.grantUntil, true),
						'权限版本 ' + x.accessVersion,
					),
				),
				time(x.lastSeenAt),
				stack(time(x.startedAt), node('small', time(x.renewedAt))),
				valid(x) ? action('revoke', x) : '—',
			]
		} else if (tab === 'tasks') {
			cells = [
				stack(name, node('small', x.deviceId.slice(0, 8))),
				stack(
					x.platform === 'douyin' ? '抖音' : '快手',
					node('small', x.platformVerified ? '客户端已核验' : '尚未报告核验'),
				),
				x.state === 'running' ? badge('运行中', 'good') : badge('待确认停止', 'warn'),
				x.saved + ' / ' + x.target,
				time(x.lastEventAt),
				details(
					x.acquisitionId.slice(0, 10),
					'任务 ' + x.acquisitionId,
					'轮次 ' + x.attemptId,
					'设备 ' + x.deviceId,
					'会话 ' + x.sessionId,
					'租约截止 ' + time(x.leaseUntil, true),
				),
			]
		} else if (tab === 'requests') {
			const view = node('button', '查看详情')
			view.onclick = () => showRequest(x)
			cells = [
				time(x.time, true),
				stack(names.get(x.userId) ?? '—', node('small', x.deviceId.slice(0, 8))),
				stack(node('b', requestName(x)), node('code', x.method + ' ' + x.path)),
				badge(String(x.status), x.status < 400 ? 'good' : 'warn'),
				x.envelope ? badge('已下发 v' + x.response.version, 'good') : badge('未下发'),
				view,
			]
		} else {
			cells = [
				time(x.time, true),
				x.actor,
				name,
				actions[x.action],
				x.before + ' → ' + x.after,
				stack(
					node('span', x.reason),
					x.sessionId && details('会话', x.sessionId),
					x.affectedTasks?.length && details(x.affectedTasks.length + ' 个任务', ...x.affectedTasks),
				),
			]
		}
		const row = node('tr')
		for (const [index, val] of cells.entries()) {
			const cell = node('td')
			cell.dataset.label = tabs[tab][1][index]
			cell.append(val)
			row.append(cell)
		}
		body.append(row)
	}
	$('#empty').textContent = rows.length
		? ''
		: query
			? '没有匹配的记录'
			: {
					users: '暂无软件账号',
					sessions: '暂无设备会话',
					tasks: '暂无运行中或待确认停止的任务',
					requests: '暂无客户端请求，操作桌面端后刷新。',
					audit: '暂无操作记录',
				}[tab]
	$('#count').textContent =
		(tab === 'audit' ? '最近 100 条中匹配 ' : tab === 'requests' ? '最近 200 条中匹配 ' : '共 ') +
		rows.length +
		' 条'
	$('#page').textContent = page + ' / ' + pages
	$('#prev').disabled = page <= 1
	$('#next').disabled = page >= pages
}
async function api(path, method = 'GET', body) {
	const res = await fetch('/api/v2/admin/' + path, {
		method,
		credentials: 'omit',
		redirect: 'error',
		signal: AbortSignal.timeout(12000),
		headers: { ...(token && { Authorization: 'Bearer ' + token }), 'Content-Type': 'application/json' },
		body: JSON.stringify(body),
	})
	const data = await res.json()
	if (!res.ok)
		throw Object.assign(new Error(labels[data.error] || '操作未成功，请刷新后核实。'), {
			code: data.error,
		})
	return data
}
function logout(message = '') {
	version++
	token = ''
	snapshot = null
	dialog.close()
	requestDetail.close()
	$('#edit').reset()
	$('#query').value = ''
	$('#signin').reset()
	$('#console').hidden = true
	$('tbody').replaceChildren()
	$('#stats').replaceChildren()
	$('#entry').hidden = false
	$('#error').textContent = message
	$(passwordLogin ? '#admin-username' : '#token').focus()
}
async function refresh() {
	const n = ++version
	$('#refresh').disabled = true
	try {
		const result = await api('users')
		if (version !== n) return
		const first = !snapshot
		snapshot = result
		$('#notice').textContent = ''
		$('#entry').hidden = true
		$('#console').hidden = false
		if (first) select(location.hash === '#requests' ? 'requests' : 'users')
		else render()
	} catch (err) {
		if (n !== version) return
		if (!snapshot || err.code === 'admin_required') logout(err.code ? err.message : '无法连接管理服务。')
		else $('#notice').textContent = '未能刷新，当前显示上次读取的数据。'
	} finally {
		if (n === version || !token) $('#refresh').disabled = false
	}
}
function edit(kind, item = {}) {
	if (busy) return
	version++
	$('#refresh').disabled = false
	pending = { kind, item }
	$('#edit').reset()
	$('#problem').textContent = ''
	const label = item.username || snapshot.users.find((u) => u.userId === item.userId)?.username
	$('#dialogTitle').textContent = actions[kind] + (label ? ' · ' + label : '')
	$('#summary').textContent = {
		create: '请通过安全渠道交付初始密码。首次登录必须修改密码。',
		reset: '所有设备将退出，运行中任务将请求停止。下次登录必须修改初始密码。',
		disable: '所有设备将退出，运行中任务将请求停止。停用期间无法登录。',
		enable: '用户需要重新登录，旧授权不会恢复。中断的任务不会自动启动。',
		revoke: '仅退出设备 ' + item.deviceId + ' 的会话 ' + item.sessionId + '，并请求停止该会话的任务。',
	}[kind]
	for (const [id, show] of Object.entries({
		username: kind === 'create',
		password: ['create', 'reset'].includes(kind),
		reason: kind !== 'create',
	})) {
		const input = $('#' + id)
		input.disabled = !show
		input.parentNode.hidden = !show
	}
	$('#confirm').textContent = actions[kind]
	$('#confirm').classList.toggle('danger', ['revoke', 'disable', 'reset'].includes(kind))
	dialog.showModal()
}
$('#edit').onsubmit = async (e) => {
	e.preventDefault()
	if (busy || !pending) return
	const { kind, item } = pending
	const path = 'users/' + item.userId
	const reason = $('#reason').value.trim()
	const password = $('#password').value
	const [url, method, data] = {
		create: ['users', 'POST', { username: $('#username').value.trim(), password }],
		reset: [path + '/reset-password', 'POST', { password, reason }],
		disable: [path + '/acquisition-access', 'PUT', { enabled: false, reason }],
		enable: [path + '/acquisition-access', 'PUT', { enabled: true, reason }],
		revoke: ['sessions/' + item.sessionId + '/revoke', 'POST', { reason }],
	}[kind]
	const n = ++version
	busy = true
	$('#confirm').disabled = $('#dismiss').disabled = true
	try {
		await api(url, method, data)
		if (n !== version) return
		dialog.close()
		if (kind === 'create') $('#query').value = data.username
		page = 1
		await refresh()
	} catch (err) {
		if (n !== version) return
		if (err.code === 'admin_required') logout(err.message)
		else if (err.code) $('#problem').textContent = err.message
		else {
			dialog.close()
			await refresh()
			$('#notice').textContent = '未收到操作结果，请核对账号状态和操作审计后再决定是否重试。'
		}
	} finally {
		busy = false
		$('#confirm').disabled = $('#dismiss').disabled = false
	}
}
dialog.oncancel = (e) => {
	if (busy) e.preventDefault()
}
dialog.onclose = () => {
	pending = null
	$('#edit').reset()
	$('#summary').textContent = ''
	$('#dialogTitle').textContent = ''
}
$('#dismiss').onclick = () => dialog.close()
$('#signin').onsubmit = async (e) => {
	e.preventDefault()
	const submit = $('#signin button')
	if (submit.disabled) return
	submit.disabled = true
	$('#error').textContent = ''
	try {
		if (passwordLogin) {
			const username = $('#admin-username').value.trim()
			const password = $('#admin-password').value
			$('#admin-password').value = ''
			token = (await api('login', 'POST', { username, password })).token
		} else {
			token = $('#token').value.trim()
			$('#token').value = ''
		}
		await refresh()
	} catch (err) {
		$('#error').textContent = err.code ? err.message : '无法连接管理服务。'
		$('#admin-password')?.focus()
	} finally {
		submit.disabled = false
	}
}
$('#logout').onclick = async () => {
	const revoke = passwordLogin && api('logout', 'POST')
	logout()
	if (!revoke) return
	const n = version
	try {
		await revoke
	} catch (err) {
		if (n === version && err.code !== 'admin_required')
			$('#error').textContent = '已退出本页，未能确认服务端会话已撤销。'
	}
}
$('#refresh').onclick = refresh
$('#create').onclick = () => edit('create')
$('#query').oninput = () => {
	page = 1
	render()
}
$('#prev').onclick = () => {
	page--
	render()
}
$('#next').onclick = () => {
	page++
	render()
}
setInterval(() => {
	if (
		snapshot &&
		!document.hidden &&
		!dialog.open &&
		!requestDetail.open &&
		!busy &&
		!$('#refresh').disabled &&
		!$('details[open]') &&
		!$('tbody').contains(document.activeElement)
	)
		refresh()
}, 5000)

// The local macOS console authenticates against its pinned development service.
const localAdmin = window.webkit?.messageHandlers?.clawerLocalAdmin
if (localAdmin && !passwordLogin) {
	localAdmin
		.postMessage(null)
		.then(async (credential) => {
			token = credential
			await refresh()
			if (snapshot) select('sessions')
		})
		.catch(() => logout('请使用管理员令牌登录。'))
}
