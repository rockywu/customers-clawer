<script setup lang="ts">
import Avatar from './Avatar.vue';
import { RUN_STATES, when, type Account, type Schedule, type ScheduleRun } from './model';
import { scheduleRunMessage } from './taskDisplay';

defineProps<{
	runs: ScheduleRun[];
	now: Date;
	accounts: Record<string, Account>;
	schedules: Record<string, Schedule>;
}>();
</script>

<template>
	<div v-if="runs.length" class="timeline">
		<div v-for="run in runs" :key="`${run.schedule}/${run.account}/${run.at}`" class="tl">
			<span class="small"
				><b>{{ when(run.at, now) }}</b></span
			>
			<div style="display: flex; gap: 10px; align-items: center; min-width: 0">
				<Avatar v-if="accounts[run.account]" v-bind="accounts[run.account]" :size="28" />
				<div style="min-width: 0">
					<b>{{ schedules[run.schedule]?.name ?? '已删除的规则' }}</b>
					<span class="muted small"> · {{ accounts[run.account]?.name ?? '已移除的账号' }}</span>
					<p class="muted small ellipsis">{{ scheduleRunMessage(run.state, run.reason) }}</p>
				</div>
			</div>
			<span class="tag" :class="RUN_STATES[run.state][1]">{{ RUN_STATES[run.state][0] }}</span>
		</div>
	</div>
	<p v-else class="empty">暂无运行记录</p>
</template>
