<script setup lang="ts">
import Avatar from './Avatar.vue';
import Icon from './Icon.vue';
import { MODES, TASK_STATES, progress, type Account, type Task } from './model';

defineProps<{ task: Task; account: Account }>();
defineEmits<{ open: [] }>();
</script>

<template>
	<div
		class="row"
		tabindex="0"
		role="button"
		@click="$emit('open')"
		@keydown.enter.self.prevent="$emit('open')"
		@keydown.space.self.prevent="$emit('open')"
	>
		<Avatar v-bind="account" />
		<div class="main-col">
			<div style="display: flex; gap: 8px; align-items: center">
				<b class="ellipsis">{{ account.name }}</b
				><span class="tag" :class="TASK_STATES[task.state][1]">{{ TASK_STATES[task.state][0] }}</span>
				<span v-if="task.schedule" class="tag accent"><Icon name="clock" :size="12" />定时</span>
			</div>
			<p class="muted small ellipsis">{{ MODES[task.mode] }} · {{ task.source }} · {{ task.stage }}</p>
			<div class="bar" style="margin-top: 6px"><i :style="{ width: progress(task) }"></i></div>
		</div>
		<div style="text-align: right; min-width: 90px">
			<b>{{ task.saved }}</b
			><span class="muted"> / {{ task.target }} 人</span>
			<p class="faint small">已读 {{ task.reads }} 条</p>
		</div>
	</div>
</template>
