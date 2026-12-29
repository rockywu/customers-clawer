<script setup lang="ts">
import { computed, onMounted, ref, toRaw } from 'vue';
import WorkspaceFeedback from './WorkspaceFeedback.vue';
import NewTaskForm from './NewTaskForm.vue';
import Avatar from './Avatar.vue';
import Icon from './Icon.vue';
import Popconfirm from './Popconfirm.vue';
import RunTimeline from './RunTimeline.vue';
import AccountDrawer from './AccountDrawer.vue';
import AccountLogin from './AccountLogin.vue';
import {
	MODES,
	WEEK,
	intervalLabel,
	midnight,
	occurrences,
	pickableAccount,
	when,
	type Account,
	type Draft,
	type SavedDraft,
	type Navigate,
	type Page,
	type Query,
	type Schedule,
	type ScheduleRule,
	type TaskFields,
	type WorkspaceData,
} from './model';

const props = defineProps<{
	page: Page;
	taskId?: string;
	query: Query;
	data: WorkspaceData;
	now: Date;
	accounts: Record<string, Account>;
	schedules: Record<string, Schedule>;
	draft?: SavedDraft;
	prefill?: Draft;
	live: boolean;
	sessionId?: string;
	busy: boolean;
}>();
const emit = defineEmits<{
	close: [];
	navigate: Parameters<Navigate>;
	patch: [Query];
	draft: [Draft];
	schedule: [Draft];
	consumePrefill: [];
	saveSchedule: [Schedule];
	removeSchedule: [string];
	start: [Draft];
	runSchedule: [string];
}>();
const account = computed(() => {
	const id = props.query.open ?? '';
	const item = Object.hasOwn(props.accounts, id) ? props.accounts[id] : undefined;
	return item && !item.removed ? item : undefined;
});
const fixing = computed(() => {
	const id = props.query.fix ?? '';
	const item = Object.hasOwn(props.accounts, id) ? props.accounts[id] : undefined;
	return item && !item.removed ? item : undefined;
});
const task = computed(() => props.data.tasks.find((item) => String(item.id) === props.taskId));
const taskAccount = computed(() => (task.value ? props.accounts[task.value.account] : undefined));
const preselected = props.accounts[props.query.acc ?? ''];
const availableAccounts = computed(() => props.data.accounts.filter((item) => !item.removed));
const defaultFields: TaskFields = {
	ai: { target: '', goal: '', keywords: '', forbidden: '', strict: false, send: false, rules: [] },
	platform: 'douyin',
	mode: 'keyword',
	source: '',
	target: 30,
	accounts: [],
};
const original = props.query.new ? task.value : undefined;
const restoredDraft = props.query.new === 'draft' && !original && !props.query.fromSchedule && !props.query.acc
	? props.draft : undefined;
