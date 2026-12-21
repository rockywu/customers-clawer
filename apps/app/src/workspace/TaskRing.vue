<script setup lang="ts">
defineProps<{ percent: number; label: string }>();
</script>

<template>
	<div class="task-ring" aria-hidden="true">
		<svg viewBox="0 0 100 100">
			<circle class="track" cx="50" cy="50" r="44" />
			<circle v-if="percent > 0" class="fill" cx="50" cy="50" r="44" pathLength="100"
				:stroke-dasharray="`${Math.min(100, percent)} 100`" transform="rotate(-90 50 50)" />
		</svg>
		<strong>{{ label }}</strong>
	</div>
</template>

<style scoped>
.task-ring { position: relative; display: grid; place-items: center; flex: none; width: var(--ring-size, 44px); aspect-ratio: 1; color: var(--text); }
svg { position: absolute; inset: 0; width: 100%; height: 100%; fill: none; stroke-width: 8; }
.track { stroke: var(--line-2); }
.fill { stroke: var(--ring-tone, var(--accent)); stroke-linecap: round; }
strong { position: relative; font: 700 var(--ring-font, 13px) var(--mono); }
</style>
