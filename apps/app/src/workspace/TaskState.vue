<script setup lang="ts">
import { TASK_STATES, type Task } from './model';
defineProps<{ task: Task }>();
</script>

<template>
	<span class="tag task-state" :class="TASK_STATES[task.state][1]">
		<i v-if="task.state === 'running'" aria-hidden="true"></i>{{ TASK_STATES[task.state][0] }}
	</span>
</template>

<style scoped>
.task-state i { width: 6px; height: 6px; border-radius: 50%; background: currentColor; animation: task-pulse 1.4s ease-in-out infinite alternate; }
.task-state.run { color: var(--accent-text); background: var(--accent-soft); border-color: color-mix(in srgb, var(--accent) 35%, var(--line)); }
@keyframes task-pulse { from { opacity: .45; } to { opacity: 1; box-shadow: 0 0 7px currentColor; } }
@media (prefers-reduced-motion: reduce) { .task-state i { animation: none; } }
</style>
