<script setup lang="ts">
import { HIGH_LEAD_SCORE } from './leadDisplay';
defineProps<{ score: number; large?: boolean }>();
</script>

<template>
	<span class="lead-score" :class="{ high: score >= HIGH_LEAD_SCORE, large }" :title="`匹配 ${score} 分`">
		<svg viewBox="0 0 44 44" aria-hidden="true">
			<circle cx="22" cy="22" r="19" />
			<circle cx="22" cy="22" r="19" pathLength="100" :stroke-dasharray="`${Math.max(0, Math.min(100, score))} 100`" />
		</svg>
		<b>{{ score }}</b>
	</span>
</template>

<style scoped>
.lead-score { position: relative; display: inline-grid; place-items: center; width: 39px; height: 39px; color: var(--accent-text); font: 700 13px var(--mono); }
.lead-score.high { color: var(--ok-text); }
.lead-score.large { width: 70px; height: 70px; font-size: 23px; }
svg { position: absolute; inset: 0; width: 100%; transform: rotate(-90deg); fill: none; stroke: currentColor; stroke-width: 2.5; }
circle:first-child { opacity: .2; }
circle:last-child { stroke-linecap: round; }
</style>
