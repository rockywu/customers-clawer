<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, reactive, ref, watch } from 'vue';
import { invoke } from '@tauri-apps/api/core';
import LeadSource from './workspace/LeadSource.vue';
import Avatar from './workspace/Avatar.vue';
import Icon from './workspace/Icon.vue';
import TaskRow from './workspace/TaskRow.vue';
import RunTimeline from './workspace/RunTimeline.vue';
import WorkspaceDialog from './workspace/WorkspaceDialog.vue';
import { PREVIEW_DATE, previewData } from './workspace/fixtures';
import {
	ARCHIVE,
	DELIVERY,
	INTENT,
	ACCOUNT_STATES,
	COLORS,
	MODES,
	PAGES,
	PLATFORMS,
	TASK_STATES,
	WEEK,
	accountIssue,
	ago,
	hm,
	midnight,
	occurrences,
	progress,
	ruleText,
	when,
	type Account,
	type Draft,
	type Navigate,
	type Page,
	type Platform,
	type Query,
	type Replacement,
	type Schedule,
	type WorkspaceData,
	type Settings,
	type Lead,
} from './workspace/model';

const props = defineProps<{
	username: string;
	preview: boolean;
	canLogout?: boolean;
	sessionId?: string;
	scriptVersion?: number | null;
}>();
defineEmits<{ logout: [] }>();

const clock = ref(props.preview ? PREVIEW_DATE : new Date());
const data = reactive<WorkspaceData>(
	props.preview
		? previewData()
		: {
				accounts: [],
				tasks: [],
				schedules: [],
				runs: [],
				leads: [],
				settings: {
					autostart: false,
					tray: false,
					autorun: false,
					windows: 2,
					notify: false,
					sleepGuard: false,
				},
			},
);
const live = computed(() => !props.preview && !!props.sessionId);
const visibleAccounts = computed(() => data.accounts.filter((account) => !account.removed));
const status = ref('');
const busy = ref(false);
let alive = true;
let timer: ReturnType<typeof setTimeout>;
let generation = 0;
async function readWorkspace() {
	if (!live.value) return;
	const request = ++generation;
	const next = await invoke<WorkspaceData>('snapshot', { sessionId: props.sessionId });
	if (!alive || request !== generation) return;
	Object.assign(data, next);
	savedDraft.value = next.draft ?? undefined;
	clock.value = new Date();
}
async function refresh() {
	if (!alive || !live.value) return;
	try {
		if (!busy.value) await readWorkspace();
	} catch (error) {
		status.value = String(error);
	} finally {
		if (alive) timer = setTimeout(refresh, 3000);
	}
}
async function action<T>(op: string, args: Record<string, unknown> = {}, after?: (result: T) => void) {
	if (!live.value || busy.value) return;
	busy.value = true;
	status.value = '';
	++generation;
	try {
		const result = await invoke<T>('workspace_action', {
			sessionId: props.sessionId,
			action: { op, ...args },
		});
		if (!alive) return;
		after?.(result);
		await readWorkspace();
	} catch (error) {
		if (alive) status.value = String(error);
	} finally {
		busy.value = false;
	}
}
function verify(id: string) {
	void action('verify', { id });
}
function addAccount(platform: Platform) {
	void action<{ id: string }>('add', { platform }, ({ id }) => navigate('accounts', { open: id }));
}
function changeSettings(patch: Partial<Settings>) {
	if (!live.value) {
		Object.assign(data.settings, patch);
		return;
	}
	void action('settings', { settings: { ...data.settings, ...patch } });
}
function toggleSchedule(item: Schedule) {
	if (!live.value) {
		item.enabled = !item.enabled;
		return;
	}
	void action('toggle', { id: item.id, enabled: !item.enabled });
}
type JobResult = { tasks: number[]; failures: string[] };
function launched(result: JobResult) {
	navigate('tasks', { open: String(result.tasks[0]) });
	if (result.failures.length) status.value = result.failures.join('；');
}
function startTask(form: Draft) {
	void action<JobResult>('start', { form }, launched);
}
function runSchedule(id: string) {
	void action<JobResult>('run_schedule', { id }, launched);
}
function saveDraft(form: Draft) {
	if (!live.value) {
		savedDraft.value = form;
		closeDialog();
		return;
	}
	void action('draft', { form }, closeDialog);
}
async function stopTask(id: number) {
	if (!live.value || busy.value) return;
	busy.value = true;
	status.value = '';
	++generation;
	try {
		await invoke('stop', { sessionId: props.sessionId, id });
		await readWorkspace();
	} catch (error) {
		status.value = String(error);
	} finally {
		busy.value = false;
	}
}
const replacement = ref<Replacement>();
function restartTask(id: number, confirmed?: string) {
	void action<JobResult | Replacement>('restart_task', { id, confirmed }, (result) => {
		if ('replacement' in result) {
			if (page.value === 'tasks' && query.value.open === String(id) && !query.value.new) {
				replacement.value = result;
			}
			return;
		}
		replacement.value = undefined;
		launched(result);
	});
}
function deleteTask(id: number) {
	void action<{ pending: boolean }>('delete_task', { id }, ({ pending }) => {
		closeDialog();
		status.value = pending ? '本机已删除任务，服务端将在联网后同步。' : '已删除任务，已保存的线索仍可查看。';
	});
}
async function copyLead(lead: Lead) {
	if (!lead.profile) return;
	try {
		await navigator.clipboard.writeText(lead.profile);
	} catch {
		status.value = '无法复制主页链接。';
	}
}
function exportLeads() {
	const cells = (value: string | number) => {
		const raw = String(value);
		const neutral = /^\s*[=+@-]|^[\t\r]/.test(raw) ? "'" + raw : raw;
		return '"' + neutral.replaceAll('"', '""') + '"';
	};
	const rows = filteredLeads.value.map((lead) =>
		[
			lead.name,
			lead.comment,
			lead.profile ?? '',
			lead.entry ?? '',
			lead.detail?.title ?? '',
			lead.source ?? '',
			lead.detail?.contentId ?? '',
			lead.commentId ?? '',
			lead.published ?? '',
			INTENT[lead.detail?.score ?? 0],
			lead.detail?.demand ?? '',
			lead.detail?.reason ?? '',
			lead.detail?.scenario ?? '',
			lead.detail?.draft ?? '',
			lead.detail?.delivery ? DELIVERY[lead.detail.delivery] : '',
			lead.archive ? ARCHIVE[lead.archive] : '',
			accounts.value[lead.account]?.name ?? '',
			lead.task,
			new Date(lead.at).toISOString(),
			lead.detail?.fit?.version ?? '',
			lead.detail?.fit?.minimum ?? '',
			lead.detail?.fit?.total ?? '',
			lead.detail?.fit?.object ?? '',
			lead.detail?.fit?.project ?? '',
			lead.detail?.fit?.action ?? '',
			lead.detail?.fit?.evidence ?? '',
		]
			.map(cells)
			.join(','),
	);
	const url = URL.createObjectURL(
		new Blob(
			[
				'\ufeff昵称,原评论,主页,任务来源,作品标题,作品或直播间地址,内容编号,评论编号,评论发布时间,意向,客户需求,判断依据,场景,回复内容,回复状态,归档状态,平台账号,任务,时间,画像版本,最低匹配分,匹配分,业务对象,本人项目,行动,匹配依据\n',
				rows.join('\n'),
			],
			{
				type: 'text/csv;charset=utf-8',
			},
		),
	);
	const download = document.createElement('a');
	download.href = url;
	download.download = '获客线索.csv';
	download.click();
	setTimeout(() => URL.revokeObjectURL(url), 1000);
}
const accounts = computed(() => Object.fromEntries(data.accounts.map((item) => [item.id, item])));
const schedules = computed(() => Object.fromEntries(data.schedules.map((item) => [item.id, item])));

