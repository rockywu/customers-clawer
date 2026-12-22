<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { invoke } from '@tauri-apps/api/core';
import Icon from './Icon.vue';
import { aiTimeLeft, aiWaitMessage } from './workspaceError';
import { MODES, PLATFORMS, type Mode, type Platform } from './model';

interface Run {
	id: number;
	name: string | null;
	platform: Platform;
	mode: Mode;
	stage: string;
	reads: number;
	saved: number;
	target: number;
	aiWait: {code: string; expiresAt: number} | null;
	focusFailed: boolean;
	streaming: boolean;
}
const tasks = ref<Run[]>([]);
const selected = ref(0);
const folded = ref(false);
const grid = ref(false);
const loading = ref(true);
const error = ref('');
const frames = ref<Record<number, string>>({});
const current = computed(() => tasks.value.find(t => t.id === selected.value) ?? tasks.value[0]);
const multi = computed(() => tasks.value.length > 1);
const mode = computed(() => folded.value ? 'fold' : !multi.value ? 'single' : grid.value ? 'grid' : 'tabs');
const shown = computed(() => folded.value || !current.value ? [] : grid.value ? tasks.value : [current.value]);
const title = computed(() => {
	if (!current.value) return '任务画面';
	if (!multi.value || (!grid.value && !folded.value)) return label(current.value);
	const count = tasks.value.filter(t => attention(t)).length;
	return tasks.value.length + ' 个任务运行中' + (count ? ' · ' + count + ' 个需要处理' : '');
});
function label(t: Run) {
	return '#' + t.id + ' · ' + PLATFORMS[t.platform] + MODES[t.mode].replace('找客', '') + (t.name ? ' · ' + t.name : '');
}
function attention(t: Run) {
	return t.aiWait ? 'AI 需要处理' : /手动完成.*验证|请.*验证|等待人工验证|扫码登录|确认设备/.test(t.stage) ? '待验证' : '';
}
function select(id: number) {
	selected.value = id;
	grid.value = false;
	folded.value = false;
}
let sessionId = '';
let disposed = false;
let timer: ReturnType<typeof setTimeout>;
let clearError: ReturnType<typeof setTimeout>;
function warn(text: string) {
	error.value = text;
	clearTimeout(clearError);
	clearError = setTimeout(() => { error.value = ''; }, 3500);
}
async function control(action: string, id?: number) {
	try {
		await invoke('preview_window', { sessionId, action, id });
	} catch {
		warn(action === 'focus' ? '暂时无法切换到任务浏览器' : '窗口操作失败，请重试');
	}
}
function open(t: Run) {
	if (grid.value) return select(t.id);
	void control(t.aiWait ? 'detail' : 'focus', t.id);
}
watch(mode, next => {
	if (next === 'fold') frames.value = {};
	void control(next);
});
async function poll() {
	try {
		const response = await invoke<{ tasks: Run[]; select: number }>('preview_read', { sessionId });
		if (disposed) return;
		const next = response.tasks.sort((a, b) => b.id - a.id);
		const fresh = next.find(t => attention(t) && !tasks.value.some(old => old.id === t.id && attention(old) === attention(t)));
		tasks.value = next;
		if (!multi.value) grid.value = false;
		if (next.some(t => t.id === response.select)) select(response.select);
		else if (fresh && !grid.value) selected.value = fresh.id;
		else selected.value = current.value?.id ?? 0;
		if (next.some(task => task.focusFailed)) warn('暂时无法切换到任务浏览器');
		loading.value = false;
	} catch {
		tasks.value = [];
		frames.value = {};
		loading.value = true;
		warn('暂时无法读取任务，正在重试');
	}
	if (!disposed) timer = setTimeout(poll, 1000);
}
// Never queue images behind a slow decoder. A steady page keeps its last
// image until the source is deselected, disconnected or explicitly cleared.
const sources = computed(() => shown.value.filter(t => t.streaming).map(t => t.id).join(','));
watch(sources, (key, _, onCleanup) => {
	const visible = key ? key.split(',').map(Number) : [];
	let cancelled = false;
	let tick: ReturnType<typeof setTimeout>;
	onCleanup(() => { cancelled = true; clearTimeout(tick); });
	for (const id of Object.keys(frames.value)) {
		if (!visible.includes(Number(id))) delete frames.value[Number(id)];
	}
	async function update() {
		const started = performance.now();
		try {
			const batch = await invoke<Record<number, string | null>>('preview_frames', { sessionId, visible });
			if (cancelled || disposed) return;
			await Promise.all(visible.map(async id => {
				if (!Object.hasOwn(batch, id)) {
					delete frames.value[id];
					return;
				}
				if (!batch[id]) return;
				const image = new Image();
				image.src = 'data:image/jpeg;base64,' + batch[id];
				await image.decode();
				if (!cancelled && !disposed) frames.value[id] = image.src;
			}));
		} catch {
			if (!cancelled) frames.value = {};
		}
		if (!cancelled && !disposed && visible.length) {
			tick = setTimeout(update, Math.max(0, 255 - (performance.now() - started)));
		}
	}
	void update();
});
onMounted(async () => {
	const user = await invoke<{ sessionId: string } | null>('software_session').catch(() => null);
	if (!user) return control('close');
	sessionId = user.sessionId;
	await poll();
});
onUnmounted(() => {
	disposed = true;
	clearTimeout(timer);
	clearTimeout(clearError);
});
</script>

