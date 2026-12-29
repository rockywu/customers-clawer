import { hm, localDateTime, MODES, type Lead, type ScheduleRun, type Task } from './model';
import { profileLevels } from './taskProfile';
import { accountControlMessage } from './workspaceError';

export function taskWhen(timestamp: number, now: Date) {
	return new Date(timestamp).toDateString() === now.toDateString() ? `今天 ${hm(timestamp)}` : localDateTime(timestamp);
}

export function taskTitle(task: Task) {
	return task.config?.ai?.target.trim() || (task.mode === 'keyword' && task.source ? `关键词「${task.source}」` :
		MODES[task.mode]);
}

export function taskStage(task: Task) {
	const accountMessage = accountControlMessage(task.stage);
	if (accountMessage) return accountMessage;
	if (task.diagnosticCode === 'AI_WAIT_TIMEOUT') return '等待处理 AI 异常超过 5 分钟，本轮任务已结束，已保存的客户仍可查看。';
	if (task.diagnosticCode === 'PLATFORM_SEND_RESULT_UNKNOWN' || task.stage.startsWith('发送结果未确认')) return '还不能确认消息是否发送。请先核对平台记录，不要重复发送。';
	if (task.stage.startsWith('本机今日触达已达') || task.stage.startsWith('未满足发送间隔')) return task.stage;
	if (task.diagnosticCode === 'DELIVERY_DUPLICATE') return '这位客户已有发送记录，或上次结果未确认。请先核对平台记录。';
	if (!task.diagnosticCode && task.state !== 'failed') return task.stage;
	if (task.state === 'stopped') return '任务已停止，已保存的线索仍可查看。';
	if (task.stage.includes('等待人工验证超时')) return '等待本人验证超时，原窗口已关闭。已保存的线索仍可查看。';
	if (task.stage.startsWith('平台要求验证') || task.diagnosticCode === 'PLATFORM_VERIFICATION_REQUIRED') return '平台要求本人验证。请检查已保存的结果，重新执行时在任务窗口完成验证。';
	if (task.stage.startsWith('登录已失效')) return '平台登录已失效，请重新登录。';
	if (task.stage === '上次运行中断，已保留本地结果') return '上次运行中断，已保存的线索仍可查看。';
	if (task.diagnosticCode === 'NETWORK' || task.stage.includes('net::ERR_')) return '暂时连不上平台，请检查网络后再试。';
	if (task.diagnosticCode === 'PAGE_TIMEOUT') return '平台页面没有及时响应，请检查页面后再试。';
	if (task.diagnosticCode === 'INSUFFICIENT') {
		const reason = task.searchProgress?.ended || '符合条件的线索不足';
		return `本次未达标，${reason}。已保存 ${task.saved} 人，目标 ${task.target} 人。`;
	}
	return task.state === 'failed' ? '任务中断，请查看详情再决定是否继续。' : '运行遇到问题，请查看任务详情。';
}

export function scheduleRunMessage(state: ScheduleRun['state'], reason?: string) {
	if (state !== 'failed' && state !== 'skipped') return reason;
	const accountMessage = accountControlMessage(reason);
	if (accountMessage) return accountMessage;
	if (reason?.startsWith('账号正忙')) return '账号还有任务在运行，请等任务结束。';
	if (reason === '浏览器窗口已达到上限。') return '浏览器窗口已满，请等任务结束或调整窗口上限。';
	if (reason === '平台账号需要处理' || reason?.startsWith('平台弹出验证') || reason?.startsWith('平台要求验证')) return '请先在平台账号页处理登录或验证。';
	if (reason?.startsWith('发送结果未确认')) return '还不能确认消息是否发送。请先核对平台记录，不要重复发送。';
	return state === 'failed' ? '这次运行未完成，请检查任务列表和平台账号。' : '本次未运行，请检查账号状态和定时规则。';
}

export function taskScreening(task: Task) {
	if (!task.config) return '筛选方式未记录';
	if (!task.config.ai) return '历史任务 · 未使用 AI 筛选';
	const profile = task.config.ai.profile;
	if (!profile) return '按原描述筛选';
	const level = profileLevels.find(([minimum]) => minimum === profile.minimum)?.[1];
	return `AI 筛选 · ${level ?? '最低'} ${profile.minimum} 分`;
}

export function taskAfter(task: Task) {
	const config = task.config;
	if (!config) return '处理方式未记录';
	if (!config.ai || config.channel === 'manual' || task.mode === 'live') return '只保存客户';
	const channel = config.channel === 'comment_reply' ? '评论' : '私信';
	return config.ai.send ? `自动发送${channel} · 每个作品最多 ${config.perVideo} 人` : `生成${channel}草稿，不发送`;
}

export function deliveryLimitCheck(task: Task | undefined, leads: Lead[]) {
	const config = task?.config;
	if (!task || !config?.ai?.send) return () => false;
	const sent = new Map<string, number>();
	for (const lead of leads) {
		const detail = lead.detail;
		if (lead.task !== task.id || !detail?.contentId) continue;
		if (detail.delivery !== 'unknown' && !(detail.delivery === 'verified' && detail.receipt)) continue;
		sent.set(detail.contentId, (sent.get(detail.contentId) ?? 0) + 1);
	}
	return (lead: Lead) => {
		const detail = lead.detail;
		return detail?.delivery === 'draft' && !!detail.contentId && (sent.get(detail.contentId) ?? 0) >= config.perVideo;
	};
}
