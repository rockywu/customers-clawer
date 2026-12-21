<script setup lang="ts">
import Icon from './Icon.vue';
import { MODES, PLATFORMS, type Mode, type Platform } from './model';
defineProps<{ mode: Mode; platform?: Platform }>();
</script>

<template>
	<span class="entry-chip" :class="platform">
		<Icon :name="mode === 'keyword' ? 'search' : mode === 'peer' ? 'users' : 'live'" :size="12" />
		{{ platform ? PLATFORMS[platform] + ' · ' : '' }}{{ MODES[mode] }}
	</span>
</template>

<style scoped>
.entry-chip { display: inline-flex; align-items: center; gap: 4px; width: fit-content; max-width: 100%; border: 1px solid currentColor; border-radius: 6px; color: var(--accent-text); background: var(--accent-soft); padding: 2px 7px; font-size: 11.5px; white-space: nowrap; }
.entry-chip.kuaishou { color: var(--warn-text); background: var(--warn-soft); }
</style>
