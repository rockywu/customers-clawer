<script setup lang="ts">
import Avatar from './Avatar.vue';
import Icon from './Icon.vue';
import { taskStage } from './taskDisplay';
import TaskState from './TaskState.vue';
import TaskEntry from './TaskEntry.vue';
import { progress, type Account, type Task } from './model';

defineProps<{ task: Task; account?: Account; href: string }>();
</script>

<template>
	<a class="row task-compact" :href="href">
		<Avatar :name="account?.name ?? '已移除的账号'" :platform="account?.platform" />
		<div class="main-col">
			<div style="display: flex; gap: 8px; align-items: center">
				<b class="ellipsis">{{ account?.name ?? '已移除的账号' }}</b><TaskState :task="task" />
				<span v-if="task.schedule" class="tag accent"><Icon name="clock" :size="12" />定时</span>
			</div>
			<div class="muted small ellipsis"><TaskEntry :mode="task.mode" :platform="account?.platform" /> {{ task.searchTerms?.join('、') || task.source }} · {{ taskStage(task) }}</div>
			<div class="bar" style="margin-top: 6px"><i :style="{ width: progress(task) }"></i></div>
		</div>
		<div style="text-align: right; min-width: 90px">
			<b>{{ task.saved }}</b
			><span class="muted"> / {{ task.target }} 人</span>
			<p class="faint small">已读 {{ task.reads }} 条</p>
		</div>
	</a>
</template>

<style scoped>
.task-compact { color: inherit; text-decoration: none; }
</style>
