'use strict'
const $ = (selector) => document.querySelector(selector)
const tabs = {
	users: ['账号管理', ['软件账号', '获客权限', '有效会话', '运行中', '待确认停止', '操作'], '账号'],
	'platform-accounts': [
		'平台账号',
		['平台账号', '所属软件账号', '状态', '今日用量（北京时间）', '每日限额', '最近同步', '操作'],
		'昵称、平台编号、软件账号或平台',
	],
	keywords: ['关键词', ['词条', '软件账号', '平台', '状态', '备注', '最近修改', '操作'], '词条、备注、账号或平台'],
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
    interruptions: [
        '中断日志',
        ['领取时间', '软件账号 / 设备', '获客脚本', '中断原因', '已读 / 已存', '详情'],
        '软件账号、任务、平台或错误码',
    ],
    requests: [
		'客户端请求',
		['时间', '账号 / 设备', '操作与接口', 'HTTP 状态', '脚本下发', '详情'],
		'接口、平台、请求编号或状态码',
	],
	programs: ['脚本库', ['平台', '行为 / 入口', '版本', '代码大小', '依赖模块', '代码 SHA-256', '操作'], '平台、行为、入口或摘要'],
	audit: [
		'操作审计',
		['操作时间', '管理员', '操作对象', '操作', '版本', '原因 / 关联任务'],
		'账号、操作或原因',
	],
}
const actions = {
	workflow_upload: '上传脚本候选',
	workflow_activate: '切换脚本版本',
	workflow_revoke: '撤销脚本版本',
	create: '新建账号',
	reset: '重置密码',
	enable: '启用获客',
	disable: '停用获客',
	revoke: '强制退出',
	accountPause: '停用',
	accountEnable: '启用',
	accountLimits: '修改限额',
	platform_account_update: '修改平台账号设置',
	keywordAdd: '批量新增',
	keywordPause: '停用',
	keywordEnable: '启用',
	keywordNote: '改备注',
	keyword_add: '批量新增关键词',
	keyword_update: '修改关键词',
}
const keywordKinds = { search: '搜索词库', stop: '停用词', forbidden: '回复禁用词', stats: '效果统计' }
const keywordStatColumns = ['搜索词', '软件账号', '平台', '视频数', '已读评论', '命中', '保存客户', '每百条评论保存人数']
let keywordKind = 'search', keywordRange = 7
const accountHealth = { ok: '正常', verify: '需本人验证', relogin: '需重新登录' }
const limitFields = ['lead', 'comment', 'message', 'intervalMin', 'intervalMax']
const passwordLogin = Boolean($('#admin-username'))
const labels = {
	invalid_admin_login: '账号或密码错误，请重新输入。',
	admin_required: '登录已失效，请重新登录。',
	username_taken: '账号已存在，请更换账号名。',
	invalid_request: '请核对账号、初始密码长度和操作原因。',
	try_later: '请求频繁，请稍后重试。',
	not_found: '记录不存在，请刷新后重试。',
	state_conflict: '这条记录已被修改。请关闭弹窗并刷新后重试。',
	keyword_limit: '词条最多保存 5000 条。本次未新增任何词条。',
}
const sessionKey = 'clawer.admin.session'
let token = passwordLogin ? sessionStorage.getItem(sessionKey) || '' : '',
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
const programDetail = $('#program-detail')
const operationNames = { add: '添加账号', verify: '核验账号', keyword: '关键词获客', peer: '同行获客', live: '直播获客' }
const platformNames = { douyin: '抖音', kuaishou: '快手', xhs: '小红书' }
let programRequest = 0
async function showProgram(info) {
	const id = ++programRequest
	const [platform, operation] = info.entry.split('.')
	$('#program-title').textContent = platformNames[platform] + ' · ' + operationNames[operation] + ' · v' + info.version
	$('#program-meta').textContent = info.entry + ' · ' + info.bytes.toLocaleString() + ' 字节 · Ed25519 发布签名'
	$('#program-digest').textContent = 'SHA-256  ' + info.sha256
	$('#module-count').textContent = '查看 ' + info.modules.length + ' 个打包模块'
	$('#program-modules').textContent = info.modules.join('\n')
	$('#program-code').textContent = '正在读取代码…'
	$('#program-entry').disabled = true
	programDetail.querySelector('details').open = false
	programDetail.showModal()
	try {
		const program = await api('programs/' + info.sha256)
		if (id !== programRequest || !programDetail.open) return
		if (program.sha256 !== info.sha256 || program.entry !== info.entry || program.version !== info.version)
			throw Error('version mismatch')
		const code = $('#program-code')
		code.textContent = program.code
		code.scrollTop = 0
		code.scrollLeft = 0
		$('#program-entry').disabled = false
		$('#program-entry').onclick = () => {
			code.scrollTop = code.scrollHeight
			code.focus()
		}
	} catch (err) {
		if (id !== programRequest) return
		if (err.code === 'admin_required') logout(err.message)
		else $('#program-code').textContent = '无法读取此版本的脚本，请检查服务端归档。'
	}
}
$('#program-close').onclick = () => programDetail.close()
programDetail.onclose = () => {
	programRequest++
	$('#program-code').textContent = ''
	$('#program-modules').textContent = ''
	$('#program-entry').onclick = null
}
function showRequest(x) {
	$('#request-program').hidden = !x.program && !x.workflow
	$('#request-program-entry').textContent = x.program ? x.program.entry + ' · v' + x.program.version + ' · ' + x.program.bytes.toLocaleString() + ' 字节' : x.workflow ? x.workflow.entry + ' · JSON ' + x.workflow.revision + ' · ' + x.workflow.sha256 : ''
	$('#view-program').hidden = !x.program
	$('#view-program').onclick = x.program ? () => showProgram(x.program) : null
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
	$('#view-program').onclick = null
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
	const el = node('button', actions[kind], ['disable', 'revoke', 'accountPause', 'keywordPause'].includes(kind) ? 'danger' : '')
	el.onclick = () => edit(kind, item)
	return el
}
const interruptionDetail = $('#interruption-detail')
const phaseNames = {
    script:'领取并校验脚本', browser:'启动 Chrome', official:'打开官方页面', login:'检查登录状态',
    identity:'核对本人资料', verified:'账号核验通过', manual:'等待人工验证', recheck:'复核搜索页',
    results:'等待搜索结果', search:'搜索关键词', source:'打开来源', list:'读取作品', comments:'读取评论',
    live:'读取直播间', save:'保存线索', other:'执行脚本步骤',
}
const reasons = {
    VERIFICATION_RECOVERED:'验证后已完成',
    PLATFORM_VERIFICATION_REQUIRED:'检测到平台验证信号', RISK_UNCONFIRMED:'未能确认页面验证状态',
    RECHECK_TIMEOUT:'搜索结果预检超时',
    RECHECK_INPUT_UNAVAILABLE:'搜索预检超时：搜索框不可用或不唯一',
    RECHECK_QUERY_CHANGED:'搜索预检超时：搜索框内容与任务搜索词不一致',
    RECHECK_RESULTS_MISSING:'搜索预检超时：页面未生成搜索结果区域',
    RECHECK_RESULTS_AMBIGUOUS:'搜索预检超时：出现多个搜索结果区域',
    RECHECK_RESULTS_HIDDEN:'搜索预检超时：搜索结果区域不可见',
    RECHECK_RESULTS_UNSTABLE:'搜索预检超时：结果区域未连续稳定 2 秒',
    RECHECK_VERIFICATION_PENDING:'搜索预检超时：检测到验证尚未完成',
    RECHECK_PAGE_CHANGED:'搜索预检超时：页面已离开抖音官方站点', PLATFORM_LOGIN_REQUIRED:'平台登录失效', CHANGED:'平台账号或会话变化',
    SCRIPT_INVALID:'脚本校验失败', SCRIPT_EXPIRED:'脚本授权到期', LEASE_LOST:'续期未获确认',
    PLATFORM_COLLECTION_COMMENTS_UNCONFIRMED:'评论未能核实，已保留采集进度',
    PLATFORM_COLLECTION_LIST_UNCONFIRMED:'作品列表未能核实',
    STOP:'任务已停止', PAGE_TIMEOUT:'页面响应超时', TIMEOUT:'任务超时', INSUFFICIENT:'已结束，未达标',
    SELECTOR_AMBIGUOUS:'页面元素不唯一', NAVIGATION:'页面已跳转', STORAGE:'本地保存失败',
    CLOSED:'浏览器已关闭', NETWORK:'页面网络异常', WORKER_EXIT:'采集进程异常退出',
    PREVIOUS_EXIT:'上次运行意外中断', HISTORY_UNKNOWN:'旧版未记录错误码', UNEXPECTED:'脚本执行异常',
    PIPE_FAILED:'脚本传输失败', START_FAILED:'采集进程启动失败', CHROME:'Chrome 启动失败',
    PLATFORM_RISK_OBSERVATION_TIMEOUT:'验证状态检查超时', LOGIN_TIMEOUT:'平台登录超时',
}
const sources = {dialog:'浏览器对话框', frame:'嵌入页面', document:'主页面', text:'页面文字', element:'页面元素'}
function showInterruption(x, name) {
    $('#interruption-meta').textContent = [name, x.entry, 'v'+x.version, '接收于 '+time(x.receivedAt,true)].join(' · ')
    $('#interruption-reason').textContent = (reasons[x.code] || '平台脚本中断') + (x.backfill ? ' · 旧版补传，仅保留最终状态' : '')
    $('#interruption-evidence').textContent = [
        '事件代码  '+x.code, x.source && '触发来源  '+sources[x.source], x.rule && '检测规则  '+x.rule,
        x.inspection && '检查结果  '+x.inspection, x.line && '发布脚本行号  '+x.line,
        '账号核验  '+(x.verified?'已通过':'未确认')+'    已读取 '+x.reads+'    已保存 '+x.saved,
    ].filter(Boolean).join('\n')
    const steps = $('#interruption-steps')
    steps.replaceChildren()
    for (const step of x.steps || []) {
        const row = node('div')
        row.append(node('code','+'+(step.ms/1000).toFixed(3)+' 秒'),node('span',phaseNames[step.stage] || step.stage))
        steps.append(row)
    }
    if (!steps.childElementCount) steps.textContent = x.backfill ? '旧版没有保存分步日志，无法还原触发时的页面。' : '未取得执行阶段记录。'
    $('#interruption-ids').textContent = ['任务  '+x.acquisitionId,'轮次  '+x.attemptId,'设备  '+x.deviceId,
        '接收时的任务状态  '+(['failed','interrupted'].includes(x.state) && x.code==='STOP' ? '已停止' :
            x.code==='INSUFFICIENT' && ['failed','interrupted'].includes(x.state) ? '未达标' : {failed:'已中断',completed:'已完成',running:'运行中',cancelled:'已取消',stopping:'待确认停止',interrupted:'已中断'}[x.state] || x.state)].join('\n')
    const request = snapshot.requests.find(r=>r.kind==='acquisition_claim' && r.response?.attemptId===x.attemptId && r.response?.acquisitionId===x.acquisitionId)
    $('#interruption-request').hidden = !request
    $('#interruption-request').onclick = request ? ()=>showRequest(request) : null
    interruptionDetail.showModal()
}
$('#interruption-close').onclick = () => interruptionDetail.close()
interruptionDetail.onclose = () => {
    $('#interruption-request').onclick=null
    for (const id of ['meta','reason','evidence','steps','ids']) $('#interruption-'+id).replaceChildren()
}
function hashTab() {
	return location.hash.slice(1).split('/')[0]
}
function rememberTab() {
	const suffix = tab === 'keywords' ? '/' + keywordKind + (keywordKind === 'stats' ? '/' + keywordRange : '') : ''
	history.replaceState(null, '', '#' + tab + suffix)
}
function select(key, reload = true) {
	tab = key
	rememberTab()
	page = 1
	$('#query').value = ''
	for (const btn of $('nav').children) {
		if (btn.dataset.tab === tab) btn.setAttribute('aria-current', 'page')
		else btn.removeAttribute('aria-current')
	}
	$('#title').textContent = tabs[tab][0]
	const isKeyword = tab === 'keywords'
	const isStats = isKeyword && keywordKind === 'stats'
	$('#query').placeholder = '搜索' + (isStats ? '搜索词、账号或平台' : tabs[tab][2])
	$('#create').hidden = tab !== 'users'
	$('#keyword-tools').hidden = !isKeyword
	$('#keyword-kind').value = keywordKind
	$('#keyword-range').hidden = !isStats
	$('#keyword-range').value = keywordRange
	$('#keyword-create').hidden = !isKeyword || isStats
	$('#keyword-result').hidden = true
	$('#keyword-result').textContent = ''
	const head = node('tr')
	head.append(...(isStats ? keywordStatColumns : tabs[tab][1]).map((text) => node('th', text)))
	$('thead').replaceChildren(head)
	render()
	if (reload && (tab === 'platform-accounts' || isKeyword)) void refresh()
}
$('#keyword-kind').onchange = (event) => {
	keywordKind = event.target.value
	select('keywords')
}
$('#keyword-range').onchange = (event) => {
	keywordRange = Number(event.target.value)
	rememberTab()
	page = 1
	render()
}
$('#keyword-create').onclick = () => edit('keywordAdd', { kind: keywordKind })
for (const [key, [name]] of Object.entries(tabs)) {
	const btn = node('button', name)
	btn.prepend(icon(key === 'platform-accounts' ? 'key' : key === 'keywords' ? 'search' : key))
	btn.dataset.tab = key
	btn.onclick = () => select(key)
	$('nav').append(btn)
}
const valid = (s) => !s.revokedAt && s.sessionUntil > snapshot.serverTime
const online = (s) => valid(s) && s.lastSeenAt >= snapshot.serverTime - 60
const normalizeKeywordQuery = (text) => text.trim().toLowerCase().replace(/\s+/g, ' ')
function keywordMatches(row, query, names) {
	return [row.text || row.term, row.note, names.get(row.userId) || row.userId || '全部软件账号',
		platformNames[row.platform] || '全部平台'].some((value) => value != null && normalizeKeywordQuery(value).includes(query))
}
function keywordStatsForRange(report) {
	if (!report) return []
	const first = new Date(report.serverDay + 'T00:00:00Z')
	first.setUTCDate(first.getUTCDate() - keywordRange + 1)
	const start = first.toISOString().slice(0, 10)
	const totals = new Map()
	for (const row of report.stats) {
		if (row.date < start) continue
		const key = JSON.stringify([row.userId, row.platform, row.term])
		const total = totals.get(key)
		if (!total) totals.set(key, { ...row })
		else for (const field of ['videos', 'reads', 'matches', 'saved']) total[field] += row[field]
	}
	return [...totals.values()].sort((a, b) => b.saved - a.saved || a.term.localeCompare(b.term, 'zh-CN'))
}
function render() {
	if (workflowPanel.hidden && tab === 'programs') void workflowAction(async ()=>'')
	workflowPanel.hidden = tab !== 'programs'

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
	const isStats = tab === 'keywords' && keywordKind === 'stats'
	const keywordQuery = normalizeKeywordQuery(query)
	const rows = tab === 'keywords'
		? (isStats ? keywordStatsForRange(snapshot.keywordStats) : snapshot.keywords ?? [])
			.filter((row) => (isStats || row.kind === keywordKind) && keywordMatches(row, keywordQuery, names))
		: (snapshot[tab] ?? []).filter((x) =>
		[
			names.get(x.userId),
			x.deviceId,
			x.userId,
			x.sessionId,
			x.grantId,
			x.acquisitionId,
			x.account,
			x.owner,
			x.nickname,
			x.platform,
			x.platform && platformNames[x.platform],
			x.attemptId, x.code, reasons[x.code], x.rule,
			x.reason,
			x.actor,
			actions[x.action],
			x.kind && requestName(x),
			x.program?.entry,
			x.entry,
			x.sha256,
			x.entry && platformNames[x.entry.split('.')[0]],
			x.entry && operationNames[x.entry.split('.')[1]],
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
	if (tab === 'keywords' && !isStats) rows.sort((a, b) => a.text.localeCompare(b.text, 'zh-CN'))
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
		} else if (tab === 'platform-accounts') {
			cells = [
				stack(node('b', x.nickname || '未填写昵称'), details(platformNames[x.platform], '平台编号 ' + x.owner, '账号 ID ' + x.id)),
				x.username || '—',
				stack(badge(x.paused ? '已停用' : '已启用', x.paused ? 'off' : 'good'), node('small', accountHealth[x.health]), x.reason && details('操作原因', x.reason)),
				x.day === snapshot.accountServerDay
					? stack(node('small', '线索 ' + x.used.lead + ' 条'), node('small', '评论回复 ' + x.used.comment + ' 条'), node('small', '私信 ' + x.used.message + ' 条'))
					: '今日未上报',
				stack(node('small', '线索 ' + x.limits.lead + ' 条'), node('small', '评论回复 ' + x.limits.comment + ' 条'),
					node('small', '私信 ' + x.limits.message + ' 条'), node('small', '发送间隔 ' + x.limits.intervalMin + '–' + x.limits.intervalMax + ' 秒')),
				time(x.syncedAt, true),
				stack(action(x.paused ? 'accountEnable' : 'accountPause', x), action('accountLimits', x)),
			]
		} else if (tab === 'keywords') {
			cells = isStats ? [
				node('b', x.term, 'keyword-text'), names.get(x.userId) || x.userId, platformNames[x.platform],
				x.videos, x.reads, x.matches, x.saved,
				x.reads ? (100 * x.saved / x.reads).toLocaleString('zh-CN', { maximumFractionDigits: 2 }) : '—',
			] : [
				node('b', x.text, 'keyword-text'), x.userId ? x.username || x.userId : '全部软件账号', platformNames[x.platform] || '全部平台',
				badge(x.enabled ? '已启用' : '已停用', x.enabled ? 'good' : 'off'), node('span', x.note || '—', 'keyword-text'),
				time(x.updatedAt, true), stack(action(x.enabled ? 'keywordPause' : 'keywordEnable', x), action('keywordNote', x)),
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
					platformNames[x.platform] ?? '未知平台',
					node('small', x.platformVerified ? '客户端已核验' : '尚未报告核验'),
					!x.account && node('small', '未登记账号'),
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
					x.account && '平台账号 ID ' + x.account,
					'租约截止 ' + time(x.leaseUntil, true),
				),
			]
		} else if (tab === 'programs') {
			const [platform, operation] = x.entry.split('.')
			const view = node('button', '查看代码')
			view.onclick = () => showProgram(x)
			cells = [
				node('b', platformNames[platform]),
				stack(node('b', operationNames[operation]), node('small', x.entry)),
				badge('v' + x.version, 'good'),
				(x.bytes / 1024).toFixed(1) + ' KB',
				String(x.modules.length),
				node('code', x.sha256.slice(0, 12) + '…'),
				view,
			]
		} else if (tab === 'interruptions') {
            const [platform,operation]=x.entry.split('.')
            const view=node('button','查看详情')
            view.onclick=()=>showInterruption(x,names.get(x.userId) || '—')
            cells=[
                time(x.startedAt,true),
                stack(name,node('small',x.deviceId.slice(0,8))),
                stack(node('b',platformNames[platform]+' · '+operationNames[operation]),node('small','v'+x.version+' · '+x.acquisitionId.slice(0,10))),
                stack(badge(reasons[x.code] || '平台脚本中断',x.code==='VERIFICATION_RECOVERED'?'good':'warn'),node('code',x.code)),
                x.reads+' / '+x.saved,view,
            ]
        } else if (tab === 'requests') {
			const view = node('button', '查看详情')
			view.onclick = () => showRequest(x)
			cells = [
				time(x.time, true),
				stack(names.get(x.userId) ?? '—', node('small', x.deviceId.slice(0, 8))),
				stack(node('b', requestName(x)), node('code', x.method + ' ' + x.path)),
				badge(String(x.status), x.status < 400 ? 'good' : 'warn'),
				x.envelope ? stack(badge(x.workflow ? '已下发 JSON ' + x.workflow.revision : '已下发 v' + x.response.version, 'good'), node('small', x.workflow ? x.workflow.entry : x.program ? '完整代码 · ' + x.program.entry : '仅规则')) : badge('未下发'),
				view,
			]
		} else {
			cells = [
				time(x.time, true),
				x.actor,
				x.action === 'keyword_add' || x.action === 'keyword_update'
					? (x.keywordIds?.length ? details('关键词', ...x.keywordIds) : '关键词')
					: x.account ? details('平台账号', x.account) : name,
				actions[x.action],
				x.action.startsWith('keyword_') ? '—' : x.before + ' → ' + x.after,
				stack(
					node('span', x.reason),
					x.sessionId && details('会话', x.sessionId),
					x.affectedTasks?.length && details(x.affectedTasks.length + ' 个任务', ...x.affectedTasks),
					x.action === 'keyword_add' && node('small', '新增 ' + x.added + ' 条，跳过 ' + x.skipped + ' 条'),
				),
			]
		}
		const row = node('tr')
		for (const [index, val] of cells.entries()) {
			const cell = node('td')
			cell.dataset.label = (isStats ? keywordStatColumns : tabs[tab][1])[index]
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
					'platform-accounts': snapshot['platform-accounts'] ? '暂无已登记的平台账号' : '尚未读取平台账号',
					keywords: isStats ? (snapshot.keywordStats ? '所选日期内暂无统计' : '尚未读取效果统计')
						: snapshot.keywords ? '暂无词条' : '尚未读取词条',
					sessions: '暂无设备会话',
					tasks: '暂无运行中或待确认停止的任务',
					interruptions: '暂无获客中断日志',
					requests: '暂无客户端请求，操作桌面端后刷新。',
					programs: '当前没有可用的完整脚本。',
					audit: '暂无操作记录',
				}[tab]
	$('#count').textContent =
		(tab === 'audit' ? '最近 100 条中匹配 ' : ['requests','interruptions'].includes(tab) ? '最近 200 条中匹配 ' : '共 ') +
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
const workflowPanel = $('#workflow-panel')
let workflowBusy = false
async function loadWorkflows() {
	const previousToken = token
	const data = await api('workflows')
	if (!token || previousToken !== token) return
	const list = $('#workflow-list')
	list.replaceChildren()
	for (const item of data.versions) {
		const {entry,revision,bytes,sha256} = item.version
		const previous = data.activeByEntry?.[entry] ?? data.active
		const active = sha256 === previous
		const row = node('div')
		row.className = 'tools'
		row.append(node('b', entry + ' · ' + revision),node('code',sha256),
			node('small',bytes.toLocaleString()+' 字节'),node('span',item.revoked?'已撤销':active?'当前生效':'候选或历史版'))
		if (!item.revoked) {
			for (const [action,label] of [['activate','设为生效'],['revoke','撤销']]) {
				if (active && action === 'activate') continue
				const button = node('button',label)
				button.type = 'button'
				button.onclick = () => {
					if (!window.confirm(label+' '+entry+' '+revision+'？')) return
					void workflowAction(async () => {
						await api('workflows/'+action,'POST',{sha256,previous})
						return label+'已确认。'
					})
				}
				row.append(button)
			}
		}
		list.append(row)
	}
	if (!data.versions.length) list.textContent = '还没有上传已签名的 JSON 脚本。'
}
async function workflowAction(task) {
	if (workflowBusy) return
	workflowBusy = true
	const status = $('#workflow-status')
	status.textContent = ''
	try {
		const message = await task()
		await loadWorkflows()
		status.textContent = message
	} catch (error) {
		if (error.code === 'admin_required') logout(error.message)
		else status.textContent = error.message || '暂时无法读取脚本版本。'
	} finally {
		workflowBusy = false
	}
}
$('#workflow-refresh').onclick = () => workflowAction(async ()=>'已读回当前版本。')
$('#workflow-upload').onclick = () => workflowAction(async () => {
	const file = $('#workflow-file').files?.[0]
	if (!file || file.size > 1024*1024) throw Error('请选择不超过 1 MiB 的签名包。')
	const signed = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer()))
	const result = await api('workflows','POST',signed)
	$('#workflow-file').value = ''
	return '已上传 '+result.revision+'，候选尚未生效。'
})
function logout(message = '') {
	version++
	token = ''
	workflowPanel.hidden = true
	$('#workflow-list').replaceChildren()
	$('#workflow-file').value = ''
	if (passwordLogin) sessionStorage.removeItem(sessionKey)
	snapshot = null
	dialog.close()
	requestDetail.close()
	interruptionDetail.close()
	programDetail.close()
	$('#edit').reset()
	$('#query').value = ''
	$('#keyword-result').textContent = ''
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
		snapshot = { ...result, 'platform-accounts': snapshot?.['platform-accounts'], accountServerDay: snapshot?.accountServerDay,
			keywords: snapshot?.keywords, keywordStats: snapshot?.keywordStats }
		$('#notice').textContent = ''
		$('#entry').hidden = true
		$('#console').hidden = false
		if (first) {
			const key = hashTab()
			if (key === 'keywords') {
				const [, kind, range] = location.hash.slice(1).split('/')
				if (Object.hasOwn(keywordKinds, kind)) keywordKind = kind
				keywordRange = range === '30' ? 30 : 7
			}
			select(Object.hasOwn(tabs, key) ? key : 'users', false)
		} else render()
		if (tab === 'platform-accounts') {
			const { accounts, serverDay } = await api('platform-accounts')
			if (version !== n) return
			snapshot['platform-accounts'] = accounts
			snapshot.accountServerDay = serverDay
			render()
		} else if (tab === 'keywords') {
			const isStats = keywordKind === 'stats'
			const data = await api(isStats ? 'keyword-stats' : 'keywords')
			if (version !== n) return
			if (isStats) snapshot.keywordStats = data
			else snapshot.keywords = data.keywords
			render()
		}
	} catch (err) {
		if (n !== version) return
		if (err.code === 'admin_required') logout(err.message)
		else if (!snapshot) {
			$('#entry').hidden = false
			$('#error').textContent = '无法连接管理服务，请刷新重试。'
		} else if (tab === 'platform-accounts' && !snapshot['platform-accounts']) {
			$('#notice').textContent = '未能读取平台账号，请刷新重试。'
		} else if (tab === 'keywords' && !(keywordKind === 'stats' ? snapshot.keywordStats : snapshot.keywords)) {
			$('#notice').textContent = '未能读取关键词数据，请刷新重试。'
		} else $('#notice').textContent = '未能刷新，当前显示上次读取的数据。'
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
	const keywordAdd = kind === 'keywordAdd'
	const keywordEdit = kind.startsWith('keyword')
	const label = (keywordEdit && (item.text || keywordKinds[item.kind])) ||
		(kind.startsWith('account') && (item.nickname || platformNames[item.platform])) ||
		item.username || snapshot.users.find((u) => u.userId === item.userId)?.username
	$('#dialogTitle').textContent = actions[kind] + (label ? ' · ' + label : '')
	$('#summary').textContent = {
		create: '请通过安全渠道交付初始密码。首次登录必须修改密码。',
		reset: '所有设备将退出，运行中任务将请求停止。下次登录必须修改初始密码。',
		disable: '所有设备将退出，运行中任务将请求停止。停用期间无法登录。',
		enable: '用户需要重新登录，旧授权不会恢复。中断的任务不会自动启动。',
		revoke: '仅退出设备 ' + item.deviceId + ' 的会话 ' + item.sessionId + '，并请求停止该会话的任务。',
		accountPause: '停用后不能用这个平台账号创建或领取任务，正在运行的任务将请求停止。',
		accountEnable: '允许使用这个平台账号创建和领取任务。已停止的任务不会自动启动。',
		accountLimits: '每日限额设为 0 表示不允许该动作。两次发送的最短间隔不能大于最长间隔。',
		keywordAdd: '每批最多 100 条，每行最多 40 个字。同类、同范围的重复词会跳过。',
		keywordPause: '停用后，桌面端下次同步时不再收到这条词。',
		keywordEnable: '启用后，桌面端下次同步时会按适用范围收到这条词。',
		keywordNote: '备注只在后台显示，不影响桌面端收到的词。',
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
	$('#account-limits').hidden = $('#account-limits').disabled = kind !== 'accountLimits'
	$('#keyword-add').hidden = $('#keyword-add').disabled = !keywordAdd
	$('#keyword-note-label').hidden = $('#keyword-note').disabled = !keywordAdd && kind !== 'keywordNote'
	$('#keyword-note').value = item.note || ''
	if (keywordAdd) {
		const options = (first, values) => [['', first], ...values].map(([value, label]) => new Option(label, value))
		$('#keyword-user').replaceChildren(...options('全部软件账号', snapshot.users.map((user) => [user.userId, user.username])))
		$('#keyword-platform').replaceChildren(...options('全部平台', Object.entries(platformNames)))
	}
	$('#reason').placeholder = keywordEdit ? '将写入审计，请勿填写词条内容'
		: kind.startsWith('account') ? '将写入审计，请勿填写平台编号或昵称' : '将写入操作审计'
	if (kind === 'accountLimits') {
		for (const field of limitFields) $('#limit-' + field).value = item.limits[field]
	}
	$('#confirm').textContent = actions[kind]
	$('#confirm').classList.toggle('danger', ['revoke', 'disable', 'reset', 'accountPause', 'keywordPause'].includes(kind))
	dialog.showModal()
}
$('#edit').onsubmit = async (e) => {
	e.preventDefault()
	if (busy || !pending) return
	const { kind, item } = pending
	const path = 'users/' + item.userId
	const reason = $('#reason').value.trim()
	const password = $('#password').value
	const accountEdit = kind.startsWith('account')
	const keywordEdit = kind.startsWith('keyword')
	const [url, method, data] = accountEdit ? ['platform-accounts/' + item.id, 'PUT', {
		revision: item.revision,
		paused: kind === 'accountLimits' ? item.paused : kind === 'accountPause',
		limits: kind === 'accountLimits'
			? Object.fromEntries(limitFields.map((field) => [field, $('#limit-' + field).valueAsNumber]))
			: item.limits,
		reason,
	}] : keywordEdit ? (kind === 'keywordAdd' ? ['keywords', 'POST', {
		kind: item.kind, userId: $('#keyword-user').value, platform: $('#keyword-platform').value,
		texts: $('#keyword-texts').value.split('\n').filter((line) => line.trim()), note: $('#keyword-note').value, reason,
	}] : ['keywords/' + item.id, 'PUT', {
		revision: item.revision, enabled: kind === 'keywordNote' ? item.enabled : kind === 'keywordEnable',
		note: kind === 'keywordNote' ? $('#keyword-note').value : item.note, reason,
	}]) : {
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
		const result = await api(url, method, data)
		if (n !== version) return
		dialog.close()
		if (kind === 'create') $('#query').value = data.username
		page = 1
		await refresh()
		if (keywordEdit && snapshot && tab === 'keywords') {
			$('#keyword-result').hidden = false
			$('#keyword-result').textContent = kind === 'keywordAdd' ? `新增 ${result.added} 条，跳过 ${result.skipped} 条重复词。` : '词条已更新。'
		}
	} catch (err) {
		if (n !== version) return
		if (err.code === 'admin_required') logout(err.message)
		else if (err.code) $('#problem').textContent = err.code !== 'invalid_request' ? err.message
			: keywordEdit ? '请核对词条数量和长度、备注及操作原因，不要填写控制字符。'
			: accountEdit ? '请核对每日限额、两次发送间隔和操作原因。' : err.message
		else {
			dialog.close()
			await refresh()
			$('#notice').textContent = keywordEdit ? '未收到操作结果，请核对词条和操作审计后再决定是否重试。'
				: '未收到操作结果，请核对账号状态和操作审计后再决定是否重试。'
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
			sessionStorage.setItem(sessionKey, token)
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
		!interruptionDetail.open &&
		!programDetail.open &&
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
	const hasTab = Object.hasOwn(tabs, hashTab())
	localAdmin
		.postMessage(null)
		.then(async (credential) => {
			token = credential
			await refresh()
			if (snapshot && !hasTab) select('sessions')
		})
		.catch(() => logout('请使用管理员令牌登录。'))
}


if (passwordLogin && token) {
	$('#entry').hidden = true
	refresh()
}
