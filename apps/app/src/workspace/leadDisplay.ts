import type { Lead } from './model';

export const LEAD_DAYS = { today: '今天', yesterday: '昨天', '3d': '最近 3 天', '7d': '最近 7 天', week: '本周' } as const;
export const HIGH_LEAD_SCORE = 80;
type LeadDay = keyof typeof LEAD_DAYS;
type LeadSearch = { day?: LeadDay; min?: number; task?: string; account?: string; q?: string };
type SearchContext = { tasks?: readonly number[]; accounts?: readonly { id: string; name: string }[] };
type ScoredLead = { detail?: { fit?: { total: number } | null; score?: number } | null };

const topics = [
	[/价|钱|预算|费用/, ['价', '钱', '报价', '预算', '费用']],
	[/设计/, ['设计']], [/翻新|老房/, ['翻新', '老房']], [/量房|上门/, ['量房', '上门']],
	[/开工|装修公司/, ['开工', '装修公司']], [/新房|交房/, ['新房', '交房']], [/全屋|定制/, ['全屋', '定制']],
] as const;

export function minimumLeadScore(value: string | undefined) {
	const score = Number(value);
	return Number.isInteger(score) && score >= 1 && score <= 100 ? score : undefined;
}

export function parseLeadSearch(text: string, { tasks = [], accounts = [] }: SearchContext = {}): LeadSearch {
	const filters: LeadSearch = {};
	const normalized = text.normalize('NFKC').trim();
	const quoted = Array.from(normalized.matchAll(/「([^」]+)」|“([^”]+)”|"([^"]+)"/g), match => (match[1] ?? match[2] ?? match[3]).trim()).filter(Boolean);
	let criteria = normalized.replace(/「[^」]+」|“[^”]+”|"[^"]+"/g, ' ').replace(/\s+/g, '');
	const account = [...accounts].sort((left, right) => right.name.length - left.name.length)
		.find(item => item.name.trim() && criteria.includes(item.name.normalize('NFKC').replace(/\s+/g, '')));
	if (account) {
		filters.account = account.id;
		criteria = criteria.replaceAll(account.name.normalize('NFKC').replace(/\s+/g, ''), '');
	}
	const task = /任务#?(\d+)/.exec(criteria);
	if (task && tasks.includes(Number(task[1]))) filters.task = String(Number(task[1]));
	if (/今天|今日/.test(criteria)) filters.day = 'today';
	else if (/昨天/.test(criteria)) filters.day = 'yesterday';
	else if (/(最近|近)[三3]天/.test(criteria)) filters.day = '3d';
	else if (/(最近|近)[七7]天|最近一周/.test(criteria)) filters.day = '7d';
	else if (/本周|这周/.test(criteria)) filters.day = 'week';
	const score = /(?<!\d)(\d+)分(?!以下|之下|以内)/.exec(criteria);
	const minimum = minimumLeadScore(score?.[1]);
	if (minimum !== undefined) filters.min = minimum;
	else if (/高分|优质|意向强|意向高/.test(criteria)) filters.min = HIGH_LEAD_SCORE;
	const words = quoted.length ? quoted : topics.flatMap(([pattern, keywords]) => pattern.test(criteria) ? keywords : []);
	if (words.length) filters.q = [...new Set(words)].join(',');
	return filters;
}

export function leadLocalDay(now: Date, offset = 0) {
	return new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset);
}

export function leadDateKey(date: number | Date) {
	const local = new Date(date);
	return `${local.getFullYear()}-${String(local.getMonth() + 1).padStart(2, '0')}-${String(local.getDate()).padStart(2, '0')}`;
}

export function leadDateBounds(day: string | undefined, now: Date): [number, number] | undefined {
	switch (day) {
		case 'today': return [+leadLocalDay(now), +leadLocalDay(now, 1)];
		case 'yesterday': return [+leadLocalDay(now, -1), +leadLocalDay(now)];
		case '3d': return [+leadLocalDay(now, -2), +leadLocalDay(now, 1)];
		case '7d': return [+leadLocalDay(now, -6), +leadLocalDay(now, 1)];
		case 'week': return [+leadLocalDay(now, -((now.getDay() + 6) % 7)), +leadLocalDay(now, 1)];
	}
}

export function leadScore(lead: ScoredLead) {
	const score = lead.detail?.fit?.total;
	return typeof score === 'number' && Number.isFinite(score) ? score : undefined;
}

export function leadStats(leads: readonly ScoredLead[]) {
	let scored = 0, high = 0, total = 0;
	for (const lead of leads) {
		const score = leadScore(lead);
		if (score === undefined) continue;
		scored++;
		total += score;
		if (score >= HIGH_LEAD_SCORE) high++;
	}
	return { count: leads.length, scored, high, average: scored ? Math.round(total / scored) : null };
}

export function leadDemand(lead: Lead) {
	return lead.detail?.demand?.trim() || lead.comment || '未取得评论文字';
}

export function highlightLeadComment(comment: string, evidence: readonly (string | undefined)[]) {
	const parts: { text: string; hit: boolean }[] = [];
	const phrases = evidence.flatMap(value => value?.match(/[\p{L}\p{N}]+/gu) ?? []).filter(value => value.length >= 2);
	let plainStart = 0;
	for (let index = 0; index < comment.length;) {
		let end = index + 2;
		if (!phrases.some(value => value.includes(comment.slice(index, end))) || end > comment.length) {
			index++;
			continue;
		}
		while (end < comment.length && phrases.some(value => value.includes(comment.slice(index, end + 1)))) end++;
		if (plainStart < index) parts.push({ text: comment.slice(plainStart, index), hit: false });
		parts.push({ text: comment.slice(index, end), hit: true });
		plainStart = index = end;
	}
	if (plainStart < comment.length) parts.push({ text: comment.slice(plainStart), hit: false });
	return parts;
}