function currentRoute() {
	const [path, search] = location.hash.replace(/^#\/?/, '').split('?');
	const page = Object.hasOwn(PAGES, path) ? (path as Page) : 'home';
	return { page, query: Object.fromEntries(new URLSearchParams(search)) as Query };
}
const route = ref(currentRoute());
const page = computed(() => route.value.page);
const query = computed(() => route.value.query);
const navigate: Navigate = (target, params = {}) => {
	const search = new URLSearchParams();
	for (const [key, value] of Object.entries(params)) if (value) search.set(key, value);
	location.hash = `/${target}${search.size ? '?' + search : ''}`;
};
function patch(params: Query) {
	navigate(page.value, { ...query.value, ...params });
}
function updateRoute() {
	const next = currentRoute();
	if (next.page !== page.value) window.scrollTo(0, 0);
	route.value = next;
}
onMounted(() => {
	window.addEventListener('hashchange', updateRoute);
	void refresh();
});
onUnmounted(() => {
	alive = false;
	clearTimeout(timer);
	window.removeEventListener('hashchange', updateRoute);
});

const platforms = Object.keys(PLATFORMS) as Platform[];
const platformFilters = ['all', ...platforms] as const;
const selectedPlatform = computed(() => platforms.find((key) => key === query.value.platform));
const groups = computed(() => (selectedPlatform.value ? [selectedPlatform.value] : platforms));
const accountGroups = computed(() => ({
	douyin: visibleAccounts.value.filter((item) => item.platform === 'douyin'),
	kuaishou: visibleAccounts.value.filter((item) => item.platform === 'kuaishou'),
}));
const running = computed(() => data.tasks.filter((item) => item.state === 'running'));
const issues = computed(() =>
	visibleAccounts.value
		.filter(accountIssue)
		.sort((a, b) => Number(a.state === 'relogin') - Number(b.state === 'relogin')),
);
const leadsToday = computed(() => visibleAccounts.value.reduce((count, item) => count + item.today, 0));

function scheduled(from: number, until: number) {
	return data.schedules
		.filter((item) => item.enabled)
		.flatMap((item) => occurrences(item.rule, from, until).map((time) => ({ item, time })))
		.sort((a, b) => a.time - b.time);
}
const today = computed(() => scheduled(midnight(clock.value), midnight(clock.value, 1)));
const elapsedToday = computed(() => today.value.filter(({ time }) => time <= +clock.value).length);
const upcoming = computed(() => scheduled(+clock.value, midnight(clock.value, 3)).slice(0, 6));
const calendar = computed(() =>
	Array.from({ length: 7 }, (_, index) => {
		const date = new Date(midnight(clock.value, index));
		return {
			date,
			label: `${index === 0 ? '今天' : WEEK[date.getDay()]} · ${date.getMonth() + 1}月${date.getDate()}日`,
			slots: scheduled(+date, midnight(clock.value, index + 1)),
		};
	}),
);
const nextRuns = computed(() =>
	Object.fromEntries(
		data.schedules.map((item) => [
			item.id,
			occurrences(item.rule, +clock.value, midnight(clock.value, 30))[0],
		]),
	),
);
const taskFilters = [
	['all', '全部'],
	['running', '运行中'],
	['done', '已完成'],
	['failed', '已中断'],
	['stopped', '已停止'],
] as const;
const filteredTasks = computed(() =>
	data.tasks
		.filter(
			(task) =>
				(query.value.state ? task.state === query.value.state : true) &&
				(query.value.account ? task.account === query.value.account : true),
		)
		.sort((a, b) => b.created - a.created),
);
const scheduleTabs = [
	['list', '规则列表'],
	['week', '未来 7 天'],
	['history', '运行记录'],
] as const;
const scheduleView = computed(() => scheduleTabs.find(([key]) => key === query.value.view)?.[0] || 'list');
const leadLimit = ref(30);
const leadSearch = ref('');
const intent = ref('');
const minimumFit = ref<number | ''>('');
const filteredLeads = computed(() =>
	data.leads.filter(
		(lead) =>
			(!intent.value || String(lead.detail?.score ?? 0) === intent.value) &&
			(!minimumFit.value || (lead.detail?.fit?.total ?? 0) >= minimumFit.value) &&
			(!leadSearch.value.trim() ||
				[
					lead.name,
					lead.entry,
					lead.comment,
					lead.source,
					lead.commentId,
					lead.detail?.title,
					lead.detail?.demand,
					lead.detail?.scenario,
				].some((v) => v?.toLowerCase().includes(leadSearch.value.trim().toLowerCase()))) &&
			(!query.value.account || lead.account === query.value.account) &&
			(!query.value.task || String(lead.task) === query.value.task) &&
			(!query.value.date || fromDate(lead.at) === query.value.date),
	),
);
function fromDate(timestamp: number) {
	const date = new Date(timestamp);
	return [date.getFullYear(), date.getMonth() + 1, date.getDate()]
		.map((part) => String(part).padStart(2, '0'))
		.join('-');
}
const sentinel = ref<HTMLElement>();
watch([intent, minimumFit, leadSearch, () => query.value.account, () => query.value.task, () => query.value.date], () => {
	leadLimit.value = 30;
});
watch(sentinel, (element, _, cleanup) => {
	if (!element) return;
	const observer = new IntersectionObserver(
		([entry]) => {
			if (entry.isIntersecting) leadLimit.value += 30;
		},
		{ rootMargin: '160px' },
	);
	observer.observe(element);
	cleanup(() => observer.disconnect());
});

const dragId = ref<string>();
const dropId = ref<string>();
function moveAccount(sourceId: string, destinationId?: string) {
	if (!destinationId || sourceId === destinationId) return;
	const source = accounts.value[sourceId];
	const destination = accounts.value[destinationId];
	if (!source || !destination || source.platform !== destination.platform) return;
	const from = data.accounts.indexOf(source);
	const to = data.accounts.indexOf(destination);
	data.accounts.splice(from, 1);
	data.accounts.splice(to, 0, source);
	if (live.value) void action('sort', { ids: visibleAccounts.value.map(({ id }) => id) });
}
function moveByKey(account: Account, event: KeyboardEvent) {
	if (!event.altKey || !['ArrowLeft', 'ArrowUp', 'ArrowRight', 'ArrowDown'].includes(event.key)) return;
	event.preventDefault();
	const group = accountGroups.value[account.platform];
	const shift = event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 1;
	moveAccount(account.id, group[group.indexOf(account) + shift]?.id);
}
function dragOver(account: Account, event: DragEvent) {
	if (!dragId.value || accounts.value[dragId.value]?.platform !== account.platform) return;
	event.preventDefault();
	dropId.value = account.id;
}
function dropAccount(account: Account, event: DragEvent) {
	if (!dragId.value || accounts.value[dragId.value]?.platform !== account.platform) return;
	event.preventDefault();
	moveAccount(dragId.value, account.id);
	clearDrag();
}
function clearDrag() {
	dragId.value = undefined;
	dropId.value = undefined;
}
const savedDraft = ref<Draft>();
const schedulePrefill = ref<Draft>();
function openSchedule(draft: Draft) {
	schedulePrefill.value = draft;
	navigate('schedules', { edit: 'new' });
}
function storeSchedule(item: Schedule) {
	if (live.value) {
		void action('schedule', { schedule: item }, closeDialog);
		return;
	}
	const index = data.schedules.findIndex(({ id }) => id === item.id);
	if (index >= 0) data.schedules[index] = item;
	else data.schedules.push({ ...item, id: crypto.randomUUID() });
	closeDialog();
}
function removeSchedule(id: string) {
	if (live.value) {
		void action('delete_schedule', { id }, closeDialog);
		return;
	}
	data.schedules = data.schedules.filter((item) => item.id !== id);
	closeDialog();
}
function closeDialog() {
	const { open, add, pf, new: create, edit, acc, ...filters } = query.value;
	navigate(page.value, filters);
}
const dialogOpen = computed(
	() =>
		(page.value === 'accounts' && (query.value.add || accounts.value[query.value.open ?? ''])) ||
		(page.value === 'tasks' &&
			(query.value.open
				? data.tasks.some(({ id, config }) => String(id) === query.value.open && (!query.value.new || config))
				: query.value.new)) ||
		(page.value === 'schedules' && (query.value.edit === 'new' || schedules.value[query.value.edit ?? ''])),
);
// Present each event once. Never displace an open form or another task.
const seenWaits = new Set<string>();
watch([() => data.tasks, dialogOpen], () => {
	for (const task of data.tasks) {
		const event = task.aiWait?.event;
		if (!event || seenWaits.has(event)) continue;
		if (dialogOpen.value && (page.value !== 'tasks' || query.value.open !== String(task.id))) continue;
		seenWaits.add(event);
		if (!dialogOpen.value) navigate('tasks', { open: String(task.id) });
		break;
	}
});
let dialogTrigger: HTMLElement | null;
watch(
	() => !!dialogOpen.value,
	async (open) => {
		if (open) {
			dialogTrigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
			return;
		}
		await nextTick();
		if (dialogTrigger?.isConnected) dialogTrigger.focus({ preventScroll: true });
		dialogTrigger = null;
	},
	{ flush: 'pre' },
);
const dialogKey = computed(() =>
	[page.value, query.value.open, query.value.add, query.value.new, query.value.edit, query.value.acc].join(
		'/',
	),
);
watch(dialogKey, () => { replacement.value = undefined; });
const settings = [
	{ key: 'autostart', label: '开机自动启动', help: '开机后在后台启动并显示在托盘，不弹出窗口' },
	{
		key: 'tray',
		label: '关闭窗口时保留在托盘',
		help: '关掉窗口后定时任务继续运行；从托盘菜单选择“退出”才会真正关闭',
	},
	{ key: 'autorun', label: '自动执行定时任务', help: '关闭后所有定时规则暂停，到点只记录“已暂停”' },
	{
		key: 'sleepGuard',
		label: '运行任务时防止电脑休眠',
		help: '只在有任务运行时生效，任务结束后恢复系统设置',
	},
] as const;
</script>

<template>
	<div class="app" :inert="!!dialogOpen">
		<aside class="side" aria-label="主导航">
			<div class="brand">
				<div class="logo">C</div>
				<div><b>Customers Clawer</b><small>智能获客</small></div>
			</div>
			<nav aria-label="工作区">
				<button
					v-for="([label, icon], key) in PAGES"
					:key="key"
					class="nav"
					:aria-current="page === key ? 'page' : undefined"
					@click="navigate(key)"
				>
					<Icon :name="icon" />{{ label }}
					<span
						v-if="key === 'accounts' && issues.length"
						class="count"
						:title="`${issues.length} 个账号需要处理`"
						>{{ issues.length }}</span
					>
				</button>
			</nav>
			<div class="grow"></div>
			<div class="me">
				<Avatar :name="preview && !canLogout ? '吴' : username" />
				<div>
					<b class="ellipsis">{{ username }}</b
					><small>软件账号 · 已登录</small>
				</div>
				<button
					v-if="canLogout"
					class="x"
					aria-label="退出软件账号"
					title="退出软件账号"
					@click="$emit('logout')"
				>
					<Icon name="logout" :size="16" />
				</button>
			</div>
		</aside>

		<main class="main">
			<header class="top">
				<h1>{{ PAGES[page][0] }}</h1>
				<div class="server">
					<span
						><i class="dot"></i
						>{{ preview ? '软件登录 · 自动续期中，7 天上限还剩 5 天' : '软件账号已登录' }}</span
					>
					<span><i class="dot"></i>获客权限正常</span>
					<span class="hide-sm">脚本 {{ preview ? 'v12' : scriptVersion ? 'v' + scriptVersion : '—' }}</span>
					<span class="hide-sm"><i class="dot"></i>服务已连接</span>
				</div>
			</header>

			<div class="content">
				<p v-if="status && !dialogOpen" class="bad-text" role="status">{{ status }}</p>
				<template v-if="page === 'home'">
					<div class="kpis">
						<div class="card kpi">
							<small>今日新线索</small><b>{{ leadsToday }}</b
							><span v-if="preview">比昨天同期多 18%</span><span v-else>今日已保存</span>
						</div>
						<div class="card kpi">
							<small>运行中任务</small><b>{{ running.length }}</b
							><span>同时最多 {{ data.settings.windows }} 个浏览器窗口</span>
						</div>
						<div class="card kpi">
							<small>今日定时</small><b>{{ elapsedToday }} / {{ today.length }}</b
							><span>已到点 / 今日计划次数</span>
						</div>
						<div class="card kpi">
							<small>平台账号</small><b>{{ visibleAccounts.length }}</b
							><span v-if="issues.length" style="color: var(--bad)">{{ issues.length }} 个需要处理</span
							><span v-else-if="visibleAccounts.some((a) => a.state === 'running' && !a.verified)"
								>正在核验</span
							>
							<span v-else>{{ visibleAccounts.length ? '全部正常' : '尚未添加账号' }}</span>
						</div>
					</div>
					<div class="two">
						<div class="grid">
							<section class="card">
								<header>
									<h2>正在运行</h2>
									<span class="sub">每个账号同时只跑一个任务</span>
									<div class="right">
										<button class="btn sm" @click="navigate('tasks', { new: '1' })">新建任务</button>
									</div>
								</header>
								<div class="list" style="padding-top: 8px">
									<TaskRow
										v-for="task in running"
										:key="task.id"
										:task="task"
										:account="accounts[task.account]"
										@open="navigate('tasks', { open: String(task.id) })"
									/>
									<p v-if="!running.length" class="empty">当前没有任务在运行</p>
								</div>
							</section>
							<section class="card">
								<header>
									<h2>需要处理</h2>
									<span class="sub">处理后自动恢复定时运行</span>
								</header>
								<div class="list" style="padding-top: 8px">
									<div
										v-for="a in issues"
										:key="a.id"
										class="row"
										tabindex="0"
										@click="navigate('accounts', { open: a.id })"
										@keydown.enter.self="navigate('accounts', { open: a.id })"
									>
										<Avatar v-bind="a" />
										<div class="main-col">
											<b>{{ a.name }}</b>
											<span class="tag" :class="ACCOUNT_STATES[a.state][1]">{{
												ACCOUNT_STATES[a.state][0]
											}}</span>
											<p class="muted small">
												{{
													a.state === 'captcha'
														? '平台弹出验证，已暂停该账号今天的定时运行。打开浏览器完成验证后可恢复。'
														: a.state === 'unverified'
															? a.loginStage || '未核验'
															: '平台登录已失效，绑定它的定时任务会被跳过。'
												}}
											</p>
										</div>
										<button class="btn sm" :disabled="!live || busy" @click.stop="verify(a.id)">
											{{
												a.state === 'captcha' ? '去验证' : a.state === 'unverified' ? '核验账号' : '重新登录'
											}}
										</button>
									</div>
									<p v-if="!issues.length" class="empty">没有需要处理的事项</p>
								</div>
							</section>
						</div>
						<div class="grid">
							<section class="card">
								<header>
									<h2>接下来的定时</h2>
									<div class="right">
										<button class="btn sm ghost" @click="navigate('schedules')">全部定时</button>
									</div>
								</header>
								<div class="list" style="padding-top: 8px">
									<div
										v-for="{ item, time } in upcoming"
										:key="`${item.id}/${time}`"
										class="row"
										tabindex="0"
										role="button"
										@click="navigate('schedules', { edit: item.id })"
										@keydown.enter.self="navigate('schedules', { edit: item.id })"
									>
										<div style="width: 86px" class="small">
											<b>{{ when(time, clock) }}</b>
										</div>
										<div class="main-col">
											<b class="ellipsis" style="display: block">{{ item.name }}</b
											><span class="muted small"
												>{{ PLATFORMS[item.platform] }} · {{ MODES[item.mode] }} ·
												{{ item.accounts.length }} 个账号</span
											>
										</div>
									</div>
									<p v-if="!upcoming.length" class="empty">暂无定时任务</p>
								</div>
							</section>
							<section class="card">
								<header>
									<h2>软件授权</h2>
									<span class="sub">来自服务端，只读</span>
								</header>
								<div class="body">
									<table class="account-table" style="font-size: 13px">
										<tbody>
											<tr>
												<td class="muted">软件账号</td>
												<td>{{ username }}</td>
											</tr>
											<tr>
												<td class="muted">获客权限</td>
												<td><span class="tag ok">正常</span></td>
											</tr>
											<tr>
												<td class="muted">登录状态</td>
												<td>
													{{ preview ? '每 10 分钟自动续期，12月21日 08:40 后需重新输入密码' : '已登录' }}
												</td>
											</tr>
											<tr>
												<td class="muted">本设备</td>
												<td>{{ preview ? 'MacBook Pro · 已登记' : '已登记' }}</td>
											</tr>
											<tr>
												<td class="muted">脚本版本</td>
												<td>
													{{ preview ? 'v12 · 12月14日发布' : scriptVersion ? 'v' + scriptVersion : '—' }}
												</td>
											</tr>
										</tbody>
									</table>
								</div>
							</section>
						</div>
					</div>
				</template>

				<template v-else-if="page === 'accounts'">
					<div class="toolbar">
						<div class="seg" role="group" aria-label="平台">
							<button
								v-for="key in platformFilters"
								:key="key"
								:aria-pressed="(selectedPlatform ?? 'all') === key"
								@click="patch({ platform: key === 'all' ? '' : key })"
							>
								{{ key === 'all' ? '全部' : PLATFORMS[key] }}
								<span class="faint">{{
									key === 'all' ? visibleAccounts.length : accountGroups[key].length
								}}</span>
							</button>
						</div>
						<span class="muted small"
							>一个软件账号可添加多个抖音、快手账号，每个账号使用独立的浏览器资料，互不影响。拖动卡片左上角可调整顺序。</span
						>
						<div class="right">
							<button class="btn primary" @click="patch({ add: '1' })">添加平台账号</button>
						</div>
					</div>
					<template v-for="platform in groups" :key="platform">
						<div class="group-title">
							<h3>{{ PLATFORMS[platform] }}</h3>
							<span class="muted small">{{ accountGroups[platform].length }} 个账号</span>
						</div>
						<div class="acc-grid">
							<article
								v-for="a in accountGroups[platform]"
								:key="a.id"
								class="card acc"
								:class="{ dragging: dragId === a.id, drop: dropId === a.id && dragId !== a.id }"
								tabindex="0"
								:aria-label="`${a.name}，按 Alt+方向键调整顺序`"
								@click="patch({ open: a.id })"
								@keydown.enter.self="patch({ open: a.id })"
								@keydown.self="moveByKey(a, $event)"
								@dragover="dragOver(a, $event)"
								@drop="dropAccount(a, $event)"
							>
								<div class="head">
									<span
										class="handle"
										title="拖动调整顺序"
										aria-hidden="true"
										draggable="true"
										@click.stop
										@dragstart="dragId = a.id"
										@dragend="clearDrag"
										><Icon name="grip" :size="16" filled
									/></span>
									<Avatar v-bind="a" :size="40" />
									<div>
										<b class="ellipsis">{{ a.name }}</b
										><span class="muted small ellipsis" style="display: block"
											>{{ a.handle ? '@' + a.handle : ''
											}}{{ a.remark ? (a.handle ? ' · ' : '') + a.remark : '' }}</span
										>
									</div>
									<span class="tag" :class="ACCOUNT_STATES[a.state][1]">{{
										ACCOUNT_STATES[a.state][0]
									}}</span>
								</div>
								<div v-for="task in running.filter((item) => item.account === a.id)" :key="task.id">
									<p class="small muted ellipsis">{{ MODES[task.mode] }} · {{ task.stage }}</p>
									<div class="bar" style="margin-top: 6px">
										<i :style="{ width: progress(task), background: 'var(--run)' }"></i>
									</div>
								</div>
								<div class="stats">
									<div>
										<small>今日线索</small><b>{{ a.today }}</b>
									</div>
									<div>
										<small>每日上限</small><b>{{ a.cap }}</b>
									</div>
									<div>
										<small>定时任务</small
										><b>{{
											data.schedules.filter((item) => item.enabled && item.accounts.includes(a.id)).length
										}}</b>
									</div>
								</div>
								<div class="foot">
									<span v-if="a.state === 'relogin'" style="color: var(--bad)">登录已失效，需重新扫码</span>
									<span v-else-if="a.state === 'captcha'" style="color: var(--warn)"
										>需在浏览器里完成平台验证</span
									>
									<span v-else>最近核验 {{ a.verified ? ago(a.verified, clock) : '—' }}</span>
									<span class="right">
										<button
											v-if="accountIssue(a)"
											class="btn sm"
											:disabled="!live || busy"
											@click.stop="verify(a.id)"
										>
											{{
												a.state === 'relogin' ? '重新登录' : a.state === 'unverified' ? '核验账号' : '去验证'
											}}
										</button>
										<button
											v-else-if="a.state !== 'running'"
											class="btn sm"
											@click.stop="navigate('tasks', { new: '1', acc: a.id })"
										>
											开始获客
										</button>
									</span>
								</div>
							</article>
							<button class="add-card" @click="patch({ add: '1', pf: platform })">
								＋ 添加{{ PLATFORMS[platform] }}账号
							</button>
						</div>
					</template>
				</template>

				<template v-else-if="page === 'tasks'">
					<div class="toolbar">
						<div class="seg" role="group" aria-label="任务状态">
							<button
								v-for="[key, label] in taskFilters"
								:key="key"
								:aria-pressed="(query.state || 'all') === key"
								@click="patch({ state: key === 'all' ? '' : key })"
							>
								{{ label }}
							</button>
						</div>
						<select
							class="input select-inline"
							:value="query.account ?? ''"
							aria-label="按账号筛选"
							@change="patch({ account: ($event.target as HTMLSelectElement).value })"
						>
							<option value="">全部账号</option>
							<option v-for="a in data.accounts" :key="a.id" :value="a.id">
								{{ PLATFORMS[a.platform] }} · {{ a.name }}
							</option>
						</select>
						<div class="right">
							<button class="btn primary" @click="patch({ new: '1' })">新建获客任务</button>
						</div>
					</div>
					<section class="card table-scroll">
						<table>
							<thead>
								<tr>
									<th>账号</th>
									<th>找客方式与来源</th>
									<th class="hide-sm">进度</th>
									<th>状态</th>
									<th class="hide-sm">开始时间</th>
								</tr>
							</thead>
							<tbody>
								<tr
									v-for="task in filteredTasks"
									:key="task.id"
									tabindex="0"
									@click="patch({ open: String(task.id) })"
									@keydown.enter.self="patch({ open: String(task.id) })"
								>
									<td>
										<div style="display: flex; gap: 10px; align-items: center">
											<Avatar v-bind="accounts[task.account]" :size="30" />
											<div>
												<b>{{ accounts[task.account]?.name }}</b>
												<div class="faint small">#{{ task.id }}</div>
											</div>
										</div>
									</td>
									<td>
										<div>
											{{ MODES[task.mode] }}
											<span v-if="task.schedule" class="tag accent"
												>定时 · {{ schedules[task.schedule]?.name ?? '已删除的规则' }}</span
											>
										</div>
										<div class="muted small ellipsis" style="max-width: 340px">{{ task.source }}</div>
									</td>
									<td class="hide-sm" style="min-width: 160px">
										<div class="small">
											<b>{{ task.saved }}</b> / {{ task.target }} 人
										</div>
										<div class="bar"><i :style="{ width: progress(task) }"></i></div>
									</td>
									<td>
										<span class="tag" :class="TASK_STATES[task.state][1]">{{
											TASK_STATES[task.state][0]
										}}</span>
									</td>
									<td class="hide-sm muted">{{ when(task.created, clock) }}</td>
								</tr>
								<tr v-if="!filteredTasks.length">
									<td colspan="5" class="empty">没有符合条件的任务</td>
								</tr>
							</tbody>
						</table>
					</section>
				</template>

				<template v-else-if="page === 'schedules'">
					<div class="toolbar">
						<div class="seg" role="group" aria-label="定时视图">
							<button
								v-for="[key, label] in scheduleTabs"
								:key="key"
								:aria-pressed="scheduleView === key"
								@click="patch({ view: key === 'list' ? '' : key })"
							>
								{{ label }}
							</button>
						</div>
						<span class="muted small"
							>定时规则只保存在这台电脑上，不会上传。软件开着（可在托盘里）且已登录时才会自动执行。</span
						>
						<div class="right">
							<button class="btn primary" @click="patch({ edit: 'new' })">新建定时</button>
						</div>
					</div>
					<section v-if="scheduleView === 'list'" class="card">
						<div class="list">
							<div
								v-for="item in data.schedules"
								:key="item.id"
								class="row"
								style="padding: 16px 20px"
								tabindex="0"
								@click="patch({ edit: item.id })"
								@keydown.enter.self="patch({ edit: item.id })"
							>
								<button
									class="switch"
									role="switch"
									:aria-checked="item.enabled"
									:aria-label="'启用 ' + item.name"
									:disabled="busy"
									@click.stop="toggleSchedule(item)"
								></button>
								<div class="main-col">
									<div style="display: flex; gap: 8px; align-items: center; flex-wrap: wrap">
										<b>{{ item.name }}</b
										><span class="tag">{{ PLATFORMS[item.platform] }} · {{ MODES[item.mode] }}</span>
									</div>
									<p class="muted small ellipsis">
										{{ ruleText(item.rule, clock)
										}}{{ item.jitter ? ` · 随机延后 0–${item.jitter} 分钟` : '' }} · {{ item.source }} · 目标
										{{ item.target }} 人
									</p>
								</div>
								<div class="hide-sm" style="display: flex">
									<span
										v-for="id in item.accounts"
										:key="id"
										:title="accounts[id]?.name"
										style="margin-left: -8px; border: 2px solid var(--panel); border-radius: 50%"
										><Avatar v-if="accounts[id]" v-bind="accounts[id]" :size="28"
									/></span>
								</div>
								<div style="min-width: 170px; text-align: right" class="small">
									<div v-if="item.enabled && nextRuns[item.id]">
										下次 <b>{{ when(nextRuns[item.id], clock) }}</b>
									</div>
									<div v-else class="muted">{{ item.enabled ? '没有后续运行' : '已暂停' }}</div>
									<div :class="item.last?.result === 'failed' ? 'bad-text' : 'faint'">
										{{
											item.last
												? `上次 ${when(item.last.at, clock)} · ${item.last.result === 'done' ? '保存 ' + item.last.saved + ' 人' : '部分失败'}`
												: '还没运行过'
										}}
									</div>
								</div>
							</div>
							<p v-if="!data.schedules.length" class="empty">暂无定时规则</p>
						</div>
					</section>
					<section v-else-if="scheduleView === 'week'" class="card" style="overflow: hidden">
						<header style="padding-bottom: 14px">
							<h2>未来 7 天</h2>
							<span class="sub">浅色为已过去的时间点，点击查看规则</span>
						</header>
						<div class="week">
							<div
								v-for="(day, index) in calendar"
								:key="+day.date"
								class="day"
								:class="{ today: index === 0 }"
							>
								<h4>{{ day.label }}</h4>
								<button
									v-for="{ item, time } in day.slots"
									:key="`${item.id}/${time}`"
									class="slot"
									:class="[item.platform, { past: time < +clock }]"
									@click="patch({ edit: item.id })"
								>
									<b>{{ hm(time) }}</b> {{ item.name }}<br /><span style="opacity: 0.8"
										>{{ item.accounts.length }} 个账号</span
									>
								</button>
								<span v-if="!day.slots.length" class="faint small">无</span>
							</div>
						</div>
					</section>
					<section v-else class="card">
						<header>
							<h2>运行记录</h2>
							<span class="sub">每个时间点、每个账号只会执行一次</span>
						</header>
						<div class="body">
							<RunTimeline :runs="data.runs" :now="clock" :accounts="accounts" :schedules="schedules" />
						</div>
					</section>
				</template>

				<template v-else-if="page === 'leads'">
					<div class="toolbar" style="flex-wrap: wrap">
						<input
							v-model="leadSearch"
							class="input select-inline"
							type="search"
							size="22" placeholder="搜索昵称、原评论或作品"
							aria-label="搜索线索"
						/>
						<input v-if="data.leads.some(lead => lead.detail?.fit)" class="input" style="width:124px" type="number"
							min="1" max="100" v-model.number="minimumFit" placeholder="最低匹配分" aria-label="最低匹配分" />
						<select class="input select-inline" v-model="intent" aria-label="按意向筛选">
							<option value="">全部意向</option>
							<option v-for="(label, i) in INTENT" :value="String(i)" :key="i">{{ label }}</option>
						</select>
						<select
							class="input select-inline"
							:value="query.account ?? ''"
							aria-label="按账号筛选"
							@change="patch({ account: ($event.target as HTMLSelectElement).value, task: '' })"
						>
							<option value="">全部账号</option>
							<option v-for="a in data.accounts" :key="a.id" :value="a.id">
								{{ PLATFORMS[a.platform] }} · {{ a.name }}
							</option>
						</select>
						<select
							v-if="live"
							class="input select-inline"
							:value="query.task ?? ''"
							aria-label="按任务筛选"
							@change="patch({ task: ($event.target as HTMLSelectElement).value })"
						>
							<option value="">全部任务</option>
							<option
								v-for="task in data.tasks.filter((item) => !query.account || query.account === item.account)"
								:key="task.id"
								:value="task.id"
							>
								#{{ task.id }} · {{ MODES[task.mode] }}
							</option>
						</select>
						<input
							v-if="live"
							class="input select-inline"
							type="date"
							:value="query.date ?? ''"
							aria-label="按日期筛选"
							@change="patch({ date: ($event.target as HTMLInputElement).value })"
						/>
						<span class="muted small">共 {{ filteredLeads.length }} 条</span>
						<div class="right">
							<button class="btn" :disabled="!live || !filteredLeads.length" @click="exportLeads">
								导出表格
							</button>
						</div>
					</div>
					<section class="card">
						<div class="list">
							<div v-for="lead in filteredLeads.slice(0, leadLimit)" :key="lead.id" class="lead">
								<Avatar :name="lead.name" :color="(lead.id + 3) % COLORS.length" />
								<div style="min-width: 0">
									<b>{{ lead.name }}</b> <span class="faint small">· {{ when(lead.at, clock) }}</span>
									<LeadSource :lead="lead" />
									<p class="muted small">
										来自 {{ accounts[lead.account]?.name }} 的任务 #{{ lead.task }} ·
										{{ PLATFORMS[accounts[lead.account].platform] }}
									</p>
								</div>
								<button class="btn sm" :disabled="!lead.profile" @click="copyLead(lead)">复制主页</button>
							</div>
						</div>
						<p v-if="!filteredLeads.length" class="empty">没有符合条件的线索</p>
						<div
							v-else-if="leadLimit < filteredLeads.length"
							ref="sentinel"
							:key="leadLimit"
							class="sentinel"
						>
							正在加载更多…
						</div>
						<div v-else class="sentinel">已经到底了</div>
					</section>
				</template>

				<template v-else>
					<section class="card settings">
						<header style="padding-bottom: 6px"><h2>启动与后台运行</h2></header>
						<div>
							<div v-for="{ key, label, help } in settings" :key="key" class="item">
								<div>
									<b>{{ label }}</b
									><small>{{ help }}</small>
								</div>
								<button
									class="switch"
									role="switch"
									:aria-label="label"
									:aria-checked="data.settings[key]"
									:disabled="live && (busy || key !== 'autorun')"
									@click="changeSettings({ [key]: !data.settings[key] })"
								></button>
							</div>
						</div>
					</section>
					<section class="card settings">
						<header style="padding-bottom: 6px"><h2>运行限制</h2></header>
						<div>
							<div class="item">
								<div>
									<b>同时运行的浏览器窗口</b
									><small>每个平台账号同时只跑一个任务；超过上限的任务排队等待</small>
								</div>
								<div class="stepper">
									<button
										aria-label="减少"
										:disabled="data.settings.windows <= 1"
										@click="changeSettings({ windows: data.settings.windows - 1 })"
									>
										−</button
									><span>{{ data.settings.windows }}</span
									><button
										aria-label="增加"
										:disabled="data.settings.windows >= 4"
										@click="changeSettings({ windows: data.settings.windows + 1 })"
									>
										＋
									</button>
								</div>
							</div>
							<div class="item">
								<div>
									<b>到点或出问题时发系统通知</b
									><small>例如：平台要求验证、平台登录失效、定时任务被跳过</small>
								</div>
								<button
									class="switch"
									role="switch"
									aria-label="系统通知"
									:aria-checked="data.settings.notify"
									:disabled="live"
									@click="changeSettings({ notify: !data.settings.notify })"
								></button>
							</div>
						</div>
					</section>
				</template>
			</div>
		</main>
	</div>

	<WorkspaceDialog
		v-if="dialogOpen"
		:key="dialogKey"
		:page="page"
		:query="query"
		:data="data"
		:now="clock"
		:accounts="accounts"
		:schedules="schedules"
		:draft="savedDraft"
		:live="live"
		:session-id="sessionId"
		:busy="busy"
		:status="status"
		:prefill="schedulePrefill"
		:replacement="replacement"
		@cancel-replacement="replacement = undefined"
		@close="closeDialog"
		@navigate="navigate"
		@draft="saveDraft"
		@add-account="addAccount"
		@verify="verify"
		@start="startTask"
		@run-schedule="runSchedule"
		@stop="stopTask"
		@continue-ai="(id, event, retry) => action('continue_ai', { id, event, retry })"
		@delete-task="deleteTask"
		@restart-task="restartTask"
		@copy-lead="copyLead"
		@update-account="(id, remark, cap) => action('update_account', { id, remark, cap })"
		@remove-account="(id) => action('remove', { id }, closeDialog)"
		@schedule="openSchedule"
		@consume-prefill="schedulePrefill = undefined"
		@save-schedule="storeSchedule"
		@remove-schedule="removeSchedule"
	/>
</template>
