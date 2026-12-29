<script setup lang="ts">
import { computed } from 'vue';
import Avatar from '../Avatar.vue';
import Icon from '../Icon.vue';
import TaskEntry from '../TaskEntry.vue';
import TaskState from '../TaskState.vue';
import { PLATFORMS, modeOptions, type Platform, type Task, TASK_STATES, progress, taskHref } from '../model';
import { taskAfter, taskScreening, taskTitle, taskWhen } from '../taskDisplay';
import { useWorkspace } from '../useWorkspace';

const { accounts, historyPlatforms, clock, data, patch, query, savedDraft, schedules } = useWorkspace();
const taskFilters = computed(() => {
	const states = ['running', 'queued', 'done', 'insufficient', 'failed', 'stopped'] as const;
	return states.filter(state => state !== 'queued' || data.tasks.some(task => task.state === state));
});
const entries = computed(() => Object.entries(historyPlatforms.value).flatMap(([platform, name]) =>
	Object.entries(modeOptions(platform as Platform)).map(([mode, label]) => ({ key: `${platform}/${mode}`, label: `${name} · ${label}` })),
));
const filters = computed(() => ({ state: query.value.state, account: query.value.account, entry: query.value.entry }));
const filteredTasks = computed(() => data.tasks.filter(task =>
	(!filters.value.state || filters.value.state === 'all' || task.state === filters.value.state) &&
	(!filters.value.account || task.account === filters.value.account) &&
	(!filters.value.entry || `${accounts.value[task.account]?.platform}/${task.mode}` === filters.value.entry),
).sort((first, second) => second.created - first.created || second.id - first.id));

function sourceLabel(task: Task) {
	const search = task.searchProgress;
	if (search && task.state === 'running' && !search.ended) {
		return `第 ${search.round} 轮 · ${(search.order?.indexOf(search.index) ?? search.index) + 1}/${search.terms.length} · ${search.terms[search.index].term}`;
	}
	const terms = task.searchTerms;
	return terms && terms.length > 1 ? `${terms[0]} 等 ${terms.length} 词` : task.source || '未记录来源';
}

function openRow(event: MouseEvent, id: number) {
	if (!(event.target as HTMLElement).closest('a') && !window.getSelection()?.toString()) {
		location.hash = taskHref(id, filters.value);
	}
}
</script>

<template>
	<div class="toolbar tasks-toolbar">
		<div class="seg" role="group" aria-label="任务状态">
			<button :aria-pressed="!query.state || query.state === 'all'" @click="patch({ state: '' })">全部</button>
			<button v-for="state in taskFilters" :key="state" :aria-pressed="query.state === state" @click="patch({ state })">
				{{ TASK_STATES[state][0] }}
			</button>
		</div>
		<select class="input select-inline" :value="query.account ?? ''" aria-label="按账号筛选"
			@change="patch({ account: ($event.target as HTMLSelectElement).value })">
			<option value="">全部账号</option>
			<option v-for="account in data.accounts" :key="account.id" :value="account.id">
				{{ PLATFORMS[account.platform] }} · {{ account.name }}
			</option>
		</select>
		<select class="input select-inline" :value="query.entry ?? ''" aria-label="按找客方式筛选"
			@change="patch({ entry: ($event.target as HTMLSelectElement).value })">
			<option value="">全部找客方式</option>
			<option v-for="entry in entries" :key="entry.key" :value="entry.key">{{ entry.label }}</option>
		</select>
		<div class="right">
			<button v-if="savedDraft" class="btn sm" @click="patch({ new: 'draft' })">继续草稿</button>
			<button class="btn primary sm" @click="patch({ new: '1' })"><Icon name="plus" :size="15" />新建获客任务</button>
		</div>
	</div>
	<section class="card table-scroll">
		<table class="task-table">
			<colgroup><col style="width: 6%" /><col style="width: 15%" /><col style="width: 17%" /><col style="width: 24%" /><col style="width: 12%" /><col style="width: 15%" /><col style="width: 11%" /></colgroup>
			<thead>
				<tr><th>编号</th><th>账号 · 状态</th><th>找客方式与来源</th><th>想找的客户</th><th>进度</th><th>找到客户后</th><th>开始时间</th></tr>
			</thead>
			<tbody>
				<tr v-for="task in filteredTasks" :key="task.id" @click="openRow($event, task.id)">
					<td><a class="task-number" :href="taskHref(task.id, filters)" :aria-label="`打开任务 #${task.id}`">#{{ task.id }}</a></td>
					<td>
						<div class="task-account">
							<Avatar :name="accounts[task.account]?.name ?? '已移除的账号'" :size="28" />
							<div>
								<b class="ellipsis" :title="accounts[task.account]?.name">{{ accounts[task.account]?.name ?? '已移除的账号' }}</b>
								<TaskState :task="task" />
							</div>
						</div>
					</td>
					<td>
						<div class="task-source">
							<TaskEntry :mode="task.mode" :platform="accounts[task.account]?.platform" />
							<span class="muted small ellipsis" :title="task.searchTerms?.join('、') || task.source">{{ sourceLabel(task) }}</span>
							<span v-if="task.schedule" class="tag schedule-chip" :title="schedules[task.schedule]?.name">
								<Icon name="clock" :size="11" /><span class="ellipsis">定时 · {{ schedules[task.schedule]?.name ?? '已删除的规则' }}</span>
							</span>
						</div>
					</td>
					<td>
						<b class="ellipsis" :title="taskTitle(task)">{{ taskTitle(task).split(/[。！？!?\r\n]/)[0] || taskTitle(task) }}</b>
						<span class="muted small">{{ taskScreening(task) }}</span>
					</td>
					<td>
						<span class="task-mono"><b>{{ task.saved }}</b> / {{ task.target }} 人</span>
						<div class="bar task-bar" aria-hidden="true"><i :style="{ width: progress(task) }"></i></div>
						<span class="muted small">已读 {{ task.reads }} 条</span>
					</td>
					<td class="small" :class="task.config?.ai?.send && task.config.channel !== 'manual' && task.mode !== 'live' ? 'warn-text' : 'muted'">{{ taskAfter(task) }}</td>
					<td class="small muted task-mono task-time">{{ taskWhen(task.created, clock) }}</td>
				</tr>
				<tr v-if="!filteredTasks.length"><td colspan="7" class="empty">没有符合条件的任务</td></tr>
			</tbody>
		</table>
	</section>
</template>

<style scoped>
.task-table { table-layout: fixed; min-width: 865px; }
.task-table th { background: transparent; }
.task-table td { padding-block: 16px; height: 86px; }
.task-table td:first-child, .task-table th:first-child { padding-inline-start: 20px; }
.task-table td.empty { cursor: default; }
.task-table tbody tr:focus-within { background: var(--panel-2); }
.task-number, .task-mono { font-variant-numeric: tabular-nums; }
.task-number { color: var(--muted); font: 600 12px var(--mono); }
.task-number:hover { color: var(--accent-text); }
.task-time { white-space: nowrap; }
.task-account { display: flex; align-items: center; gap: 9px; }
.task-account > div, .task-source > * { min-width: 0; }
.task-source { display: grid; grid-template-columns: minmax(0, 1fr); gap: 4px; justify-items: start; }
.task-source > .ellipsis { max-width: 100%; }
.task-table b.ellipsis { display: block; }
.task-bar { margin-block: 5px 3px; }
.task-bar i { background: var(--grad); }
.schedule-chip { max-width: 100%; padding: 1px 7px; font-size: 11px; }
</style>
