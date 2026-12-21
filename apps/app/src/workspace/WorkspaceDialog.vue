<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, toRaw } from 'vue';
import LeadSource from './LeadSource.vue';
import NewTaskForm from './NewTaskForm.vue';
import Avatar from './Avatar.vue';
import Icon from './Icon.vue';
import RunTimeline from './RunTimeline.vue';
import TaskFieldsEditor from './TaskFields.vue';
import TaskConfiguration from './TaskConfiguration.vue';
import TaskRow from './TaskRow.vue';
import {
	ACCOUNT_STATES,
	MODES,
	PLATFORMS,
	TASK_STATES,
	WEEK,
	ago,
	intervalLabel,
	midnight,
	occurrences,
	pickableAccount,
	taskSourceError,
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
	type ScheduleRule,
	type TaskFields,
	type WorkspaceData,
	type Lead,
} from './model';

const props = defineProps<{
	page: Page;
	query: Query;
	data: WorkspaceData;
	now: Date;
	accounts: Record<string, Account>;
	schedules: Record<string, Schedule>;
	draft?: Draft;
	prefill?: Draft;
	replacement?: Replacement;
	live: boolean;
	sessionId?: string;
	busy: boolean;
	status: string;
}>();
const emit = defineEmits<{
	close: [];
	navigate: Parameters<Navigate>;
	draft: [Draft];
	schedule: [Draft];
	consumePrefill: [];
	saveSchedule: [Schedule];
	removeSchedule: [string];
	addAccount: [Platform];
	verify: [string];
	removeAccount: [string];
	updateAccount: [string, string, number];
	start: [Draft];
	stop: [number];
	continueAi: [number, string, boolean];
	deleteTask: [number];
	restartTask: [number, string?];
	cancelReplacement: [];
	runSchedule: [string];
	copyLead: [Lead];
}>();
const account = computed(() => props.accounts[props.query.open ?? '']);
const task = computed(() => props.data.tasks.find((item) => String(item.id) === props.query.open));
const confirmAi = ref('');
const taskAccount = computed(() => (task.value ? props.accounts[task.value.account] : undefined));
const taskLeads = computed(() => props.data.leads.filter((item) => item.task === task.value?.id));
function atDeliveryLimit(lead: Lead) {
	const config = task.value?.config;
	const content = lead.detail?.contentId;
	if (!config?.ai?.send || !content || lead.detail?.delivery !== 'draft') return false;
	const sent = taskLeads.value.filter(({ detail }) =>
		detail?.contentId === content && detail.delivery === 'verified' && detail.receipt,
	);
	return sent.length >= config.perVideo;
}
const deliverySummary = computed(() => {
	const counts = { verified: 0, draft: 0, unknown: 0, blocked: 0 };
	for (const lead of taskLeads.value) {
		if (lead.detail?.delivery) counts[lead.detail.delivery]++;
	}
	return [
		counts.verified && `已发送 ${counts.verified}`,
		counts.draft && `草稿 ${counts.draft}`,
		counts.unknown && `待核实 ${counts.unknown}`,
		counts.blocked && `未通过检查 ${counts.blocked}`,
	].filter(Boolean).join(' · ');
});
const accountTasks = computed(() =>
	props.data.tasks.filter((item) => item.account === account.value?.id).sort((a, b) => b.created - a.created),
);
const accountSchedules = computed(() =>
	props.data.schedules.filter((item) => !!account.value && item.accounts.includes(account.value.id)),
);
const accountSettings = ref({ remark: account.value?.remark ?? '', cap: account.value?.cap ?? 200 });
const platform = ref<Platform>(props.query.pf === 'kuaishou' ? 'kuaishou' : 'douyin');
const accountCounts = computed(() => ({
	douyin: props.data.accounts.filter((a) => !a.removed && a.platform === 'douyin').length,
	kuaishou: props.data.accounts.filter((a) => !a.removed && a.platform === 'kuaishou').length,
}));
const preselected = props.accounts[props.query.acc ?? ''];
const availableAccounts = computed(() => props.data.accounts.filter((item) => !item.removed));
const defaultFields: TaskFields = {
	platform: 'douyin',
	mode: 'keyword',
	source: '',
	target: 30,
	accounts: [],
};
const original = props.query.new ? task.value : undefined;
function initialDraft(): Draft {
	let draft: Draft;
	if (original?.config && taskAccount.value) {
		const account = taskAccount.value;
		const { ai, channel, perVideo, requestedTarget, autoSearch } = original.config;
		draft = {
			platform: account.platform,
			mode: original.mode,
			source: autoSearch ? '' : original.source,
			target: requestedTarget ?? original.target,
			accounts: pickableAccount(account) ? [account.id] : [],
			channel,
			perVideo,
			ai: structuredClone(toRaw(ai)),
		};
	} else if (props.query.fromSchedule && props.schedules[props.query.fromSchedule]) {
		const { platform, mode, source, target, accounts, ai } = props.schedules[props.query.fromSchedule];
		draft = structuredClone({ platform, mode, source, target, accounts: toRaw(accounts), channel: 'manual', perVideo: 1, ai: toRaw(ai) });
	} else if (props.draft && !props.query.acc) {
		const { platform, mode, source, target, accounts, channel, perVideo, ai } = props.draft;
		draft = structuredClone({ platform, mode, source, target, accounts: toRaw(accounts), channel, perVideo, ai: toRaw(ai) });
	} else {
		const selectedPlatform = preselected?.platform ?? 'douyin';
		const first = props.query.acc ? preselected : availableAccounts.value.find(account => account.platform === selectedPlatform && account.state === 'ok');
		draft = {
			...defaultFields, platform: selectedPlatform, accounts: pickableAccount(first) ? [first.id] : [],
			channel: 'manual', perVideo: 1, ai: { target: '', goal: '', keywords: '', forbidden: '', strict: false, send: false, rules: [] },
		};
	}
	if (draft.ai) draft.ai.send = false;
	if (!draft.ai || draft.mode === 'live') draft.channel = 'manual';
	return draft;
}
const isNewTask = props.page === 'tasks' && !!props.query.new;
const taskDraft = isNewTask ? initialDraft() : undefined;
const entryPlatform = computed(() => props.query.pf === 'kuaishou' || props.query.pf === 'douyin' ? props.query.pf : undefined);
const entryMode = computed(() => Object.keys(MODES).find(key => key === props.query.way) as TaskFields['mode'] | undefined);
const isNewSchedule = props.query.edit === 'new';
const existing = props.schedules[props.query.edit ?? ''];
const baseFields = { ...defaultFields };
if (props.prefill && isNewSchedule) {
	const { platform, mode, source, target, accounts } = props.prefill;
	Object.assign(baseFields, {
		ai: props.prefill.ai ? { ...structuredClone(toRaw(props.prefill.ai)), send: false } : null,
		platform,
		mode,
		source,
		target,
		accounts: [...accounts],
	});
}
const tomorrow = new Date(midnight(props.now, 1));
const localDate = [tomorrow.getFullYear(), tomorrow.getMonth() + 1, tomorrow.getDate()]
	.map((part) => String(part).padStart(2, '0'))
	.join('-');
