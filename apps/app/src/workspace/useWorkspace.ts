import { computed, inject, onMounted, onUnmounted, provide, reactive, ref, watch, type InjectionKey, type Ref } from 'vue';
import { invoke } from '@tauri-apps/api/core';
import { PREVIEW_DATE, previewData } from './fixtures';
import {
	accountIssue, occurrences, taskHref, type Account, type Draft, type Lead, type Navigate, type Page,
	type Platform, type Query, type Replacement, type Schedule, type Settings, type WorkspaceData,
} from './model';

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
	patch: (params: Query, replace?: boolean) => void;
	closeDialog: () => void;
}
const workspaceKey: InjectionKey<ReturnType<typeof provideWorkspace>> = Symbol('workspace');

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
		ready.value = true;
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
	function openAccountFix(account: Account) {
		navigate('accounts', { platform: route.page.value === 'accounts' ? query.value.platform : undefined, fix: account.id });
	}
	function verify(account: Account, mode: 'captcha' | 'relogin' | 'check') {
		const origin = location.hash;
		const verifiedBefore = String(account.verified);
		void action('verify', { id: account.id }, () => {
			if (location.hash === origin) patch({ login: mode, verifiedBefore }, true);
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
		if (result.tasks.length) location.hash = taskHref(result.tasks[0]);
		else navigate('tasks');
		if (result.failures.length) status.value = result.failures.join('；');
	}
	function startTask(form: Draft) {
		void action<JobResult>('start', { form: { ...form, words: '' } }, launched);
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
			status.value = pending ? '本机已删除任务，服务端将在联网后同步。' : '已删除任务，已保存的线索仍可查看。';
		});
	}
	function continueAi(id: number, event: string, retry: boolean) {
		void action('continue_ai', { id, event, retry });
	}
	async function copyLead(lead: Lead) {
		if (!lead.profile) return;
		try {
			await navigator.clipboard.writeText(lead.profile);
		} catch {
			status.value = '无法复制主页链接。';
		}
	}

	const accounts = computed(() => Object.fromEntries(data.accounts.map((item) => [item.id, item])));
	const schedules = computed(() => Object.fromEntries(data.schedules.map((item) => [item.id, item])));

	const running = computed(() => data.tasks.filter((item) => item.state === 'running'));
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

	const savedDraft = ref<Draft>();
	const schedulePrefill = ref<Draft>();
	function openSchedule(draft: Draft) {
		schedulePrefill.value = draft;
		navigate('schedules', { edit: 'new' });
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

	const leadView = { leadLimit: ref(30), leadSearch: ref(''), intent: ref(''), minimumFit: ref<number | ''>('') };
	watch([leadView.intent, leadView.minimumFit, leadView.leadSearch, () => query.value.account, () => query.value.task, () => query.value.date], () => {
		leadView.leadLimit.value = 30;
	});

	onMounted(() => { void refresh(); });
	onUnmounted(() => {
		alive = false;
		clearTimeout(timer);
	});
	const workspace = {
		identity: props, accounts, addAccount, busy, changeSettings, clock, continueAi, copyLead, data, deleteTask,
		issues, leadView, live, moveAccount, navigate, openAccountFix, openSchedule, patch, query, ready, removeAccount, removeSchedule,
		replacement, restartTask, running, runSchedule, savedDraft, saveDraft, scheduled, schedulePrefill,
		schedules, startTask, status, stopTask, storeSchedule, toggleSchedule, updateAccount, verify, visibleAccounts,
	};
	provide(workspaceKey, workspace);
	return workspace;
}

export function useWorkspace() {
	const workspace = inject(workspaceKey);
	if (!workspace) throw new Error('Workspace context is missing');
	return workspace;
}
