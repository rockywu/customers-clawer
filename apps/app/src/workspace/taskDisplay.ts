import { hm, localDateTime, MODES, type Lead, type Task } from './model';
import { profileLevels } from './taskProfile';

export function taskWhen(timestamp: number, now: Date) {
	return new Date(timestamp).toDateString() === now.toDateString() ? `今天 ${hm(timestamp)}` : localDateTime(timestamp);
}

export function taskTitle(task: Task) {
	return task.config?.ai?.target.trim() || (task.mode === 'keyword' && task.source ? `关键词「${task.source}」` :
		task.config?.ai === null ? (task.mode === 'live' ? '保存全部发弹幕的观众' : '保存全部评论者') : MODES[task.mode]);
}

export function taskScreening(task: Task) {
	if (!task.config) return '筛选方式未记录';
	if (!task.config.ai) return '不用 AI · 保存全部';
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
		if (lead.task !== task.id || detail?.delivery !== 'verified' || !detail.receipt || !detail.contentId) continue;
		sent.set(detail.contentId, (sent.get(detail.contentId) ?? 0) + 1);
	}
	return (lead: Lead) => {
		const detail = lead.detail;
		return detail?.delivery === 'draft' && !!detail.contentId && (sent.get(detail.contentId) ?? 0) >= config.perVideo;
	};
}
