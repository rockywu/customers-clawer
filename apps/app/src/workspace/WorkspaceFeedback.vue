<script setup lang="ts">
import Icon from './Icon.vue';
import { useWorkspace } from './useWorkspace';

const { actionError, notice, refreshError, refreshing, refreshStalled, refresh } = useWorkspace();
</script>

<template>
	<div v-if="actionError || refreshError || notice" class="workspace-feedback">
		<div v-if="actionError || refreshError" class="workspace-error">
			<Icon name="alert" :size="16" />
			<div role="status">
				<p v-if="actionError">{{ actionError }}</p>
				<p v-if="refreshError">{{ refreshError }}</p>
			</div>
			<button v-if="!refreshStalled" type="button" class="btn sm" :disabled="refreshing" @click="refresh">{{ refreshing ? '正在刷新…' : '重试刷新' }}</button>
		</div>
		<p v-if="notice" class="muted small" role="status">{{ notice }}</p>
	</div>
</template>
