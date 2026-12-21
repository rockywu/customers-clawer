<script setup lang="ts">
import { computed } from 'vue';
import Avatar from '../Avatar.vue';
import { MODES, PLATFORMS, TASK_STATES, progress, when } from '../model';
import { useWorkspace } from '../useWorkspace';

const { accounts, clock, data, patch, query, schedules } = useWorkspace();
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
</script>

<template>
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