const schedule = ref<Schedule>(
	existing
		? structuredClone(toRaw(existing))
		: {
				...baseFields,
				id: 'new',
				name: '',
				enabled: true,
				last: null,
				rule: {
					type: 'daily',
					times: ['09:00'],
					weekdays: [1, 2, 3, 4, 5],
					every: 120,
					from: '09:00',
					to: '21:00',
					at: localDate + 'T09:00',
				},
				jitter: 5,
				missed: 'catch_up',
				grace: 30,
				conflict: 'wait',
			},
);
if (isNewSchedule && props.prefill) emit('consumePrefill');
const scheduleFields = computed({
	get: () => schedule.value,
	set: (fields: TaskFields) => Object.assign(schedule.value, fields),
});
const ruleTypes: [ScheduleRule['type'], string][] = [
	['once', '仅一次'],
	['daily', '每天'],
	['weekly', '每周'],
	['interval', '按间隔'],
];
const newTime = ref('12:00');
const error = ref('');
const confirmRemoval = ref(false);
const confirmAccountRemoval = ref(false);
const nextRuns = computed(() =>
	schedule.value.accounts.length
		? occurrences(schedule.value.rule, +props.now, midnight(props.now, 30)).slice(0, 5)
		: [],
);
const scheduleRuns = computed(() => props.data.runs.filter((item) => item.schedule === schedule.value.id));
function addTime() {
	const times = schedule.value.rule.times;
	if (newTime.value && !times.includes(newTime.value)) {
		times.push(newTime.value);
		times.sort();
	}
}
function toggleWeekday(day: number) {
	const days = schedule.value.rule.weekdays;
	schedule.value.rule.weekdays = days.includes(day) ? days.filter((item) => item !== day) : [...days, day];
}
function saveSchedule() {
	const current = schedule.value;
	if (!current.name.trim()) {
		error.value = '请填写名称。';
		return;
	}
	const sourceError = taskSourceError(current.platform, current.mode, current.source.trim(), !!current.ai);
	if (sourceError) {
		error.value = sourceError;
		return;
	}
	if (!current.accounts.length) {
		error.value = '请至少选择一个执行账号。';
		return;
	}
	if (!nextRuns.value.length) {
		error.value = '请检查运行时间。';
		return;
	}
	emit('saveSchedule', { ...structuredClone(toRaw(current)), name: current.name.trim() });
}
function addAccount(selected: Platform) {
	emit('navigate', 'accounts', { add: '1', pf: selected });
}

