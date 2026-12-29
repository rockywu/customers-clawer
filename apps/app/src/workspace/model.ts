import type { CustomerProfile, Fit } from '../../runner/profile';
export const DAY = 86_400_000;
const standardPlatforms = { douyin: '抖音', kuaishou: '快手' } as const;
export const PLATFORMS = { ...standardPlatforms, xhs: '小红书' } as const;
export function platformOptions(xhsPeer?: boolean): Partial<typeof PLATFORMS> {
	return xhsPeer ? PLATFORMS : standardPlatforms;
}
export function modeOptions(platform: Platform): Partial<typeof MODES> {
	return platform === 'xhs' ? { peer: MODES.peer } : MODES;
}
export const MODES = { keyword: '关键词找客', peer: '同行找客', live: '直播找客' } as const;
export const SOURCE_LABELS = { keyword: '找客关键词', peer: '同行主页链接', live: '直播间链接' };
export const ACCOUNT_STATES = {
	ok: ['已核验', 'ok'],
	running: ['运行中', 'run'],
	relogin: ['需重新登录', 'bad'],
	captcha: ['需人工验证', 'warn'],
	unverified: ['未核验', ''],
} as const;
export const TASK_STATES = {
	running: ['运行中', 'run'],
	done: ['已完成', 'ok'],
	insufficient: ['未达标', 'warn'],
	failed: ['已中断', 'bad'],
	stopped: ['已停止', ''],
	queued: ['排队中', 'accent'],
} as const;
export const RUN_STATES = {
	stopped: TASK_STATES.stopped,
	done: ['已完成', 'ok'],
	started: ['运行中', 'run'],
	insufficient: ['未达标', 'warn'],
	failed: ['失败', 'bad'],
	skipped: ['已跳过', 'warn'],
	missed: ['错过', ''],
	ignored: ['已忽略', ''],
	pending: ['等待中', 'accent'],
} as const;
export const WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
export const PAGES = {
	home: ['工作台', 'home'],
	accounts: ['平台账号', 'users'],
	tasks: ['获客任务', 'radar'],
	schedules: ['定时任务', 'clock'],
	leads: ['线索', 'leads'],
	settings: ['设置', 'gear'],
} as const;

export type Platform = keyof typeof PLATFORMS;
export type Mode = keyof typeof MODES;
export type Page = keyof typeof PAGES;
export type Query = Record<string, string | undefined>;
export type Navigate = (page: Page, query?: Query) => void;

export function workspaceHref(path: string, query: Query = {}) {
	const search = new URLSearchParams();
	for (const [key, value] of Object.entries(query)) if (value) search.set(key, value);
	return `#/${path}${search.size ? '?' + search : ''}`;
}

export function taskHref(id: number, query?: Query) {
	return workspaceHref(`tasks/${id}`, query);
}

export interface Account {
	browse?: { id: number; url: string; token: string; selected: boolean } | null;
	loginStage?: string | null;
	policy?: {
		paused: boolean;
		reason: string;
		limits: { lead: number; comment: number; message: number };
		used: { lead: number; comment: number; message: number };
	} | null;
	id: string;
	platform: Platform;
	name: string;
	handle: string;
	remark: string;
	state: keyof typeof ACCOUNT_STATES;
	verified: number;
	today: number;
	cap: number;
	color: number;
	removed?: boolean;
}
export interface Task {
	config?: {
		ai: AISettings | null;
		channel: Draft['channel'];
		perVideo: number;
		requestedTarget: number | null;
		autoSearch: boolean | null;
	};
	videos?: number | null;
	searchProgress?: {
		index: number; round: number; action?: string; ended: string; events: string[];
		order?: number[]; orderReason?: string; suggestReview?: boolean; lowYieldRounds?: number;
		lastSuccess?: string; lastFailure?: string; nextAction?: string; recoveries?: number;
		verifiedLists?: number; returns?: number; postOpenSkips?: number; partialHistory?: boolean;
		filters?: {expired:number; unknown:number; outsideRegion:number; unknownRegion:number};
		terms: {term: string; turns: number; videos: number; duplicates: number; eligible?: number; matches?: number; reads: number; analyzed: number; saved: number; ms: number; last: string}[];
	} | null;
	commentStats?: { expired: number; unknown: number; analyzed: number; outsideRegion?: number; unknownRegion?: number; priorRecipients?: number } | null;
	aiSkipped?: number;
	aiSplits?: number;
	skipped?: number;
	skipReason?: string | null;
	aiWait?: { event: string; op: string; code: string; reason: string; waits: number; allowNew: boolean; receiptOnly: boolean; expiresAt: number } | null;
	workflowVersion?: string;
	workflowNode?: string | null;
	exitSync?: 'pending' | 'interrupted' | 'cancelled' | 'failed' | 'completed' | null;
	workerExited?: boolean;
	exitClean?: boolean | null;
	diagnosticCode?: string | null;
	resumable?: boolean;
	id: number;
	account: string;
	mode: Mode;
	source: string;
	searchTerms?: string[];
	commentDays?: number;
	commentRegions?: string[];
	target: number;
	saved: number;
	reads: number;
	state: keyof typeof TASK_STATES;
	stage: string;
	created: number;
	schedule: string | null;
	scriptVersion?: number | null;
	acquisitionId?: string | null;
}
export type Replacement = { replacement: string; remaining: number };
export interface AISettings {
	profile?: CustomerProfile;
	target: string;
	goal: string;
	keywords: string;
	forbidden: string;
	strict: boolean;
	send: boolean;
	rules: { condition: string; goal: string; fixed: boolean; examples: string }[];
}
export interface TaskFields {
	ai: AISettings;
	platform: Platform;
	mode: Mode;
	accounts: string[];
	source: string;
	searchTerms?: string[];
	commentDays?: number;
	commentRegions?: string[];
	target: number;
}
export interface Draft extends TaskFields {
	perVideo: number;
	channel: 'manual' | 'comment_reply' | 'private_message';
}

