<script setup lang="ts">
import { computed } from 'vue';
import type { Platform } from './model';

defineOptions({ inheritAttrs: false });

const props = withDefaults(defineProps<{ name: string; size?: number; platform?: Platform }>(), {
	size: 36,
});
const hue = computed(() => [...props.name].reduce((value, char) => (value * 31 + (char.codePointAt(0) ?? 0)) % 360, 0));
</script>

<template>
	<span
		class="avatar"
		:style="{
			'--avatar-hue': hue,
			width: size + 'px',
			height: size + 'px',
			borderRadius: Math.round(size * 0.31) + 'px',
			fontSize: size * 0.38 + 'px',
		}"
		aria-hidden="true"
	>
		{{ [...name][0] }}
		<span v-if="platform" class="pf" :class="platform">{{ platform === 'douyin' ? '抖' : platform === 'xhs' ? '红' : '快' }}</span>
	</span>
</template>
