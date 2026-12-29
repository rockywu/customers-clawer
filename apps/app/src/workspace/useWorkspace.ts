import { computed, inject, onMounted, onUnmounted, provide, reactive, ref, watch, type InjectionKey, type Ref } from 'vue';
import { invoke } from '@tauri-apps/api/core';
import { PREVIEW_DATE, previewData } from './fixtures';
import {
	accountIssue, occurrences, platformOptions, type Account, type Draft, type SavedDraft, type Navigate, type Page,
	type Platform, type Query, type Replacement, type Schedule, type ScheduleRun, type Settings, type WorkspaceData,
} from './model';
import { workspaceError } from './workspaceError';
import { createWorkspaceRefresh } from './workspaceRefresh';

interface WorkspaceIdentity {
	username: string;
	preview: boolean;
	sessionId?: string;
	scriptVersion?: number | null;
}
interface WorkspaceRoute {
	page: Readonly<Ref<Page>>;
	taskId: Readonly<Ref<string | undefined>>;
	query: Readonly<Ref<Query>>;
	navigate: Navigate;
	showTask: (id: number) => void;
	patch: (params: Query, replace?: boolean) => void;
	closeDialog: () => void;
}
const workspaceKey: InjectionKey<ReturnType<typeof provideWorkspace>> = Symbol('workspace');
const actionLabels = {
	pick_target: '选择来源', resolve_missed: '处理错过的定时任务',
	local_replies: '保存本地回复', browse: '打开平台页面', confirm_delivery: '记录人工核实结果',
	verify: '打开账号核验窗口', add: '打开平台登录窗口', update_account: '保存账号设置', remove: '移除账号',
	settings: '保存设置', toggle: '更新定时任务', start: '启动任务', run_schedule: '启动定时任务',
	draft: '保存草稿', stop: '停止任务', restart_task: '继续任务', delete_task: '删除任务',
	continue_ai: '提交 AI 处理决定', sort: '保存账号顺序', schedule: '保存定时任务', delete_schedule: '删除定时任务',
};

