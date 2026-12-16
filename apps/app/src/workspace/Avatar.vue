<script setup lang="ts">
import { COLORS, type Platform } from './model';

defineOptions({ inheritAttrs: false });

withDefaults(defineProps<{ name: string; color?: number; size?: number; platform?: Platform }>(), {
	color: 0,
	size: 36,
});
</script>

<template>
	<span
		class="avatar"
		:style="{
			background: COLORS[color % COLORS.length],
			width: size + 'px',
			height: size + 'px',
			fontSize: size * 0.38 + 'px',
		}"
		aria-hidden="true"
	>
		{{ [...name][0] }}
		<span v-if="platform" class="pf" :class="platform">{{ platform === 'douyin' ? '抖' : '快' }}</span>
	</span>
</template>