<template>
	<main class="mini" :class="'mini-' + mode" aria-label="任务画面">
		<header class="mini-bar">
			<div class="grip" @mousedown.left.prevent="control('drag')">
				<i :class="{ on: current }"></i>
				<b :title="title">{{ error || title }}</b>
				<span v-if="current && !grid && attention(current)" class="flag">{{ attention(current) }}</span>
				<span v-else-if="current && folded && !multi" class="count">{{ current.saved }} / {{ current.target }}</span>
			</div>
			<button v-if="multi" title="平铺所有任务" aria-label="平铺所有任务" :aria-pressed="grid"
				@click="grid = !grid; folded = false"><Icon name="grid" :size="15" /></button>
			<button :title="folded ? '展开画面' : '收起画面'" :aria-label="folded ? '展开画面' : '收起画面'"
				:aria-expanded="!folded" @click="folded = !folded"><Icon name="fold" :size="17" /></button>
			<button title="关闭画面，任务继续运行" aria-label="关闭画面预览" @click="control('close')"><Icon name="x" :size="16" /></button>
		</header>
		<nav v-if="mode === 'tabs'" aria-label="运行中的任务">
			<button v-for="t in tasks" :key="t.id" :title="label(t)" :aria-pressed="current.id === t.id"
				:class="{ alerting: attention(t) }" @click="select(t.id)">
				<i class="on"></i><span>#{{ t.id }} {{ t.name || PLATFORMS[t.platform] }}</span>{{ t.saved }}/{{ t.target }}
			</button>
		</nav>
		<div v-if="!folded && !current" class="standby" role="status">
			<Icon name="screen" :size="32" />
			<strong>{{ loading ? '正在同步任务…' : '当前没有运行中的任务' }}</strong>
			<span v-if="!loading">任务开始后，这里会显示浏览器画面和获客进度</span>
		</div>
		<section v-else-if="!folded" class="views">
			<button v-for="t in shown" :key="t.id" class="view" :title="grid ? '放大任务 #' + t.id : t.aiWait ? '打开任务详情' : '打开任务浏览器'"
				:aria-label="(grid ? '放大任务 ' : t.aiWait ? '打开任务详情 ' : '打开任务浏览器 ') + label(t)"
				:aria-description="[attention(t), t.stage, '已读 ' + t.reads + ' 条，已保存 ' + t.saved + '/' + t.target + ' 人'].filter(Boolean).join('，')" @click="open(t)">
				<img v-if="frames[t.id]" :src="frames[t.id]" alt="" draggable="false" />
				<span v-else class="standby"><Icon name="screen" :size="26" />{{ t.streaming ? '正在同步画面…' : '等待任务浏览器' }}</span>
				<span v-if="attention(t)" class="attention">
					<Icon :name="t.aiWait ? 'spark' : 'shield'" :size="grid ? 22 : 34" />
					<strong>{{ t.aiWait ? (grid ? 'AI 需要处理' : aiWaitMessage(t.aiWait.code)) : '遇到平台安全验证' }}</strong>
					<span v-if="!grid && t.aiWait?.expiresAt">{{ aiTimeLeft(t.aiWait.expiresAt, Date.now()) }}</span>
					<span>{{ grid ? '点击放大查看' : t.aiWait ? '点击打开任务详情处理' : '点击画面，在任务浏览器里完成验证' }}</span>
				</span>
				<span class="status">
					<span class="stage">{{ grid ? label(t) : t.stage || '正在运行' }}</span>
					<span v-if="!grid">已读 {{ t.reads }} 条</span>
					<b>{{ grid ? '' : '已保存 ' }}{{ t.saved }}/{{ t.target }} 人</b>
					<span class="meter" :style="{ width: Math.min(100, t.saved / t.target * 100) + '%' }"></span>
				</span>
			</button>
		</section>
	</main>
