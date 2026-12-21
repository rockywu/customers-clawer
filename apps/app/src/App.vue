<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import Avatar from './workspace/Avatar.vue';
import Icon from './workspace/Icon.vue';
import WorkspaceBackground from './workspace/WorkspaceBackground.vue';
import WorkspaceDialog from './workspace/WorkspaceDialog.vue';
import Home from './workspace/pages/Home.vue';
import Accounts from './workspace/pages/Accounts.vue';
import Tasks from './workspace/pages/Tasks.vue';
import Schedules from './workspace/pages/Schedules.vue';
import Leads from './workspace/pages/Leads.vue';
import Settings from './workspace/pages/Settings.vue';
import { PAGES, type Navigate, type Page, type Query } from './workspace/model';
import { provideWorkspace } from './workspace/useWorkspace';
import { setTheme, theme, themes } from './workspace/theme';
import './workspace/shell.css';

const props = defineProps<{
	username: string;
	preview: boolean;
	canLogout?: boolean;
	sessionId?: string;
	scriptVersion?: number | null;
}>();
defineEmits<{ logout: [] }>();

const pageComponents = { home: Home, accounts: Accounts, tasks: Tasks, schedules: Schedules, leads: Leads, settings: Settings };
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
function closeDialog() {
	const { open, add, pf, way, fromSchedule, new: create, edit, acc, ...filters } = query.value;
	navigate(page.value, filters);
}
const {
	accounts, addAccount, busy, clock, continueAi, copyLead, data, deleteTask, issues, live, openSchedule,
	ready, removeAccount, removeSchedule, replacement, restartTask, running, runSchedule, savedDraft, saveDraft, schedulePrefill,
	schedules, startTask, status, stopTask, storeSchedule, updateAccount, verify,
} = provideWorkspace(props, { page, query, navigate, patch, closeDialog });
const dialogOpen = computed(() => Boolean(
	(page.value === 'accounts' && (query.value.add || accounts.value[query.value.open ?? ''])) ||
	(page.value === 'tasks' &&
		(query.value.open
			? data.tasks.some(({ id, config }) => String(id) === query.value.open && (!query.value.new || config))
			: query.value.new && ready.value && (!query.value.fromSchedule || Object.hasOwn(schedules.value, query.value.fromSchedule)))) ||
	(page.value === 'schedules' && (query.value.edit === 'new' || schedules.value[query.value.edit ?? ''])),
));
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
	[page.value, query.value.open, query.value.add, query.value.new, query.value.edit, query.value.acc, query.value.fromSchedule].join(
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

		<main class="main">
			<header class="top">
				<div>
					<div class="eyebrow">智能获客 · WORKSPACE</div>
					<h1>{{ PAGES[page][0] }}</h1>
				</div>
				<div class="top-actions">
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
				<p v-if="status && !dialogOpen" class="bad-text" role="status">{{ status }}</p>
				<component :is="pageComponents[page]" />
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
		@continue-ai="continueAi"
		@delete-task="deleteTask"
		@restart-task="restartTask"
		@copy-lead="copyLead"
		@update-account="updateAccount"
		@remove-account="removeAccount"
		@schedule="openSchedule"
		@consume-prefill="schedulePrefill = undefined"
		@save-schedule="storeSchedule"
		@remove-schedule="removeSchedule"
	/>
</template>