export function provideWorkspace(props: WorkspaceIdentity, route: WorkspaceRoute) {
	const { navigate, query, patch, closeDialog } = route;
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
	const ready = ref(!live.value);
	const availablePlatforms = computed(() => platformOptions(data.xhsPeer));
	const historyPlatforms = computed(() => platformOptions(data.xhsPeer || data.accounts.some(a => a.platform === 'xhs')));
	const visibleAccounts = computed(() => data.accounts.filter((account) => !account.removed));
	const notice = ref('');
	const actionError = ref('');
	const refreshError = ref('');
	const refreshing = ref(false);
	const refreshStalled = ref(false);
	const busy = ref(false);
	let alive = true;
	let generation = 0;
	async function readWorkspace() {
		if (!live.value) return false;
		refreshing.value = true;
		refreshStalled.value = false;
		const request = ++generation;
		const next = await invoke<WorkspaceData>('snapshot', { sessionId: props.sessionId });
		if (!alive || request !== generation) return;
		Object.assign(data, next);
		savedDraft.value = next.draft ?? undefined;
		clock.value = new Date();
		ready.value = true;
	}
	const workspaceRefresh = createWorkspaceRefresh(readWorkspace, {
		onResult(error) {
			refreshing.value = false;
			refreshStalled.value = error instanceof Error && error.message === 'WORKSPACE_REFRESH_TIMEOUT';
			if (error) ++generation;
			refreshError.value = error ? workspaceError(error, 'refresh') : '';
		},
	});
	function refresh() {
		if (alive && live.value) return workspaceRefresh.run();
	}
	function refreshOnReturn() {
		if (document.visibilityState === 'visible') void refresh();
	}
	async function perform<T>(op: keyof typeof actionLabels, execute: () => Promise<T>, after?: (result: T) => void) {
		if (!live.value || busy.value) return;
		busy.value = true;
		notice.value = '';
		actionError.value = '';
		try {
			const result = await execute();
			if (!alive) return;
			after?.(result);
		} catch (error) {
			if (alive) actionError.value = workspaceError(error, 'action', actionLabels[op]);
		} finally {
			++generation;
			try {
				if (alive) await workspaceRefresh.afterCurrent();
			} finally {
				busy.value = false;
			}
		}
	}
	function action<T>(op: Exclude<keyof typeof actionLabels, 'stop'>, args: Record<string, unknown> = {}, after?: (result: T) => void) {
		return perform(op, () => invoke<T>('workspace_action', { sessionId: props.sessionId, action: { op, ...args } }), after);
	}
	function openAccountFix(account: Account) {
		navigate('accounts', { platform: route.page.value === 'accounts' ? query.value.platform : undefined, fix: account.id });
	}
	function verify(account: Account, mode: 'captcha' | 'relogin' | 'check') {
		const origin = location.hash;
		const verifiedBefore = String(account.verified);
		void action('verify', { id: account.id }, () => {
			if (location.hash === origin) patch(query.value.add === '1' ? { verifiedBefore } : { login: mode, verifiedBefore }, true);
		});
	}
	function addAccount(platform: Platform) {
		const origin = location.hash;
		void action<{ id: string }>('add', { platform }, ({ id }) => {
			if (location.hash === origin) patch({ pf: platform, login: id }, true);
		});
	}
	function updateAccount(id: string, remark: string, cap: number) {
		void action('update_account', { id, remark, cap });
	}
	function removeAccount(id: string) {
		const origin = location.hash;
		void action('remove', { id }, () => {
			if (location.hash === origin) closeDialog();
		});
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
		if (result.tasks.length) route.showTask(result.tasks[0]);
		if (result.failures.length) {
			const failed = `${result.failures.length} 个账号的任务未启动。`;
			const reasons = [...new Set(result.failures.map(error => workspaceError(error, 'action', '启动任务')))];
			actionError.value = `${result.tasks.length ? `已启动 ${result.tasks.length} 个任务，另有 ` : ''}${failed} ${reasons.join('；')}`;
		}
	}
	function browseAccount(account: string, request: {kind: 'profile'; job: number; subject: string} | {kind: 'search'; mode: 'peer' | 'live'; keyword: string}, started: (id: number) => void) {
		return action<{id: number}>('browse', { account, request }, result => started(result.id));
	}
	function saveReplies(rows: {job: number; subject: string; revision?: string; reply: {text: string; channel: string} | null}[], saved: () => void) {
		void action('local_replies', { rows }, () => {
			notice.value = rows[0]?.reply ? '已保存本地草稿，未发送。' : '已撤销本地草稿。';
			saved();
		});
	}
	function confirmDelivery(job: number, subject: string) {
		void action('confirm_delivery', { job, subject });
	}
	function startTask(form: Draft) {
		void action<JobResult>('start', { form: { ...form, words: '' } }, launched);
	}
	function pickTarget(account: string, id: number, token: string, applied: boolean) {
		return action('pick_target', { account, id, token, applied });
	}
	function resolveMissed(run: ScheduleRun, ignore: boolean) {
		void action<JobResult | null>('resolve_missed', { id: run.schedule, account: run.account, at: run.at, ignore }, result => {
			if (result) launched(result);
			else notice.value = '已忽略这一次运行。';
		});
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
		void action('draft', { form: { ...form, words: '' } }, closeDialog);
	}
	async function stopBrowse(id: number) {
		// The picker can disappear before its start action finishes refreshing.
		try {
			await invoke('stop', { sessionId: props.sessionId, id });
		} catch (error) {
			if (alive && error !== '任务已结束') actionError.value = workspaceError(error, 'action', '关闭浏览窗口');
		}
	}
	function stopTask(id: number) {
		void perform('stop', () => invoke('stop', { sessionId: props.sessionId, id }));
	}
	const replacement = ref<Replacement>();
	function restartTask(id: number, confirmed?: string) {
		void action<JobResult | Replacement>('restart_task', { id, confirmed }, (result) => {
			if ('replacement' in result) {
				if (route.taskId.value === String(id) && !query.value.new) {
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
			if (route.taskId.value === String(id)) {
				const { state, account, entry } = query.value;
				navigate('tasks', { state, account, entry });
			}
			notice.value = pending ? '本机已删除任务，服务端将在联网后同步。' : '已删除任务，已保存的线索仍可查看。';
		});
	}
	function continueAi(id: number, event: string, retry: boolean) {
		void action('continue_ai', { id, event, retry });
	}
	const accounts = computed(() => Object.fromEntries(data.accounts.map((item) => [item.id, item])));
	const schedules = computed(() => Object.fromEntries(data.schedules.map((item) => [item.id, item])));

	const running = computed(() => data.tasks.filter((item) => item.state === 'running'));
	const previewKey = 'cc-auto-preview:' + props.username;
	const autoPreview = ref(true);
	try {
		autoPreview.value = localStorage.getItem(previewKey) !== 'off';
	} catch {
		// The preference still works for the current session without storage.
	}
	function toggleAutoPreview() {
		autoPreview.value = !autoPreview.value;
		try {
			localStorage.setItem(previewKey, autoPreview.value ? 'on' : 'off');
		} catch {
			notice.value = '未能保存在本机，本次登录期间仍然有效。';
		}
	}
	async function focusTask(id: number) {
		if (!live.value || !alive) return;
		try {
			await invoke('preview_window', { sessionId: props.sessionId, action: 'focus', id });
		} catch {
			actionError.value = '无法切换到原窗口，请检查任务是否仍在运行。';
		}
	}
	let changingPreview = false;
	async function showPreview(id?: number, close = false) {
		if (!live.value || !alive || changingPreview) return;
		changingPreview = true;
		try {
			await invoke('preview_window', { sessionId: props.sessionId, action: close ? 'close' : 'open', id });
			data.previewOpen = !close;
		} catch {
			actionError.value = '暂时无法切换任务画面，请重试。';
		} finally {
			changingPreview = false;
		}
	}
	function togglePreview() {
		const active = running.value.find(t => String(t.id) === route.taskId.value);
		void showPreview(active?.id, data.previewOpen);
	}
	watch(running, (tasks, before) => {
		if (!autoPreview.value || data.previewOpen) return;
		const started = tasks.find(t => !before.some(old => old.id === t.id));
		if (started) void showPreview(started.id);
	});
	watch(route.taskId, id => {
		if (data.previewOpen && running.value.some(t => String(t.id) === id)) void showPreview(Number(id));
	});
	const issues = computed(() =>
		visibleAccounts.value
			.filter(accountIssue)
			.sort((a, b) => Number(a.state === 'relogin') - Number(b.state === 'relogin')),
	);

	function scheduled(from: number, until: number) {
		return data.schedules
			.filter((item) => item.enabled)
			.flatMap((item) => occurrences(item.rule, from, until).map((time) => ({ item, time })))
			.sort((a, b) => a.time - b.time);
	}

	function moveAccount(sourceId: string, destinationId?: string) {
		if (!destinationId || sourceId === destinationId || busy.value) return;
		const source = accounts.value[sourceId];
		const destination = accounts.value[destinationId];
		if (!source || !destination || source.removed || destination.removed || source.platform !== destination.platform) return;
		const ordered = [...data.accounts];
		ordered.splice(ordered.indexOf(source), 1);
		ordered.splice(data.accounts.indexOf(destination), 0, source);
		if (live.value) return action('sort', { ids: ordered.filter(({ removed }) => !removed).map(({ id }) => id) });
		data.accounts = ordered;
	}

	const savedDraft = ref<SavedDraft>();
	const schedulePrefill = ref<Draft>();
	function openSchedule(draft: Draft) {
		schedulePrefill.value = draft;
		navigate('schedules', { new: '1' });
	}
	function storeSchedule(item: Schedule) {
		if (live.value) {
			void action('schedule', { schedule: { ...item, words: '' } }, closeDialog);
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

	watch([route.page, route.taskId], () => { actionError.value = ''; notice.value = ''; }, { flush: 'sync' });
	function refreshShortcut(event: KeyboardEvent) {
		if (!live.value || event.defaultPrevented || !(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'r') return;
		event.preventDefault();
		if (!event.repeat) void refresh();
	}
	onMounted(() => {
		void refresh();
		window.addEventListener('focus', refreshOnReturn);
		document.addEventListener('visibilitychange', refreshOnReturn);
		window.addEventListener('keydown', refreshShortcut);
	});
	onUnmounted(() => {
		alive = false;
		workspaceRefresh.stop();
		window.removeEventListener('focus', refreshOnReturn);
		document.removeEventListener('visibilitychange', refreshOnReturn);
		window.removeEventListener('keydown', refreshShortcut);
	});
	const workspace = {
		availablePlatforms, historyPlatforms, autoPreview, toggleAutoPreview, showPreview, togglePreview, focusTask,
		identity: props, accounts, actionError, addAccount, browseAccount, busy, changeSettings, clock, confirmDelivery, continueAi, data, deleteTask,
		issues, live, moveAccount, navigate, openAccountFix, openSchedule, patch, pickTarget, query, ready, resolveMissed, removeAccount, removeSchedule,
		notice, refresh, refreshing, refreshError, refreshStalled, replacement, restartTask, running, runSchedule, savedDraft, saveDraft,
		scheduled, schedulePrefill, schedules, saveReplies, startTask, stopBrowse, stopTask, storeSchedule, toggleSchedule, updateAccount, verify, visibleAccounts,
	};
	provide(workspaceKey, workspace);
	return workspace;
}

export function useWorkspace() {
	const workspace = inject(workspaceKey);
	if (!workspace) throw new Error('Workspace context is missing');
	return workspace;
}