</template>

<style scoped>
.mini { width: 100vw; height: 100vh; overflow: hidden; display: flex; flex-direction: column; background: #080e1a; color: #e5edff; font-size: 12px; user-select: none; }
.mini button { border-radius: 0; padding: 0; }
.mini button:focus-visible { outline: 2px solid #38daf2; outline-offset: -2px; }
.mini-bar, .grip, nav, nav button, .status { display: flex; align-items: center; gap: 8px; }
.mini-bar { flex: 0 0 38px; padding: 0 6px 0 12px; gap: 2px; background: linear-gradient(#182238, #0e1525); border-bottom: 1px solid #ffffff18; }
.grip { flex: 1; height: 100%; cursor: grab; min-width: 0; padding-right: 6px; }
.grip:active { cursor: grabbing; }
.grip b, nav span, .stage { min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.grip b { flex: 1; font-size: 12.5px; font-weight: 550; }
i { flex: none; height: 7px; width: 7px; background: #5c6b87; border-radius: 50%; }
i.on { background: #36e3a2; box-shadow: 0 0 8px #36e3a266; }
.mini-bar button { width: 27px; height: 27px; display: grid; place-items: center; color: #afbfda; border-radius: 6px; }
.mini-bar button:hover, nav button:hover { color: white; background: #ffffff15; }
.mini-fold [aria-expanded] svg { transform: rotate(180deg); }
.flag, .count { flex: none; padding: 1px 8px; border-radius: 10px; font-weight: 600; }
.flag, nav .alerting { background: #ffb54722; color: #ffc670; }
.count, [aria-pressed=true] { background: #22e4ff1a; color: #70efff; }
nav { flex: 0 0 38px; padding: 4px 6px; gap: 4px; }
nav button { flex: 1; min-width: 0; justify-content: center; height: 28px; font-size: 11px; padding: 0 6px; border-radius: 6px; }
nav button[aria-pressed=true] { box-shadow: inset 0 0 0 1px #22e4ff55; }
nav .alerting i { background: #ffb547; }
.views { flex: 1; min-height: 0; display: grid; grid-auto-rows: minmax(0, 1fr); }
.mini-grid .views { grid-template-columns: repeat(2,minmax(0,1fr)); gap: 5px; padding: 5px; }
.view { display: block; position: relative; overflow: hidden; min-width: 0; background: #03060b; }
.view img, .standby, .attention { width: 100%; height: 100%; }
.view img { display: block; object-fit: contain; }
.standby, .attention { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 7px; }
.standby { flex: 1; color: #96a8c6; background: radial-gradient(ellipse at 50% 40%,#15223c,#080d17 80%); }
.standby strong { color: #dbe5f9; font-size: 14px; }
.standby svg { color: #6edbec; margin-bottom: 4px; }
.attention { position: absolute; inset: 0; color: #ffce84; background: #0b0b0dd9; backdrop-filter: blur(3px); padding-bottom: 25px; }
.attention strong { font-size: 16px; }
.attention span { color: #e8dcc8; }
.status { position: absolute; inset: auto 8px 8px; padding: 7px 10px; border-radius: 8px; color: #eef5ff; background: #060c1de8; overflow: hidden; white-space: nowrap; }
.stage { flex: 1; text-align: left; }
.status b { color: #6be8d4; }
.meter { position: absolute; left: 0; bottom: 0; height: 2px; background: #3fe4c3; }
.mini-grid .status { inset: auto 3px 3px; font-size: 11px; }
</style>
