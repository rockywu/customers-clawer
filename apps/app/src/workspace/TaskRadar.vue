<script setup lang="ts">
import { computed } from 'vue';
import type { Lead } from './model';

const props = defineProps<{ leads: Lead[]; scanning: boolean; minimum?: number }>();
const dots = computed(() => props.leads.map((lead, index) => {
	const score = lead.detail?.fit;
	const angle = index * Math.PI * (3 - Math.sqrt(5));
	const distance = score ? 20 + (100 - score.total) * .9 : 18 + Math.sqrt((index + .5) / props.leads.length) * 134;
	return {
		id: lead.id,
		x: 160 + distance * Math.cos(angle),
		y: 160 + distance * Math.sin(angle),
		below: !!score && score.total < (score.minimum ?? props.minimum ?? 0),
	};
}));
</script>

<template>
	<div class="radar-body">
		<div class="radar" role="img" :aria-label="`线索雷达，${leads.length} 位`">
			<div v-if="scanning" class="radar-sweep" aria-hidden="true"></div>
			<svg viewBox="0 0 320 320" aria-hidden="true">
				<g class="radar-grid">
					<circle v-for="radius in [40, 80, 120, 159]" :key="radius" cx="160" cy="160" :r="radius" />
					<path v-for="angle in [0, 45, 90, 135]" :key="angle" d="M1 160h318" :transform="`rotate(${angle} 160 160)`" />
				</g>
				<circle class="center" cx="160" cy="160" r="2.5" />
				<g v-for="dot in dots" :key="dot.id" class="radar-point" :class="{ below: dot.below }">
					<circle class="echo" :cx="dot.x" :cy="dot.y" r="8" />
					<circle :cx="dot.x" :cy="dot.y" r="3.2" />
				</g>
			</svg>
		</div>
		<p v-if="!leads.length" class="muted">还没有找到客户</p>
		<div v-else class="radar-legend small muted"><span><i></i>入选</span><span><i class="below"></i>未达门槛</span></div>
	</div>
</template>

<style scoped>
.radar-body { display: grid; justify-items: center; padding: 20px; gap: 16px; }
.radar { position: relative; width: 100%; max-width: 420px; aspect-ratio: 1; border-radius: 50%; overflow: hidden; }
.radar svg { position: relative; display: block; width: 100%; height: 100%; }
.radar-grid { fill: none; stroke: color-mix(in srgb, var(--accent) 30%, transparent); stroke-width: .75; }
.center { fill: var(--accent); }
.radar-sweep { position: absolute; inset: 0; background: conic-gradient(transparent 80%, rgba(var(--accent-rgb), .26) 99.8%, var(--accent)); animation: radar-scan 5s linear infinite; }
.radar-point, .radar-legend i { color: var(--ok); }
.radar-point.below, .radar-legend .below { color: var(--warn); }
.radar-point circle { fill: currentColor; }
.radar-point .echo { opacity: .45; fill: none; stroke: currentColor; }
.radar-legend { display: flex; gap: 16px; }
.radar-legend i { display: inline-block; width: 8px; height: 8px; margin-right: 6px; border-radius: 50%; background: currentColor; }
@keyframes radar-scan { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .radar-sweep { animation: none; } }
</style>
