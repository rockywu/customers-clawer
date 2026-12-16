<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, reactive, ref, watch } from 'vue';
import Avatar from './workspace/Avatar.vue';
import Icon from './workspace/Icon.vue';
import TaskRow from './workspace/TaskRow.vue';
import RunTimeline from './workspace/RunTimeline.vue';
import WorkspaceDialog from './workspace/WorkspaceDialog.vue';
import { PREVIEW_DATE, previewData } from './workspace/fixtures';
import {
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
	type Schedule,
	type WorkspaceData,
} from './workspace/model';

const props = defineProps<{ username: string; preview: boolean; canLogout?: boolean }>();
defineEmits<{ logout: [] }>();

const now = props.preview ? PREVIEW_DATE : new Date();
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
onMounted(() => window.addEventListener('hashchange', updateRoute));
onUnmounted(() => window.removeEventListener('hashchange', updateRoute));

const platforms = Object.keys(PLATFORMS) as Platform[];
const platformFilters = ['all', ...platforms] as const;
const selectedPlatform = computed(() => platforms.find((key) => key === query.value.platform));
const groups = computed(() => (selectedPlatform.value ? [selectedPlatform.value] : platforms));
const accountGroups = computed(() => ({
	douyin: data.accounts.filter((item) => item.platform === 'douyin'),
	kuaishou: data.accounts.filter((item) => item.platform === 'kuaishou'),
}));
const running = computed(() => data.tasks.filter((item) => item.state === 'running'));
const issues = computed(() =>
	data.accounts
		.filter(accountIssue)
		.sort((a, b) => Number(a.state === 'relogin') - Number(b.state === 'relogin')),
);
const leadsToday = computed(() => data.accounts.reduce((count, item) => count + item.today, 0));

