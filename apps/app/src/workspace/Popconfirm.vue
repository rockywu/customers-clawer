<script setup lang="ts">
import { ref, useId, watch, watchPostEffect } from 'vue';
import Icon from './Icon.vue';

const props = defineProps<{
	label: string;
	question: string;
	confirmLabel: string;
	cancelLabel?: string;
	disabled: boolean;
	placement: 'top-start' | 'bottom-end';
}>();
const emit = defineEmits<{ confirm: [] }>();
const id = useId();
const open = ref(false);
const root = ref<HTMLElement>();
const trigger = ref<HTMLButtonElement>();
const cancel = ref<HTMLButtonElement>();

function dismiss() {
	open.value = false;
	trigger.value?.focus({ preventScroll: true });
}
function escape(event: KeyboardEvent) {
	if (event.key !== 'Escape') return;
	event.preventDefault();
	event.stopPropagation();
	dismiss();
}
function confirm() {
	if (!open.value || props.disabled) return;
	dismiss();
	emit('confirm');
}
function closeOutside(event: Event) {
	if (root.value && !root.value.contains(event.target as Node)) open.value = false;
}
watch(() => props.disabled, disabled => {
	if (disabled) open.value = false;
});
watchPostEffect(onCleanup => {
	if (!open.value) return;
	cancel.value?.focus({ preventScroll: true });
	document.addEventListener('keydown', escape, true);
	document.addEventListener('pointerdown', closeOutside, true);
	document.addEventListener('focusin', closeOutside, true);
	onCleanup(() => {
		document.removeEventListener('keydown', escape, true);
		document.removeEventListener('pointerdown', closeOutside, true);
		document.removeEventListener('focusin', closeOutside, true);
	});
});
</script>

<template>
	<div ref="root" class="popconfirm" :class="placement">
		<button ref="trigger" type="button" class="btn sm danger" :disabled="disabled"
			aria-haspopup="dialog" :aria-expanded="open" :aria-controls="open ? id : undefined"
			@click="open = !open">{{ label }}</button>
		<div v-if="open" :id="id" class="bubble" role="alertdialog" :aria-labelledby="id + '-title'"
			:aria-describedby="$slots.default ? id + '-description' : undefined">
			<Icon name="alert" :size="17" />
			<div>
				<strong :id="id + '-title'">{{ question }}</strong>
				<p v-if="$slots.default" :id="id + '-description'" class="muted small"><slot /></p>
			</div>
			<!-- WebKit 可在 click 前把焦点交给外层可聚焦的主区域或抽屉，触发提前关闭。 -->
			<div class="actions" @mousedown.prevent>
				<button ref="cancel" type="button" class="btn sm" @click="dismiss">{{ cancelLabel ?? '取消' }}</button>
				<button type="button" class="btn sm danger" :disabled="disabled" @click="confirm">{{ confirmLabel }}</button>
			</div>
		</div>
	</div>
</template>

<style scoped>
.popconfirm { position: relative; flex: none; }
.bubble {
	position: absolute;
	z-index: 4;
	display: grid;
	grid-template-columns: auto minmax(0, 1fr);
	gap: 12px 8px;
	width: 276px;
	padding: 14px;
	border: 1px solid var(--line-2);
	border-radius: 12px;
	background: var(--panel-solid);
	box-shadow: var(--shadow);
	font-size: 14px;
	line-height: 1.5;
	overflow-wrap: anywhere;
}
.bubble::before {
	content: '';
	position: absolute;
	width: 10px;
	height: 10px;
	background: inherit;
	border-top: inherit;
	border-left: inherit;
	transform: rotate(45deg);
}
.top-start .bubble { bottom: calc(100% + 10px); left: 0; }
.top-start .bubble::before { bottom: -6px; left: 20px; transform: rotate(225deg); }
.bottom-end .bubble { top: calc(100% + 10px); right: 0; }
.bottom-end .bubble::before { top: -6px; right: 30px; }
.bubble > svg { color: var(--warn-text); margin-top: 2px; }
.bubble p { margin-top: 4px; }
.bubble strong { display: block; max-height: 30vh; overflow: auto; }
.actions { grid-column: 1 / -1; display: flex; justify-content: flex-end; gap: 8px; }
.actions .danger { background: var(--bad-soft); border-color: color-mix(in srgb, var(--bad) 40%, var(--line)); font-weight: 600; }
.actions .danger:hover { border-color: var(--bad); }
</style>
