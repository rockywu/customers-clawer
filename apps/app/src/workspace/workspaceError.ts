const expired = '软件会话已失效，请重新登录。';

const accountControlMessages = new Set([
	'该账号已被管理员停用',
	'平台账号同步失败，请检查服务连接后重试。',
	'本次同步未返回该平台账号，请重新同步后重试。',
	'平台账号资料不符合登记要求，请重新核验。',
	'无法读写本机平台账号策略。',
	'尚未同步到该平台账号的策略。',
	'未同步到该账号的发送策略，剩余草稿未发送',
	'该账号今日已达该动作的发送上限，剩余草稿未发送',
	'该账号今日不允许采集线索。',
	'已达到该账号的每日线索上限。',
	'该账号今日剩余线索额度不足以继续原任务。',
]);

export function accountControlMessage(message?: string) {
	return message && accountControlMessages.has(message) ? message : undefined;
}

const actionMessages = new Map([
	['来源页面已变化，请重新选择。', '来源页面已变化，请重新选择。'],
	['补跑已启动，记录保存失败，请查看任务列表。', '补跑已启动，记录保存失败，请查看任务列表。'],
	['定时规则或运行记录已变化，请刷新后重试。', '定时规则或运行记录已变化，请刷新后重试。'],
	['本机今日触达已达 50 条，请改用生成草稿。', '本机今日触达已达 50 条，请改用生成草稿。'],
	['来源或草稿已变化，请刷新后重新选择。', '来源或草稿已变化，请刷新后重新选择。'],
	['同一客户请只选择一条来源。', '同一客户请只选择一条来源。'],
	['请检查回复长度、禁用词和触达方式。', '请检查回复长度、禁用词和触达方式。'],
	['当前生效脚本尚不支持小红书同行主页。', '当前生效脚本尚不支持小红书同行主页。'],
	['无法核对账号或来源链接，请刷新后重试。', '无法核对账号或来源链接，请刷新后重试。'],
	['该平台已有任务或授权正在运行。', '该账号有正在运行的窗口，请等窗口关闭后重试。'],
	['发送记录已变化或任务尚未退出，请刷新后核对。', '发送记录已变化或任务尚未退出，请刷新后核对。'],
	['当前脚本不支持多词采集完成后统一发送。', '当前脚本不支持多词统一发送。请选择只保存客户、生成草稿，或只使用一个搜索词。'],
	['请先确认搜索词，再启动任务。', '这条旧任务没有搜索词，请克隆任务并确认搜索词。'],
	['请选择同一平台的执行账号。', '所选账号不在同一个平台。请重新选择后再试。'],
	['执行账号已移除、平台不同或尚未核验。', '有账号暂时不能执行任务。请到平台账号页核验账号，再重新选择。'],
	['请先停止该账号的任务。', '这个账号还有任务在运行。请先停止任务，再重试。'],
	['当前账号已有任务在运行。', '这个账号还有任务在运行。请等任务结束后再试。'],
	['浏览器窗口已达到上限。', '浏览器窗口已满。请等任务结束，或在设置里调整窗口上限。'],
	['账号列表已变化，请刷新后重试。', '账号列表有变化。请刷新后再试。'],
	['该等待已结束或已处理，请刷新任务状态。', '这个等待已经结束或已处理。请刷新任务状态。'],
	['规则已删除。', '这条定时规则已删除。请刷新列表。'],
]);

const profileMessages = new Map([
	['AI 服务鉴权失败，请检查令牌和模型密钥。', 'AI 服务未通过身份验证，请联系管理员检查配置后重试。'],
	['模型余额不足，请检查额度。', 'AI 额度不足，请核对用量，补足额度后重试。'],
	['无法连接 AI 服务，请检查本地服务和网络。', '暂时连不上 AI 服务，请检查网络后重试。'],
	['AI 服务繁忙，请稍后再试。', 'AI 服务正忙，请稍后重试。'],
	['模型返回的画像不完整，原描述已保留。', 'AI 没有给出完整结果，原描述已保留。可以重试。'],
	['请检查原始意向描述。', '请检查客户描述是否完整，修改后再试。'],
]);

export function aiTimeLeft(expiresAt: number, now: number) {
	const seconds = Math.max(0, Math.ceil((expiresAt - now) / 1000));
	return seconds ? Math.floor(seconds / 60) + ' 分 ' + String(seconds % 60).padStart(2, '0') + ' 秒后结束本轮任务' : '本轮等待已结束';
}

export function aiWaitMessage(code: string) {
	switch (code) {
		case 'AI_OFFLINE': return '暂时连不上 AI 服务，请检查网络。';
		case 'AI_BUSY': return 'AI 服务正忙，可以稍后确认结果。';
		case 'AI_AUTH':
		case 'AI_PROVIDER': return 'AI 服务未能处理请求，请联系管理员检查配置。';
		case 'AI_QUOTA': return 'AI 额度不足，请先核对用量和余额。';
		case 'AI_OUTPUT': return 'AI 多次返回不完整的结果。';
		case 'AI_PENDING': return '原请求仍在处理。';
		case 'AI_TRANSPORT': return '连接中断，尚未确认请求结果。';
		case 'AI_MISSING': return '未查到原请求的回执。';
		default: return '还没确认 AI 请求的结果。';
	}
}

export function workspaceError(error: unknown, context: 'refresh' | 'action' | 'profile', action = '完成操作') {
	const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
	if (message === expired) return context === 'refresh' ? '登录已过期，请重新登录后再刷新。' : '登录已过期，请重新登录后再试。';
	if (context === 'refresh') return message === 'WORKSPACE_REFRESH_TIMEOUT'
		? '读取数据超时。应用还没有响应，恢复后会自动刷新；如果一直未恢复，请重新打开应用。'
		: '暂时读不到最新数据，可以重试刷新。';
	if (context === 'profile') return profileMessages.get(message) ?? '未取得 AI 分析结果，原描述已保留。本次可能已计费，请核对用量后再试。';
	return accountControlMessage(message) ?? actionMessages.get(message) ?? `无法确认是否已${action}。请先刷新并检查结果，不要重复操作。`;
}