function initialDraft(): Draft {
	let draft: Draft;
	if (original?.config && taskAccount.value) {
		const account = taskAccount.value;
		const { ai, channel, perVideo, requestedTarget } = original.config;
		draft = {
			platform: account.platform,
			mode: original.mode,
			source: original.source,
			searchTerms: original.searchTerms?.slice(),
			commentDays: original.commentDays,
			commentRegions: original.commentRegions?.slice(),
			target: requestedTarget ?? original.target,
			accounts: pickableAccount(account) ? [account.id] : [],
			channel,
			perVideo,
			ai: structuredClone(toRaw(ai ?? defaultFields.ai)),
		};
	} else if (props.query.fromSchedule && props.schedules[props.query.fromSchedule]) {
		const { platform, mode, source, searchTerms, commentDays, commentRegions, target, accounts, ai } = props.schedules[props.query.fromSchedule];
		draft = structuredClone({ platform, mode, source, searchTerms: toRaw(searchTerms), commentDays, commentRegions: toRaw(commentRegions), target, accounts: toRaw(accounts), channel: 'manual', perVideo: 1, ai: toRaw(ai ?? defaultFields.ai) });
	} else if (restoredDraft) {
		const { platform, mode, source, searchTerms, commentDays, commentRegions, target, accounts, channel, perVideo, ai } = restoredDraft;
		draft = structuredClone({ platform, mode, source, searchTerms: toRaw(searchTerms), commentDays, commentRegions: toRaw(commentRegions), target, accounts: toRaw(accounts), channel, perVideo, ai: toRaw(ai ?? defaultFields.ai) });
	} else {
		const selectedPlatform = preselected?.platform ?? 'douyin';
		const first = props.query.acc ? preselected : availableAccounts.value.find(account => account.platform === selectedPlatform && account.state === 'ok');
		draft = {
			...defaultFields, platform: selectedPlatform, mode: selectedPlatform === 'xhs' ? 'peer' : 'keyword', accounts: pickableAccount(first) ? [first.id] : [],
			channel: 'manual', perVideo: 1, ai: structuredClone(defaultFields.ai),
		};
	}
	draft.ai.send = false;
	if (draft.mode === 'live') draft.channel = 'manual';
	return draft;
}
const isNewTask = props.page === 'tasks' && !!props.query.new;
const taskDraft = isNewTask ? initialDraft() : undefined;
const entryPlatform = computed(() => props.query.pf === 'kuaishou' || props.query.pf === 'douyin' || (props.data.xhsPeer && props.query.pf === 'xhs') ? props.query.pf : undefined);
const entryMode = computed(() => Object.keys(MODES).find(key => key === props.query.way) as TaskFields['mode'] | undefined);
const isNewSchedule = props.page === 'schedules' && (props.query.new === '1' || props.query.edit === 'new');
const editId = props.query.edit ?? '';
const existing = !isNewSchedule && Object.hasOwn(props.schedules, editId) ? props.schedules[editId] : undefined;
const baseFields = structuredClone(defaultFields);
if (props.prefill && isNewSchedule) {
	const { platform, mode, source, searchTerms, commentDays, commentRegions, target, accounts } = props.prefill;
	Object.assign(baseFields, {
		ai: { ...structuredClone(toRaw(props.prefill.ai)), send: false },
		platform,
		mode,
		source,
		searchTerms: searchTerms?.slice(),
		commentDays,
		commentRegions: commentRegions?.slice(),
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
				waitMinutes: 15,
			},
);
schedule.value.waitMinutes ??= 15;
if (isNewSchedule && props.prefill) emit('consumePrefill');
const scheduleFields: Draft = { ...structuredClone(toRaw(schedule.value)), ai: structuredClone(toRaw(schedule.value.ai ?? defaultFields.ai)), channel: 'manual', perVideo: 1 };
const ruleTypes: [ScheduleRule['type'], string][] = [
	['once', '仅一次'],
	['daily', '每天'],
	['weekly', '每周'],
	['interval', '按间隔'],
];
const newTime = ref('12:00');
const error = ref('');
const nextRuns = computed(() =>
	occurrences(schedule.value.rule, +props.now, midnight(props.now, 30)).slice(0, 5),
);
const scheduleRuns = computed(() => props.data.runs.filter((item) => item.schedule === schedule.value.id).sort((left, right) => right.at - left.at).slice(0, 5));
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
function saveSchedule(fields: TaskFields) {
	const current = schedule.value;
	error.value = '';
	if (!current.name.trim()) {
		error.value = '请填写名称。';
		return;
	}
	if (!fields.accounts.length) {
		error.value = '请至少选择一个执行账号。';
		return;
	}
	if (!nextRuns.value.length) {
		error.value = '请检查运行时间。';
		return;
	}
	emit('saveSchedule', { ...structuredClone(toRaw(current)), ...fields, ai: structuredClone(toRaw(fields.ai)), name: current.name.trim() });
}
const dialog = ref<HTMLElement>();
onMounted(() => dialog.value?.focus({ preventScroll: true }));
function keyboard(event: KeyboardEvent) {
	if (event.key === 'Escape') {
		event.preventDefault();
		emit('close');
	}
	if (event.key !== 'Tab') return;
	const items = Array.from(dialog.value?.querySelectorAll<HTMLElement>(
		'button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), a[href], summary, [tabindex="0"]',
	) ?? []).filter(item => item.getClientRects().length > 0);
	if (!items?.length) return;
	const first = items[0];
	const last = items[items.length - 1];
	if (event.shiftKey && (document.activeElement === first || !items.includes(document.activeElement as HTMLElement))) {
		event.preventDefault();
		last.focus();
	} else if (!event.shiftKey && document.activeElement === last) {
		event.preventDefault();
		first.focus();
	}
}
</script>

<template>
	<div class="scrim" :class="{ 'new-task-scrim': isNewTask || page === 'schedules' }" aria-hidden="true" @mousedown.prevent @click="$emit('close')"></div>
	<div
		v-if="page === 'accounts' && (query.add === '1' || fixing)"
		ref="dialog"
		class="modal account-modal"
		role="dialog"
		aria-modal="true"
		aria-labelledby="dialog-title"
		tabindex="-1"
		@keydown="keyboard"
	>
		<AccountLogin :account="query.add === '1' ? undefined : fixing" @close="$emit('close')" />
	</div>

	<aside
		v-else
		ref="dialog"
		:class="isNewTask ? 'modal new-task-modal' : page === 'accounts' ? 'drawer account-drawer' : 'drawer schedule-drawer'"
		role="dialog"
		aria-modal="true"
		:aria-labelledby="page === 'accounts' ? undefined : 'dialog-title'"
		:aria-label="page === 'accounts' ? '账号详情' : undefined"
		tabindex="-1"
		@keydown="keyboard"
	>
		<AccountDrawer v-if="page === 'accounts' && account" :account="account" @close="$emit('close')" />

		<NewTaskForm v-else-if="taskDraft" :initial="taskDraft" :accounts="availableAccounts" :clone-id="original?.id"
			:restoring-draft="!!restoredDraft"
			:clone-send="original?.config?.ai?.send" :session-id="sessionId" :live="live" :busy="busy"
			:entry-platform="entryPlatform" :entry-mode="entryMode"
			@entry="$emit('patch', { pf: $event[0], way: $event[1] })"
			@close="$emit('close')" @start="$emit('start', $event)" @draft="$emit('draft', $event)"
			@schedule="$emit('schedule', $event)">
			<template #feedback><WorkspaceFeedback /></template>
		</NewTaskForm>

		<NewTaskForm v-else :initial="scheduleFields" :accounts="availableAccounts"
			:schedule-title="isNewSchedule ? '新建定时任务' : '编辑定时任务'"
			:session-id="sessionId" :live="live" :busy="busy" :validation-error="error"
			@close="$emit('close')" @save-schedule="saveSchedule">
			<template #feedback><WorkspaceFeedback /></template>
			<template #header>
				<span class="small muted">启用</span>
				<button
					class="switch"
					role="switch"
					aria-label="启用"
					:aria-checked="schedule.enabled"
					@click="schedule.enabled = !schedule.enabled"
				></button>
			</template>
			<template #name>
				<label class="f"
					>名称<input v-model="schedule.name" class="input" placeholder="例如：早间关键词找客" maxlength="80"
				/></label>
			</template>
			<template #rules="{ selected }">
				<fieldset class="schedule-section">
					<legend><span class="icon-label"><Icon name="clock" :size="15" />什么时候运行</span></legend>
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
						<button type="button" style="width: auto; padding-inline: 9px"
							:aria-pressed="schedule.rule.weekdays.slice().sort().join() === '1,2,3,4,5'"
							@click="schedule.rule.weekdays = [1, 2, 3, 4, 5]">工作日</button>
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
				<fieldset class="schedule-section">
					<legend><span class="icon-label"><Icon name="alert" :size="15" />遇到情况时</span></legend>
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
							<option v-for="minutes in [10, 15, 30, 60, 120]" :key="minutes" :value="minutes">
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
							<b>排队等待</b><small>最多等 {{ schedule.waitMinutes }} 分钟，仍未空闲则跳过</small>
						</button>
						<button
							class="radio-card"
							:aria-pressed="schedule.conflict === 'skip'"
							@click="schedule.conflict = 'skip'"
						>
							<b>直接跳过</b><small>本次不运行，记录原因</small>
						</button>
					</div>
					<label v-if="schedule.conflict === 'wait'" class="f">
						账号或窗口忙时等待
						<select v-model.number="schedule.waitMinutes" class="input" style="max-width: 260px">
							<option :value="15">15 分钟（受补跑宽限限制）</option>
							<option :value="30">30 分钟（已入队的最近一轮）</option>
						</select>
					</label>
					<p class="note">
						平台登录失效、需要人工验证、达到账号每日上限时，本次自动跳过并发通知。平台弹出验证后，该账号当天不再自动重试。
					</p>
				</fieldset>
				<div class="schedule-section preview">
					<b class="icon-label"><Icon name="clock" :size="15" />接下来 5 次运行</b>
					<ol v-if="selected.length && nextRuns.length">
						<li v-for="time in nextRuns" :key="time">
							{{ when(time, now) }} ·
							{{
								selected
									.map((id) => accounts[id]?.name)
									.filter(Boolean)
									.join('、')
							}}
						</li>
					</ol>
					<span v-else class="muted small">{{
						selected.length ? '30 天内没有运行时间，请检查规则' : '先选择执行账号'
					}}</span>
				</div>
				<div v-if="scheduleRuns.length">
					<h3 class="drawer-section-title">最近运行</h3>
					<RunTimeline :runs="scheduleRuns" :now="now" :accounts="accounts" :schedules="schedules" />
				</div>
			</template>
			<template #actions>
				<template v-if="!isNewSchedule">
					<Popconfirm label="删除" :question="`确定删除定时任务「${existing?.name}」吗？`"
						confirm-label="确认删除" cancel-label="取消删除" placement="top-start" :disabled="busy || !existing"
						@confirm="$emit('removeSchedule', schedule.id)">删除后将不再按此规则自动运行。</Popconfirm>
					<button v-if="existing?.ai && existing.source" class="btn sm schedule-run" :disabled="!live || busy" @click="$emit('runSchedule', schedule.id)">
						<Icon name="play" :size="14" /> 立即运行一次
					</button>
					<button class="btn sm" @click="$emit('navigate', 'tasks', { new: '1', fromSchedule: schedule.id })">按此规则新建获客任务</button>
				</template>
				<span class="schedule-footer-spacer"></span>
			</template>
		</NewTaskForm>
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
.schedule-drawer { width: min(760px, 94vw); }
.schedule-drawer :deep(.schedule-head h2) { font-size: 18px; }
.schedule-section { margin: 0 0 16px; }
.schedule-section .icon-label > svg { color: var(--accent-text); }
.schedule-run { display: inline-flex; align-items: center; gap: 5px; }
.schedule-footer-spacer { flex: 1; }
</style>