function scheduled(from: number, until: number) {
	return data.schedules
		.filter((item) => item.enabled)
		.flatMap((item) => occurrences(item.rule, from, until).map((time) => ({ item, time })))
		.sort((a, b) => a.time - b.time);
}
const today = computed(() => scheduled(midnight(now), midnight(now, 1)));
const elapsedToday = computed(() => today.value.filter(({ time }) => time <= +now).length);
const upcoming = computed(() => scheduled(+now, midnight(now, 3)).slice(0, 6));
const calendar = computed(() =>
	Array.from({ length: 7 }, (_, index) => {
		const date = new Date(midnight(now, index));
		return {
			date,
			label: `${index === 0 ? '今天' : WEEK[date.getDay()]} · ${date.getMonth() + 1}月${date.getDate()}日`,
			slots: scheduled(+date, midnight(now, index + 1)),
		};
	}),
);
const nextRuns = computed(() =>
	Object.fromEntries(
		data.schedules.map((item) => [item.id, occurrences(item.rule, +now, midnight(now, 30))[0]]),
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
const filteredLeads = computed(() =>
	data.leads.filter(
		(lead) =>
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
watch([() => query.value.account, () => query.value.task, () => query.value.date], () => {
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
	const index = data.schedules.findIndex(({ id }) => id === item.id);
	if (index >= 0) data.schedules[index] = item;
	else data.schedules.push({ ...item, id: crypto.randomUUID() });
	closeDialog();
}
function removeSchedule(id: string) {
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
			(query.value.new || data.tasks.some(({ id }) => String(id) === query.value.open))) ||
		(page.value === 'schedules' && (query.value.edit === 'new' || schedules.value[query.value.edit ?? ''])),
);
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
	[page.value, query.value.open, query.value.add, query.value.new, query.value.edit, query.value.acc].join('/'),
);
const settings = [
	{ key: 'autostart', label: '开机自动启动', help: '开机后在后台启动并显示在托盘，不弹出窗口' },
	{
		key: 'tray',
		label: '关闭窗口时保留在托盘',
		help: '关掉窗口后定时任务继续运行；从托盘菜单选择“退出”才会真正关闭',
	},
	{ key: 'autorun', label: '自动执行定时任务', help: '关闭后所有定时规则暂停，到点只记录“已暂停”' },
	{ key: 'sleepGuard', label: '运行任务时防止电脑休眠', help: '只在有任务运行时生效，任务结束后恢复系统设置' },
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
					<span class="hide-sm">脚本 {{ preview ? 'v12' : '—' }}</span>
					<span class="hide-sm"><i class="dot"></i>服务已连接</span>
				</div>
			</header>

			<div class="content">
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
							<small>平台账号</small><b>{{ data.accounts.length }}</b
							><span v-if="issues.length" style="color: var(--bad)">{{ issues.length }} 个需要处理</span
							><span v-else>{{ data.accounts.length ? '全部正常' : '尚未添加账号' }}</span>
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
														: '平台登录已失效，绑定它的定时任务会被跳过。'
												}}
											</p>
										</div>
										<button class="btn sm" disabled>{{ a.state === 'captcha' ? '去验证' : '重新登录' }}</button>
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
											<b>{{ when(time, now) }}</b>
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
												<td>{{ preview ? 'v12 · 12月14日发布' : '—' }}</td>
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
									key === 'all' ? data.accounts.length : accountGroups[key].length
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
											>@{{ a.handle }}{{ a.remark ? ' · ' + a.remark : '' }}</span
										>
									</div>
									<span class="tag" :class="ACCOUNT_STATES[a.state][1]">{{ ACCOUNT_STATES[a.state][0] }}</span>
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
									<span v-else>最近核验 {{ a.verified ? ago(a.verified, now) : '—' }}</span>
									<span class="right">
										<button v-if="accountIssue(a)" class="btn sm" disabled @click.stop>
											{{ a.state === 'relogin' ? '重新登录' : '去验证' }}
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
									<td class="hide-sm muted">{{ when(task.created, now) }}</td>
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
									@click.stop="item.enabled = !item.enabled"
								></button>
								<div class="main-col">
									<div style="display: flex; gap: 8px; align-items: center; flex-wrap: wrap">
										<b>{{ item.name }}</b
										><span class="tag">{{ PLATFORMS[item.platform] }} · {{ MODES[item.mode] }}</span>
									</div>
									<p class="muted small ellipsis">
										{{ ruleText(item.rule, now) }}{{ item.jitter ? ` · 随机延后 0–${item.jitter} 分钟` : '' }} ·
										{{ item.source }} · 目标 {{ item.target }} 人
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
										下次 <b>{{ when(nextRuns[item.id], now) }}</b>
									</div>
									<div v-else class="muted">{{ item.enabled ? '没有后续运行' : '已暂停' }}</div>
									<div :class="item.last?.result === 'failed' ? 'bad-text' : 'faint'">
										{{
											item.last
												? `上次 ${when(item.last.at, now)} · ${item.last.result === 'done' ? '保存 ' + item.last.saved + ' 人' : '部分失败'}`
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
									:class="[item.platform, { past: time < +now }]"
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
							<RunTimeline :runs="data.runs" :now="now" :accounts="accounts" :schedules="schedules" />
						</div>
					</section>
				</template>

				<template v-else-if="page === 'leads'">
					<div class="toolbar">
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
						<span class="muted small"
							>共 {{ filteredLeads.length }} 人 · 线索只保存在本机，不会自动发送消息</span
						>
						<div class="right"><button class="btn" disabled>导出表格</button></div>
					</div>
					<section class="card">
						<div class="list">
							<div v-for="lead in filteredLeads.slice(0, leadLimit)" :key="lead.id" class="lead">
								<Avatar :name="lead.name" :color="(lead.id + 3) % COLORS.length" />
								<div style="min-width: 0">
									<b>{{ lead.name }}</b> <span class="faint small">· {{ when(lead.at, now) }}</span>
									<p>{{ lead.comment }}</p>
									<p class="muted small">
										来自 {{ accounts[lead.account]?.name }} 的任务 #{{ lead.task }} ·
										{{ PLATFORMS[accounts[lead.account].platform] }}
									</p>
								</div>
								<button class="btn sm" disabled>复制主页</button>
							</div>
						</div>
						<p v-if="!filteredLeads.length" class="empty">没有符合条件的线索</p>
						<div v-else-if="leadLimit < filteredLeads.length" ref="sentinel" :key="leadLimit" class="sentinel">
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
									@click="data.settings[key] = !data.settings[key]"
								></button>
							</div>
						</div>
					</section>
					<section class="card settings">
						<header style="padding-bottom: 6px"><h2>运行限制</h2></header>
						<div>
							<div class="item">
								<div>
									<b>同时运行的浏览器窗口</b><small>每个平台账号同时只跑一个任务；超过上限的任务排队等待</small>
								</div>
								<div class="stepper">
									<button
										aria-label="减少"
										:disabled="data.settings.windows <= 1"
										@click="data.settings.windows--"
									>
										−</button
									><span>{{ data.settings.windows }}</span
									><button
										aria-label="增加"
										:disabled="data.settings.windows >= 4"
										@click="data.settings.windows++"
									>
										＋
									</button>
								</div>
							</div>
							<div class="item">
								<div>
									<b>到点或出问题时发系统通知</b><small>例如：平台要求验证、平台登录失效、定时任务被跳过</small>
								</div>
								<button
									class="switch"
									role="switch"
									aria-label="系统通知"
									:aria-checked="data.settings.notify"
									@click="data.settings.notify = !data.settings.notify"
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
		:now="now"
		:accounts="accounts"
		:schedules="schedules"
		:draft="savedDraft"
		:prefill="schedulePrefill"
		@close="closeDialog"
		@navigate="navigate"
		@draft="savedDraft = $event"
		@schedule="openSchedule"
		@consume-prefill="schedulePrefill = undefined"
		@save-schedule="storeSchedule"
		@remove-schedule="removeSchedule"
	/>
</template>