export function taskSourcePlaceholder(platform: Platform, mode: Mode) {
	if (platform === 'xhs') return 'https://www.xiaohongshu.com/user/profile/…';
	if (mode === 'keyword') return '例如：小户型装修';
	if (platform === 'douyin') return mode === 'peer' ? 'https://www.douyin.com/user/…' : 'https://live.douyin.com/…';
	return mode === 'peer' ? 'https://www.kuaishou.com/profile/…' : 'https://live.kuaishou.com/u/…';
}

export function taskSourceError(platform: Platform, mode: Mode, source: string) {
	if (platform === 'xhs' && mode !== 'peer') return '小红书仅支持同行主页。';
	if (!source) return `请填写${SOURCE_LABELS[mode]}。`;
	if (mode === 'keyword') return [...source].length <= 2048 ? '' : '找客关键词最多 2048 字。';
	const invalid = `请填写有效的${PLATFORMS[platform]}${SOURCE_LABELS[mode]}。`;
	if ([...source].length > 2048 || /[\p{White_Space}#\\]/u.test(source)) return invalid;
	let url: URL;
	try { url = new URL(source); } catch { return invalid; }
	if (url.protocol !== 'https:' || url.port || url.username || url.password) return invalid;
	const path = url.pathname.replace(/\/+$/, '');
	const matches = (host: string, pattern: RegExp) => url.hostname === host && pattern.test(path);
	if (platform === 'xhs') return matches('www.xiaohongshu.com', /^\/user\/profile\/[\w-]+$/) && !source.includes('?') ? '' : '请填写不含查询参数的小红书主页链接。';
	if (platform === 'douyin') {
		if (mode === 'live') return matches('live.douyin.com', /^\/[\w-]+$/) ? '' : invalid;
		return matches('www.douyin.com', /^\/user\/[\w-]+$/) || matches('v.douyin.com', /^\/[\w-]+$/) ||
			matches('www.iesdouyin.com', /^\/share\/user\/[\w-]+$/) ? '' : invalid;
	}
	if (mode === 'peer') return matches('www.kuaishou.com', /^\/profile\/[\w-]+$/) ? '' : invalid;
	return url.hostname === 'live.kuaishou.com' && (/^\/u\/[\w-]+$/.test(path) ||
		url.searchParams.getAll('liveStreamId').some(Boolean)) ? '' : invalid;
}

export function pickableAccount(account?: Account): account is Account {
	return !!account && !account.removed && !!account.verified && account.state !== 'relogin' && !account.policy?.paused;
}
export function accountLeadCap(account: Account) {
	return Math.min(account.cap, account.policy?.limits.lead ?? account.cap);
}
export interface ScheduleRule {
	type: 'once' | 'daily' | 'weekly' | 'interval';
	at: string;
	times: string[];
	weekdays: number[];
	every: number;
	from: string;
	to: string;
}
// Older local records may not have screening settings.
export type SavedDraft = Omit<Draft, 'ai'> & { ai?: AISettings | null };
export interface Schedule extends Omit<TaskFields, 'ai'> {
	ai?: AISettings | null;
	id: string;
	name: string;
	enabled: boolean;
	rule: ScheduleRule;
	jitter: number;
	missed: 'catch_up' | 'skip';
	grace: number;
	conflict: 'wait' | 'skip';
	waitMinutes?: 15 | 30;
	savedAt?: number;
	last: { at: number; result: 'done' | 'insufficient' | 'stopped' | 'failed'; saved?: number; reason?: string } | null;
}
export interface ScheduleRun {
	schedule: string;
	account: string;
	at: number;
	state: keyof typeof RUN_STATES;
	reason: string;
}
export const DELIVERY = { blocked: '草稿未通过检查，已保留线索', draft: '草稿', unknown: '结果待核实，勿重复发送', verified: '已确认发送' };
export const ARCHIVE = { pending: '待归档', saved: '服务端已保存', local: '仅本机' };
export function fitLevel(n: number) {
	return n >= 85 ? '高度匹配' : n >= 70 ? '明确意向' : n >= 60 ? '值得核实' : n >= 30 ? '潜在需求' : '低匹配';
}
export const INTENT = ['未评估', '一般需求', '明确咨询', '高意向'];
export interface Lead {
	platform?: Platform;
	subject?: string;
	confirmedAt?: number | null;
	canConfirm?: boolean;
	canEditReply?: boolean;
	localReply?: { text: string; channel: 'private_message' | 'comment_reply'; revision: string; at: number; blocked?: boolean } | null;
	parentCommentId?: string | null;
	rootCommentId?: string | null;
	source?: string;
	commentId?: string;
	published?: string | null;
	entry?: string;
	mode?: Mode;
	archive?: keyof typeof ARCHIVE;
	detail?: {
		observed?: number;
		commentRegion?: string | null;
		fit?: Fit;
		title: string;
		contentId: string;
		score?: number;
		scenario?: string;
		reason?: string;
		demand?: string;
		draft?: string;
		channel?: string;
		delivery?: keyof typeof DELIVERY;
		receipt?: string;
	} | null;
	id: number;
	name: string;
	comment: string;
	profile?: string;
	account: string;
	task: number;
	at: number;
}
export interface Settings {
	autostart: boolean;
	tray: boolean;
	autorun: boolean;
	windows: number;
	notify: boolean;
	sleepGuard: boolean;
}
export interface WorkspaceData {
	xhsPeer?: boolean;
	deliveryUsed?: number;
	previewOpen?: boolean;
	keywordLibrary?: { search: KeywordEntry[]; stop: KeywordEntry[] };
	accounts: Account[];
	tasks: Task[];
	schedules: Schedule[];
	runs: ScheduleRun[];
	leads: Lead[];
	settings: Settings;
	draft?: SavedDraft | null;
}

export type KeywordEntry = { text: string; platform: Platform | '' };

const pad = (n: number) => String(n).padStart(2, '0');
export function hm(date: number | Date) {
	const time = new Date(date);
	return pad(time.getHours()) + ':' + pad(time.getMinutes());
}
export function localDateTime(value: number | Date) {
	const date = new Date(value);
	return `${date.getMonth() + 1}月${date.getDate()}日 ${hm(date)}`;
}
function calendarDay(date: Date) {
	return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY;
}
export function when(timestamp: number, now: Date) {
	const date = new Date(timestamp);
	const distance = calendarDay(date) - calendarDay(now);
	const label = ['昨天', '今天', '明天'][distance + 1] ?? `${date.getMonth() + 1}月${date.getDate()}日`;
	return `${label} ${hm(date)}`;
}
export function ago(timestamp: number, now: Date) {
	const minutes = Math.round((+now - timestamp) / 60_000);
	if (minutes < 1) return '刚刚';
	if (minutes < 60) return `${minutes} 分钟前`;
	if (minutes < 1440) return `${Math.floor(minutes / 60)} 小时前`;
	return `${Math.floor(minutes / 1440)} 天前`;
}
export function midnight(now: Date, offset = 0) {
	return +new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset);
}
function atTime(day: Date, time: string) {
	if (!time) return NaN;
	const [hours, minutes] = time.split(':').map(Number);
	return new Date(day).setHours(hours, minutes, 0, 0);
}
export function occurrences(rule: ScheduleRule, from: number, until: number): number[] {
	if (rule.type === 'once') {
		const time = +new Date(rule.at);
		return time >= from && time < until ? [time] : [];
	}
	const times: number[] = [];
	for (const day = new Date(midnight(new Date(from))); +day < until; day.setDate(day.getDate() + 1)) {
		if (rule.type === 'interval') {
			if (rule.every <= 0) continue;
			const end = atTime(day, rule.to);
			for (let time = atTime(day, rule.from); time <= end; time += rule.every * 60_000) times.push(time);
		} else if (rule.type === 'daily' || rule.weekdays.includes(day.getDay())) {
			times.push(...rule.times.map((time) => atTime(day, time)));
		}
	}
	return times.filter((time) => time >= from && time < until).sort((a, b) => a - b);
}
export function ruleText(rule: ScheduleRule, now: Date) {
	switch (rule.type) {
		case 'once':
			return rule.at ? `仅一次 · ${when(+new Date(rule.at), now)}` : '仅一次 · 未设时间';
		case 'daily':
			return `每天 ${rule.times.join('、') || '未设时间'}`;
		case 'weekly': {
			const days = [1, 2, 3, 4, 5, 6, 0].filter((day) => rule.weekdays.includes(day));
			const names = days.join() === '1,2,3,4,5' ? '工作日' : days.map((day) => WEEK[day]).join('、');
			return `每周 ${names || '未选日期'} ${rule.times.join('、')}`;
		}
		case 'interval':
			return `${rule.from}–${rule.to} 每 ${intervalLabel(rule.every)}`;
	}
}
export function intervalLabel(minutes: number) {
	return minutes >= 60 ? `${minutes / 60} 小时` : `${minutes} 分钟`;
}
export function progress(task: Task) {
	return Math.min(100, task.target ? (task.saved / task.target) * 100 : 0) + '%';
}
export function accountIssue(account: Account) {
	return account.state === 'relogin' || account.state === 'captcha' || account.state === 'unverified';
}
