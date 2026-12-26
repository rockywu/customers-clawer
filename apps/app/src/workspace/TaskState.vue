<script setup lang="ts">
import { TASK_STATES, type Task } from './model';
const props = defineProps<{ task: Task }>();
function label() {
	const task = props.task;
	if (task.state === 'running') {
		if (task.stage === '正在停止') return '停止待确认';
		if (task.aiWait) return '等待处理 AI';
		if (/^请在 Chrome .*(安全验证|确认设备|扫码登录)/.test(task.stage)) return '等待本人验证';
		if (/^正在(重新领取脚本|重新核验搜索列表)/.test(task.stage)) return '恢复中';
		return TASK_STATES.running[0];
	}
	if (task.exitSync === 'pending') return '停止待确认';
	if (task.exitSync === 'cancelled') return '已取消';
	if (task.state === 'failed' && task.resumable) return '已中断，可继续';
	return TASK_STATES[task.state][0];
}
</script>

<template>
	<span class="tag task-state" :class="TASK_STATES[task.state][1]">
		<i v-if="task.state === 'running'" aria-hidden="true"></i>{{ label() }}
	</span>
</template>

<style scoped>
.task-state i { width: 6px; height: 6px; border-radius: 50%; background: currentColor; animation: task-pulse 1.4s ease-in-out infinite alternate; }
.task-state.run { color: var(--accent-text); background: var(--accent-soft); border-color: color-mix(in srgb, var(--accent) 35%, var(--line)); }
@keyframes task-pulse { from { opacity: .45; } to { opacity: 1; box-shadow: 0 0 7px currentColor; } }
@media (prefers-reduced-motion: reduce) { .task-state i { animation: none; } }
</style>