const dialog = ref<HTMLElement>();
onMounted(() => dialog.value?.focus({ preventScroll: true }));
function keyboard(event: KeyboardEvent) {
	if (event.key === 'Escape') {
		event.preventDefault();
		if (confirmAccountRemoval.value) confirmAccountRemoval.value = false;
		else if (props.replacement) emit('cancelReplacement');
		else if (confirmRemoval.value) confirmRemoval.value = false;
		else emit('close');
	}
	if (event.key !== 'Tab') return;
	const items = Array.from(dialog.value?.querySelectorAll<HTMLElement>(
		'button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), a[href], summary, [tabindex="0"]',
	) ?? []).filter(item => item.getClientRects().length > 0);
	if (!items?.length) return;
	const first = items[0];
	const last = items[items.length - 1];
	if (event.shiftKey && [first, dialog.value].includes(document.activeElement as HTMLElement)) {
		event.preventDefault();
		last.focus();
	} else if (!event.shiftKey && document.activeElement === last) {
		event.preventDefault();
		first.focus();
	}
}
const oldOverflow = document.body.style.overflow;
document.body.style.overflow = 'hidden';
onUnmounted(() => {
	document.body.style.overflow = oldOverflow;
});
</script>

<template>
	<div class="scrim" :class="{ 'new-task-scrim': isNewTask }" aria-hidden="true" @mousedown.prevent @click="$emit('close')"></div>
	<div
		v-if="page === 'accounts' && query.add"
		ref="dialog"
		class="modal"
		role="dialog"
		aria-modal="true"
		aria-labelledby="dialog-title"
		tabindex="-1"
		@keydown="keyboard"
	>
		<div style="display: flex; align-items: center">
			<h2 id="dialog-title" style="font-size: 17px; flex: 1">添加平台账号</h2>
			<button class="x" aria-label="关闭" @click="$emit('close')"><Icon name="x" :size="18" /></button>
		</div>
		<p class="muted">
			选择平台后会打开一个全新的浏览器窗口，请在官方网页上登录要添加的账号。软件不会读取你日常使用的浏览器。
		</p>
		<div class="radio-cards" role="group" aria-label="选择平台">
			<button
				v-for="(label, key) in PLATFORMS"
				:key="key"
				class="radio-card"
				:aria-pressed="platform === key"
				@click="platform = key"
			>
				<b>{{ label }}</b
				><small>已添加 {{ accountCounts[key] }} 个</small>
			</button>
		</div>
		<p v-if="status" role="status" class="bad-text">{{ status }}</p>
		<div style="display: flex; justify-content: flex-end; gap: 10px">
			<button class="btn" @click="$emit('close')">取消</button
			><button class="btn primary" :disabled="!live || busy" @click="$emit('addAccount', platform)">
				打开{{ PLATFORMS[platform] }}登录页
			</button>
		</div>
	</div>

	<aside
		v-else
		ref="dialog"
		:class="isNewTask ? 'modal new-task-modal' : 'drawer'"
		role="dialog"
		aria-modal="true"
		aria-labelledby="dialog-title"
		tabindex="-1"
		@keydown="keyboard"
	>
		<template v-if="page === 'accounts' && account">
			<header>
				<Avatar v-bind="account" :size="40" />
				<h2 id="dialog-title">
					{{ account.name }}
					<span v-if="account.handle" class="muted small" style="font-weight: 400"
						>@{{ account.handle }}</span
					>
				</h2>
				<span class="tag" :class="ACCOUNT_STATES[account.state][1]">{{
					ACCOUNT_STATES[account.state][0]
				}}</span>
				<button class="x" aria-label="关闭" @click="$emit('close')"><Icon name="x" :size="18" /></button>
			</header>
			<div class="scroll">
				<p v-if="status" role="status" class="bad-text">{{ status }}</p>
				<p v-if="account.loginStage && account.state !== 'ok'" role="status" class="muted">
					{{ account.loginStage }}
				</p>
				<div v-if="account.state === 'captcha'" class="banner" style="margin: 0" role="status">
					<p>平台要求验证。请在这个账号专用的浏览器窗口完成验证。今天的定时运行已暂停，完成后恢复。</p>
					<button class="btn" :disabled="!live || busy" @click="$emit('verify', account.id)">去验证</button>
				</div>
				<div
					v-else-if="account.state === 'relogin'"
					class="banner"
					style="margin: 0; background: var(--bad-soft); color: var(--bad)"
					role="status"
				>
					<p>平台登录已失效，绑定它的 {{ accountSchedules.length }} 个定时任务到点会被跳过。</p>
					<button class="btn" :disabled="!live || busy" @click="$emit('verify', account.id)">重新登录</button>
				</div>
				<fieldset>
					<legend>账号设置</legend>
					<div class="fr">
						<label class="f"
							>备注名<input
								v-model="accountSettings.remark"
								@change="
									live && $emit('updateAccount', account.id, accountSettings.remark, accountSettings.cap)
								"
								class="input"
								placeholder="例如：主号"
						/></label>
						<label class="f"
							>每日线索上限<input
								v-model.number="accountSettings.cap"
								@change="
									live && $emit('updateAccount', account.id, accountSettings.remark, accountSettings.cap)
								"
								class="input"
								type="number"
								min="1"
								max="10000"
							/><small>达到上限后当天的定时任务自动跳过</small></label
						>
					</div>
					<p class="note">
						浏览器资料单独保存在本机，与其他账号互不影响。最近核验
						{{
							account.verified ? ago(account.verified, now) : '—'
						}}。“最近核验”只表示上次成功，不保证现在仍在线。
					</p>
				</fieldset>
				<div>
					<h3 class="drawer-section-title">绑定的定时任务（{{ accountSchedules.length }}）</h3>
					<div class="card">
						<div class="list">
							<div
								v-for="item in accountSchedules"
								:key="item.id"
								class="row"
								tabindex="0"
								role="button"
								@click="$emit('navigate', 'schedules', { edit: item.id })"
								@keydown.enter.self="$emit('navigate', 'schedules', { edit: item.id })"
							>
								<div class="main-col">
									<b>{{ item.name }}</b>
									<p class="muted small">{{ ruleText(item.rule, now) }}</p>
								</div>
								<span class="tag" :class="{ ok: item.enabled }">{{ item.enabled ? '启用' : '暂停' }}</span>
							</div>
							<p v-if="!accountSchedules.length" class="empty">还没有绑定定时任务</p>
						</div>
					</div>
				</div>
				<div>
					<h3 class="drawer-section-title">最近任务</h3>
					<div class="card">
						<div class="list">
							<TaskRow
								v-for="item in accountTasks"
								:key="item.id"
								:task="item"
								:account="account"
								@open="$emit('navigate', 'tasks', { open: String(item.id) })"
							/>
							<p v-if="!accountTasks.length" class="empty">还没有任务</p>
						</div>
					</div>
				</div>
			</div>
			<footer>
				<button
					v-if="confirmAccountRemoval"
					class="btn danger"
					:disabled="busy"
					@click="$emit('removeAccount', account.id)"
				>
					确认移除
				</button>
				<button
					v-else
					class="btn danger"
					:disabled="!live || busy || account.removed || account.state === 'running'"
					@click="confirmAccountRemoval = true"
				>
					移除账号
				</button>
				<div class="right">
					<button
						class="btn"
						:disabled="!live || busy || account.removed || account.state === 'running'"
						@click="$emit('verify', account.id)"
					>
						重新核验</button
					><button class="btn primary" @click="$emit('navigate', 'tasks', { new: '1', acc: account.id })">
						用此账号开始获客
					</button>
				</div>
			</footer>
		</template>

		<NewTaskForm v-else-if="taskDraft" :initial="taskDraft" :accounts="availableAccounts" :clone-id="original?.id"
			:clone-send="original?.config?.ai?.send" :session-id="sessionId" :live="live" :busy="busy" :status="status"
			:entry-platform="entryPlatform" :entry-mode="entryMode"
			@entry="$emit('navigate', 'tasks', { ...query, pf: $event[0], way: $event[1] })"
			@close="$emit('close')" @start="$emit('start', $event)" @draft="$emit('draft', $event)"
			@schedule="$emit('schedule', $event)" />

		<template v-else-if="page === 'tasks' && task && taskAccount">
			<header>
				<Avatar v-bind="taskAccount" />
				<h2 id="dialog-title">任务 #{{ task.id }} · {{ taskAccount.name }}</h2>
				<span class="tag" :class="TASK_STATES[task.state][1]">{{ TASK_STATES[task.state][0] }}</span
				><button class="x" aria-label="关闭" @click="$emit('close')"><Icon name="x" :size="18" /></button>
			</header>
			<div class="scroll">
				<p v-if="status" role="status" class="bad-text">{{ status }}</p>
				<div v-if="task.aiWait" class="card" role="alert" style="padding: 14px">
					<strong>等待 AI 服务 · {{ task.aiWait.op }}</strong>
					<p>{{ task.aiWait.reason }}（{{ task.aiWait.code }}） · 已自动等待 {{ task.aiWait.waits }} 次</p>
					<p v-if="task.aiWait.allowNew">确认继续只核对原请求。重新调用可能重复计费，请先核对用量。</p>
					<button class="btn primary" :disabled="!live || busy"
						@click="$emit('continueAi', task.id, task.aiWait.event, false)">确认继续</button>
					<template v-if="task.aiWait.allowNew">
						<button v-if="confirmAi === task.aiWait.event" class="btn danger" :disabled="!live || busy"
							@click="$emit('continueAi', task.id, task.aiWait.event, true)">确认承担可能的重复费用并重新调用</button>
						<button v-else class="btn" :disabled="!live || busy" @click="confirmAi = task.aiWait.event">重新调用 AI</button>
					</template>
				</div>
				<div class="kpis" style="grid-template-columns: repeat(3, 1fr)">
					<div class="card kpi">
						<small>已保存</small><b>{{ task.saved }}</b
						><span>目标 {{ task.target }} 人</span>
					</div>
					<div class="card kpi">
						<small>已读评论</small><b>{{ task.reads }}</b
						><span>{{ task.stage }}</span>
					</div>
					<div class="card kpi">
						<small>开始时间</small><b style="font-size: 18px">{{ when(task.created, now) }}</b
						><span>{{ task.schedule ? '由定时任务启动' : '手动启动' }}</span>
					</div>
				</div>
				<TaskConfiguration :task="task" :account="taskAccount" />
				<table v-if="task.skipped || task.workflowNode || task.diagnosticCode || (task.schedule && schedules[task.schedule])"
					class="account-table" style="font-size: 13px">
					<tbody>
						<tr v-if="task.skipped">
							<td class="muted">跳过作品</td>
							<td>{{ task.skipped }} 次 · 最近原因 {{ task.skipReason }}</td>
						</tr>
						<tr v-if="task.workflowNode || task.diagnosticCode">
							<td class="muted">执行节点 / 诊断</td>
							<td>{{ task.workflowNode || '—' }}<span v-if="task.diagnosticCode" class="muted small"> · {{ task.diagnosticCode }}</span></td>
						</tr>
						<tr v-if="task.schedule && schedules[task.schedule]">
							<td class="muted">定时规则</td>
							<td>
								<button class="text-action" @click="$emit('navigate', 'schedules', { edit: task.schedule })">
									{{ schedules[task.schedule].name }} ›
								</button>
							</td>
						</tr>
					</tbody>
				</table>
				<div>
					<h3 class="drawer-section-title">
						本任务线索（{{ task.saved }}）
						<span class="small muted" style="font-weight: 400">{{ deliverySummary }}</span>
					</h3>
					<button
						v-if="task.saved > 8"
						class="text-action"
						@click="$emit('navigate', 'leads', { task: String(task.id) })"
					>
						查看本任务全部线索
					</button>
					<div class="card">
						<div class="list">
							<div v-for="lead in taskLeads.slice(0, 8)" :key="lead.id" class="lead">
								<Avatar :name="lead.name" :color="lead.id + 3" />
								<div>
									<b>{{ lead.name }}</b>
									<LeadSource :lead="lead" :at-delivery-limit="atDeliveryLimit(lead)" />
								</div>
								<button class="btn sm" :disabled="!lead.profile" @click="$emit('copyLead', lead)">
									复制主页
								</button>
							</div>
							<p v-if="!taskLeads.length" class="empty">还没有线索</p>
						</div>
					</div>
				</div>
			</div>
			<footer>
				<button
					v-if="task.state === 'running'"
					class="btn danger"
					:disabled="!live || busy"
					@click="$emit('stop', task.id)"
				>
					停止任务
				</button>
				<template v-else-if="replacement && task.resumable">
					<div role="alert" class="small" style="flex-basis: 100%">
						<b>服务端脚本已变更</b>（{{ replacement.replacement.slice(0, 8) }}）
						<div>确认后将用新脚本创建任务，只补齐剩余 {{ replacement.remaining }} 人。原任务将从列表移除，已保存的 {{ task.saved }} 条线索仍可查看。</div>
					</div>
					<button class="btn" :disabled="busy" @click="$emit('cancelReplacement')">取消</button>
					<button class="btn primary" :disabled="!live || busy"
						@click="$emit('restartTask', task.id, replacement.replacement)">确认换版继续</button>
				</template>
				<template v-else-if="confirmRemoval">
					<span class="muted small">删除本次任务，已保存的线索仍可查看。</span>
					<button class="btn" :disabled="busy" @click="confirmRemoval = false">取消</button>
					<button class="btn danger" :disabled="!live || busy" @click="$emit('deleteTask', task.id)">
						确认删除任务
					</button>
				</template>
				<template v-else-if="task.state === 'failed' || task.state === 'stopped'">
					<span v-if="task.resumable" class="small muted" style="flex-basis: 100%">
						继续任务会保留已保存的线索，{{ task.saved < task.target ? '补齐剩余 ' + (task.target - task.saved) + ' 人' : '处理未完成的步骤' }}。脚本变化时需确认。
					</span>
					<button v-if="task.resumable" class="btn primary" :disabled="!live || busy"
						@click="$emit('restartTask', task.id)">继续任务</button>
					<button class="btn danger" :disabled="!live || busy" @click="confirmRemoval = true">删除任务</button>
				</template>
				<div v-if="!confirmRemoval && !replacement" class="right">
					<button v-if="task.config && ['done', 'failed', 'stopped'].includes(task.state)"
						class="btn" :class="{ primary: !task.resumable }" :disabled="busy || !live"
						@click="$emit('navigate', 'tasks', { ...query, open: String(task.id), new: '1' })">克隆任务</button>
					<button class="btn" @click="$emit('close')">关闭</button>
				</div>
			</footer>
		</template>

		<template v-else>
			<header>
				<h2 id="dialog-title">{{ isNewSchedule ? '新建定时任务' : '编辑定时任务' }}</h2>
				<button
					class="switch"
					role="switch"
					aria-label="启用"
					:aria-checked="schedule.enabled"
					@click="schedule.enabled = !schedule.enabled"
				></button>
				<button class="x" aria-label="关闭" @click="$emit('close')"><Icon name="x" :size="18" /></button>
			</header>
			<div class="scroll">
				<p v-if="status" role="status" class="bad-text">{{ status }}</p>
				<label class="f"
					>名称<input v-model="schedule.name" class="input" placeholder="例如：早间关键词找客" maxlength="80"
				/></label>
				<TaskFieldsEditor
					:session-id="sessionId"
					v-model="scheduleFields"
					:accounts="availableAccounts"
					hint="到点后每个账号各启动一条任务。账号忙、登录失效或达到每日上限时，按下方规则处理。"
					@add="addAccount"
				/>
				<fieldset>
					<legend>什么时候运行</legend>
					<div class="seg" role="group" aria-label="运行频率">
						<button
							v-for="[key, label] in ruleTypes"
							:key="key"
							:aria-pressed="schedule.rule.type === key"
							@click="schedule.rule.type = key"
						>
							{{ label }}
						</button>
					</div>
					<label v-if="schedule.rule.type === 'once'" class="f"
						>运行时间<input
							v-model="schedule.rule.at"
							class="input"
							type="datetime-local"
							style="max-width: 260px"
					/></label>
					<div
						v-if="schedule.rule.type === 'weekly'"
						class="weekdays"
						style="display: flex; gap: 6px"
						role="group"
						aria-label="运行日期"
					>
						<button
							v-for="day in [1, 2, 3, 4, 5, 6, 0]"
							:key="day"
							:aria-label="WEEK[day]"
							:aria-pressed="schedule.rule.weekdays.includes(day)"
							@click="toggleWeekday(day)"
						>
							{{ WEEK[day].slice(1) }}
						</button>
					</div>
					<div
						v-if="schedule.rule.type === 'daily' || schedule.rule.type === 'weekly'"
						style="display: flex; gap: 8px; flex-wrap: wrap; align-items: center"
					>
						<span v-for="(time, index) in schedule.rule.times" :key="time" class="time-chip"
							>{{ time
							}}<button :aria-label="'删除 ' + time" @click="schedule.rule.times.splice(index, 1)">
								×
							</button></span
						>
						<input
							v-model="newTime"
							class="input"
							type="time"
							aria-label="添加运行时间"
							style="width: 120px"
						/><button class="btn sm" @click="addTime">添加时间</button>
					</div>
					<div v-if="schedule.rule.type === 'interval'" class="fr">
						<label class="f"
							>每隔<select v-model.number="schedule.rule.every" class="input" aria-label="每隔">
								<option v-for="minutes in [30, 60, 120, 180, 240]" :key="minutes" :value="minutes">
									{{ intervalLabel(minutes) }}
								</option>
							</select></label
						>
						<div class="form-group">
							时间段
							<div style="display: flex; gap: 8px; align-items: center">
								<input v-model="schedule.rule.from" class="input" type="time" aria-label="开始时间" />至<input
									v-model="schedule.rule.to"
									class="input"
									type="time"
									aria-label="结束时间"
								/>
							</div>
						</div>
					</div>
					<label class="f"
						>随机延后
						<select v-model.number="schedule.jitter" class="input" style="max-width: 260px">
							<option v-for="minutes in [0, 5, 10, 20]" :key="minutes" :value="minutes">
								{{ minutes ? `0–${minutes} 分钟` : '准点运行' }}
							</option>
						</select>
						<small>每次在设定时间后随机等几分钟再开始，避免每天固定同一分钟</small>
					</label>
				</fieldset>
				<fieldset>
					<legend>遇到情况时</legend>
					<p class="form-group">电脑关机、休眠或软件未登录而错过时间点</p>
					<div class="radio-cards" role="group" aria-label="错过时间点">
						<button
							class="radio-card"
							:aria-pressed="schedule.missed === 'catch_up'"
							@click="schedule.missed = 'catch_up'"
						>
							<b>补跑最近一次</b><small>恢复后 {{ schedule.grace }} 分钟内补跑一次，更早的记为“错过”</small>
						</button>
						<button
							class="radio-card"
							:aria-pressed="schedule.missed === 'skip'"
							@click="schedule.missed = 'skip'"
						>
							<b>跳过</b><small>等下一个时间点再运行</small>
						</button>
					</div>
					<label v-if="schedule.missed === 'catch_up'" class="f"
						>补跑宽限<select v-model.number="schedule.grace" class="input" style="max-width: 260px">
							<option v-for="minutes in [15, 30, 60, 120]" :key="minutes" :value="minutes">
								{{ minutes }} 分钟内
							</option>
						</select></label
					>
					<p class="form-group">到点时账号正在跑其他任务</p>
					<div class="radio-cards" role="group" aria-label="账号忙时">
						<button
							class="radio-card"
							:aria-pressed="schedule.conflict === 'wait'"
							@click="schedule.conflict = 'wait'"
						>
							<b>排队等待</b><small>最多等 15 分钟，仍未空闲则跳过</small>
						</button>
						<button
							class="radio-card"
							:aria-pressed="schedule.conflict === 'skip'"
							@click="schedule.conflict = 'skip'"
						>
							<b>直接跳过</b><small>本次不运行，记录原因</small>
						</button>
					</div>
					<p class="note">
						平台登录失效、需要人工验证、达到账号每日上限时，本次自动跳过并发通知。平台弹出验证后，该账号当天不再自动重试。
					</p>
				</fieldset>
				<div class="preview">
					<b>接下来 5 次运行</b>
					<ol v-if="nextRuns.length">
						<li v-for="time in nextRuns" :key="time">
							{{ when(time, now) }} ·
							{{
								schedule.accounts
									.map((id) => accounts[id]?.name)
									.filter(Boolean)
									.join('、')
							}}
						</li>
					</ol>
					<span v-else class="muted small">{{
						schedule.accounts.length ? '30 天内没有运行时间，请检查规则' : '先选择执行账号'
					}}</span>
				</div>
				<div v-if="scheduleRuns.length">
					<h3 class="drawer-section-title">最近运行</h3>
					<RunTimeline :runs="scheduleRuns" :now="now" :accounts="accounts" :schedules="schedules" />
				</div>
				<p v-if="error" role="alert" class="bad-text">{{ error }}</p>
			</div>
			<footer>
				<template v-if="!isNewSchedule">
					<button class="btn" @click="$emit('navigate', 'tasks', { new: '1', fromSchedule: schedule.id })">按此规则新建获客任务</button>
					<button v-if="confirmRemoval" class="btn danger" @click="$emit('removeSchedule', schedule.id)">
						确认删除
					</button>
					<button v-else class="btn danger" @click="confirmRemoval = true">删除</button>
					<button class="btn" :disabled="!live || busy" @click="$emit('runSchedule', schedule.id)">
						立即运行一次
					</button>
				</template>
				<div class="right">
					<button class="btn" @click="confirmRemoval ? (confirmRemoval = false) : $emit('close')">取消</button
					><button class="btn primary" :disabled="busy" @click="saveSchedule">保存</button>
				</div>
			</footer>
		</template>
	</aside>
</template>

<style scoped>
.new-task-scrim { background: rgba(2, 4, 10, .55); backdrop-filter: blur(4px); }
:global(html[data-theme='light']) .new-task-scrim { background: rgba(20, 30, 60, .25); }
.new-task-modal {
	width: min(1180px, 94vw);
	max-height: 92dvh;
	padding: 0;
	gap: 0;
	border: 1px solid var(--line-2);
	border-radius: 22px;
	overflow: hidden;
}
.new-task-modal::before { content: ''; height: 2px; flex: none; background: var(--grad); }
</style>
