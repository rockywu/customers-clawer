<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import Avatar from './workspace/Avatar.vue';
import Icon from './workspace/Icon.vue';
import WorkspaceBackground from './workspace/WorkspaceBackground.vue';
import WorkspaceDialog from './workspace/WorkspaceDialog.vue';
import WorkspaceFeedback from './workspace/WorkspaceFeedback.vue';
import Home from './workspace/pages/Home.vue';
import Accounts from './workspace/pages/Accounts.vue';
import Tasks from './workspace/pages/Tasks.vue';
import TaskDetail from './workspace/pages/TaskDetail.vue';
import Schedules from './workspace/pages/Schedules.vue';
import Leads from './workspace/pages/Leads.vue';
import Settings from './workspace/pages/Settings.vue';
import { PAGES, localDateTime, taskHref, workspaceHref, type Page, type Query } from './workspace/model';
import { provideWorkspace } from './workspace/useWorkspace';
import { setTheme, theme, themes } from './workspace/theme';
import './workspace/shell.css';
import './workspace/accounts.css';

const props = defineProps<{
	username: string;
	preview: boolean;
	canLogout?: boolean;
	sessionId?: string;
	scriptVersion?: number | null;
}>();
defineEmits<{ logout: [] }>();

const pageComponents = { home: Home, accounts: Accounts, tasks: Tasks, schedules: Schedules, leads: Leads };
const pageNames = { home: 'HOME', accounts: 'ACCOUNTS', tasks: 'MISSIONS', schedules: 'SCHEDULES', leads: 'LEADS', settings: 'SETTINGS' };
const headerClock = ref(new Date());
let headerTimer: ReturnType<typeof setTimeout>;
function updateHeaderClock() {
	headerClock.value = new Date();
	headerTimer = setTimeout(updateHeaderClock, 60000 - Date.now() % 60000);
}
onMounted(updateHeaderClock);
onUnmounted(() => clearTimeout(headerTimer));
function currentRoute() {
	let [path, search] = location.hash.replace(/^#\/?/, '').split('?');
	const query: Query = Object.fromEntries(new URLSearchParams(search));
	if (path === 'tasks' && query.open && /^\d+$/.test(query.open)) {
		path = `tasks/${query.open}`;
		delete query.open;
		history.replaceState(history.state, '', workspaceHref(path, query));
	}
	const taskId = /^tasks\/(\d+)$/.exec(path)?.[1];
	const page = taskId ? 'tasks' : Object.hasOwn(PAGES, path) ? (path as Page) : 'home';
	return { page, taskId, query };
}
const route = ref(currentRoute());
const page = computed(() => route.value.page);
const query = computed(() => route.value.query);
const taskId = computed(() => route.value.taskId);
const workspaceScroll = ref<HTMLElement>();
function setHash(hash: string, replace = false) {
	if (replace) location.replace(hash);
	else {
		location.hash = hash;
		updateRoute();
	}
}
function navigate(target: Page, params: Query = {}, replace = false) {
	setHash(workspaceHref(target, params), replace);
}
function patch(params: Query, replace = false) {
	setHash(workspaceHref(taskId.value ? `tasks/${taskId.value}` : page.value, { ...query.value, ...params }), replace);
}
function updateRoute() {
	const next = currentRoute();
	if (next.page !== page.value || next.taskId !== taskId.value) workspaceScroll.value?.scrollTo(0, 0);
	route.value = next;
}
onMounted(() => window.addEventListener('hashchange', updateRoute));
onUnmounted(() => window.removeEventListener('hashchange', updateRoute));
function closeDialog() {
	const { open, add, fix, login, verifiedBefore, pf, way, fromSchedule, new: create, edit, acc, ...filters } = query.value;
	setHash(workspaceHref(taskId.value ? `tasks/${taskId.value}` : page.value, filters));
}
const {
	accounts, busy, clock, data, issues, live, openSchedule, ready, removeSchedule, replacement,
	refresh, refreshing, refreshError, refreshStalled, running, runSchedule, savedDraft, saveDraft, schedulePrefill, schedules, startTask, storeSchedule, togglePreview,
} = provideWorkspace(props, { page, taskId, query, navigate, showTask: id => setHash(taskHref(id)), patch, closeDialog });
const dialogOpen = computed(() => Boolean(
	(page.value === 'accounts' && (query.value.add === '1' || [query.value.fix, query.value.open].some(id => id && Object.hasOwn(accounts.value, id) && !accounts.value[id].removed))) ||
	(page.value === 'tasks' && query.value.new && ready.value &&
		(taskId.value ? data.tasks.some(({ id, config }) => String(id) === taskId.value && config)
			: !query.value.fromSchedule || Object.hasOwn(schedules.value, query.value.fromSchedule))) ||
	(page.value === 'schedules' && (query.value.new === '1' || query.value.edit === 'new' || Object.hasOwn(schedules.value, query.value.edit ?? ''))),
));
function openPreviewTask(event: Event) {
	const id = (event as CustomEvent<number>).detail;
	if (!live.value || !Number.isSafeInteger(id) || dialogOpen.value) return;
	if (data.tasks.some(task => task.id === id)) setHash(taskHref(id));
	void refresh();
}
onMounted(() => window.addEventListener('preview-task', openPreviewTask));
onUnmounted(() => window.removeEventListener('preview-task', openPreviewTask));
const seenWaits = new Set<string>();
watch([() => data.tasks, dialogOpen], () => {
	for (const task of data.tasks) {
		const event = task.aiWait?.event;
		if (!event || seenWaits.has(event)) continue;
		if (dialogOpen.value) continue;
		seenWaits.add(event);
		if (taskId.value !== String(task.id)) setHash(taskHref(task.id));
		break;
	}
});
let dialogTrigger: HTMLElement | null;
watch(
	dialogOpen,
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
	[page.value, taskId.value, query.value.open, query.value.add, query.value.fix, query.value.new, query.value.edit, query.value.acc, query.value.fromSchedule].join(
		'/',
	),
);
watch(dialogKey, () => { replacement.value = undefined; });
</script>

<template>
	<div class="app" :inert="dialogOpen">
		<WorkspaceBackground />
		<aside class="rail" aria-label="主导航">
			<div class="rail-inner">
				<div class="rail-brand">
					<div class="logo-mark"><Icon name="radar" :size="20" /></div>
					<div class="rail-label"><b>Customers Clawer</b><small>智能获客</small></div>
				</div>
				<nav aria-label="工作区">
					<a
						v-for="([label, icon], key) in PAGES"
						:key="key"
						class="nav"
						:href="`#/${key}`"
						:aria-current="page === key ? 'page' : undefined"
						:aria-label="label"
						:aria-description="key === 'accounts' && issues.length ? `${issues.length} 个账号需要处理` : undefined"
					>
						<Icon :name="icon" :size="20" />
						<span class="rail-label">{{ label }}</span>
						<i v-if="key === 'accounts' && issues.length" class="issue-dot" :title="`${issues.length} 个账号需要处理`" aria-hidden="true"></i>
					</a>
					<button v-if="live" class="nav" aria-label="任务画面" :aria-pressed="!!data.previewOpen" @click="togglePreview">
						<Icon name="screen" :size="20" /><span class="rail-label">任务画面</span>
					</button>
				</nav>
				<div class="me">
					<Avatar :name="preview && !canLogout ? '吴' : username" :size="34" />
					<div class="rail-label">
						<b class="ellipsis" :title="username">{{ username }}</b><small>软件账号 · 已登录</small>
					</div>
					<button v-if="canLogout" class="x rail-logout rail-label" aria-label="退出软件账号" title="退出软件账号" @click="$emit('logout')">
						<Icon name="logout" :size="18" />
					</button>
				</div>
			</div>
		</aside>

		<main ref="workspaceScroll" class="main" aria-labelledby="workspace-title" tabindex="0">
			<header class="top">
				<div>
					<div class="eyebrow">{{ taskId ? `MISSION · ${taskId}` : `${pageNames[page]} · ${localDateTime(headerClock)}` }}</div>
					<h1 id="workspace-title">{{ taskId ? `任务 #${taskId}` : PAGES[page][0] }}</h1>
				</div>
				<div class="top-actions">
					<slot name="preview-tools" />
					<button v-if="live" type="button" class="btn sm" :disabled="refreshing || refreshStalled" :aria-busy="refreshing" @click="refresh">
						<Icon name="refresh" :size="15" />{{ refreshStalled ? '等待读取恢复' : refreshing ? '正在刷新…' : '刷新数据' }}
					</button>
					<button v-if="live" class="btn sm preview-toggle" :aria-pressed="!!data.previewOpen"
						:title="data.previewOpen ? '隐藏任务画面' : '显示任务画面'" @click="togglePreview">
						<Icon name="screen" :size="15" />任务画面
					</button>
					<a class="live-pill" :class="{ active: running.length }" href="#/tasks?state=running">
						<i aria-hidden="true"></i>{{ running.length }} 个任务运行中
					</a>
					<div class="swatches" role="group" aria-label="界面主题">
						<button v-for="(label, key) in themes" :key="key" class="sw" :class="key" :title="label"
							:aria-label="label" :aria-pressed="theme === key" @click="setTheme(key)"></button>
					</div>
					<button class="btn primary top-new" @click="navigate('tasks', { new: '1' })">
						<Icon name="plus" :size="15" />新建任务
					</button>
				</div>
			</header>

			<div class="content">
				<WorkspaceFeedback v-if="!dialogOpen && (!taskId || (live && !ready)) && (page !== 'leads' || query.open === undefined || !ready)" />
				<p v-if="live && !ready" class="muted" role="status">{{ refreshError ? '工作区尚未加载。' : '正在加载工作区…' }}</p>
				<TaskDetail v-else-if="taskId" :key="taskId" :id="taskId">
					<WorkspaceFeedback v-if="!dialogOpen" />
				</TaskDetail>
				<Settings v-else-if="page === 'settings'">
					<template v-if="canLogout" #logout>
						<button class="btn sm danger" type="button" @click="$emit('logout')"><Icon name="logout" :size="14" />退出登录</button>
					</template>
				</Settings>
				<component v-else :is="pageComponents[page]" />
			</div>
		</main>
	</div>

	<WorkspaceDialog
		v-if="dialogOpen"
		:key="dialogKey"
		:page="page"
		:task-id="taskId"
		:query="query"
		:data="data"
		:now="clock"
		:accounts="accounts"
		:schedules="schedules"
		:draft="savedDraft"
		:live="live"
		:session-id="sessionId"
		:busy="busy"
		:prefill="schedulePrefill"
		@close="closeDialog"
		@navigate="navigate"
		@patch="patch"
		@draft="saveDraft"
		@start="startTask"
		@run-schedule="runSchedule"
		@schedule="openSchedule"
		@consume-prefill="schedulePrefill = undefined"
		@save-schedule="storeSchedule"
		@remove-schedule="removeSchedule"
	/>
</template>
