<script setup lang="ts">
import { computed, nextTick, onUnmounted, ref, watch } from 'vue';
import type { CustomerProfile } from '../../runner/profile';
import type { AISettings } from './model';
import { profileDimensions as dimensions, profileLevels as presets, requestProfile, validProfile } from './taskProfile';
import { workspaceError } from './workspaceError';

const props = defineProps<{ sessionId?: string }>();
const ai = defineModel<AISettings>({ required: true });
const draft = ref<CustomerProfile>();
const preview = ref<Awaited<ReturnType<typeof requestProfile>>>();
const busy = ref(false);
const message = ref('');
const failed = ref(false);
const panel = ref<HTMLElement>();
const valid = computed(() => draft.value && validProfile(draft.value));
let revision = 0;
function close() {
	revision++;
	draft.value = undefined;
	preview.value = undefined;
	message.value = '';
	failed.value = false;
}
function remove() {
	close();
	delete ai.value.profile;
}
watch(() => ai.value.target, () => {
	const wasApplied = !!ai.value.profile;
	remove();
	if (wasApplied) message.value = '原描述已变更，已恢复原筛选方式。';
}, { flush: 'sync' });
onUnmounted(close);

async function show(profile: CustomerProfile) {
	draft.value = { ...profile };
	await nextTick();
	panel.value?.scrollIntoView({ block: 'nearest' });
}
async function optimize() {
	if (busy.value || !props.sessionId || !ai.value.target.trim()) return;
	close();
	const current = revision;
	busy.value = true;
	try {
		const sessionId = props.sessionId;
		const isCurrent = () => current === revision && sessionId === props.sessionId;
		const response = await requestProfile(sessionId, ai.value.target.trim(), isCurrent);
		if (!response || !isCurrent()) return;
		preview.value = response;
		await show(response.profile);
	} catch (error) {
		if (current === revision) {
			failed.value = true;
			message.value = workspaceError(error, 'profile');
		}
	} finally {
		busy.value = false;
	}
}
function apply() {
	if (!draft.value || !valid.value) return;
	const { industry, description } = draft.value;
	ai.value.profile = { ...draft.value, industry: industry.trim(), description: description.trim() };
	close();
}
</script>

<template>
	<div v-if="!draft" class="profile-tools">
		<div v-if="ai.profile" class="summary">
			<div class="line">
				<strong>{{ ai.profile.industry }} · 匹配分 ≥ {{ ai.profile.minimum }}</strong>
				<button type="button" class="text-action" :disabled="busy" @click="show(ai.profile)">编辑画像</button>
				<button type="button" class="text-action" :disabled="busy" @click="remove">移除画像</button>
			</div>
			<div class="small muted">已应用 · 原描述清晰度 {{ ai.profile.clarity }}/100</div>
			<div class="criteria">{{ ai.profile.description }}</div>
		</div>
		<div class="line">
			<button class="btn ghost sm" type="button" :disabled="busy || !sessionId || !ai.target.trim()" @click="optimize">
				{{ busy ? '正在分析意向…' : failed ? '重试分析' : 'AI 优化客户画像' }}
			</button>
			<small class="muted">MiniMax 按次计费，预览后再应用</small>
		</div>
		<div v-if="message" role="status" class="small warn-text">{{ message }}</div>
	</div>
	<section v-else ref="panel" class="profile-panel" aria-label="客户画像预览">
		<div class="line" role="status">
			<strong>原描述清晰度</strong>
			<progress :value="draft.clarity" max="100" aria-label="原描述清晰度"></progress>
			<b>{{ draft.clarity }} / 100</b>
		</div>
		<template v-if="preview">
			<div class="line">
				<span v-for="(label, key) in dimensions" :key="key" class="tag" :class="preview.missing.includes(key) ? '' : 'ok'">
					{{ label }} {{ preview.missing.includes(key) ? '待补充' : '+20' }}
				</span>
			</div>
			<p class="advice">{{ preview.advice }}</p>
		</template>
		<label class="f">所属行业<input class="input" maxlength="60" v-model="draft.industry" /></label>
		<label class="f">筛选画像
			<textarea class="input" rows="5" maxlength="1000" v-model="draft.description"></textarea>
		</label>
		<div class="line">
			<strong>最低匹配分</strong>
			<button v-for="[score, name] of presets" :key="score" class="btn sm" type="button"
				:aria-pressed="draft.minimum === score" @click="draft.minimum = score">{{ name }} {{ score }}</button>
			<label>自定义 <input class="input minimum" type="number" v-model.number="draft.minimum" min="1" max="100" step="1" /></label>
		</div>
		<small class="muted">业务对象 30 分 · 本人项目 30 分 · 行动 40 分。只保存达标客户，分数不代表成交概率。</small>
		<div class="line">
			<button class="btn primary sm" type="button" :disabled="!valid" @click="apply">应用画像</button>
			<button class="btn sm" type="button" @click="close">取消</button>
			<small class="muted">{{ ai.profile ? '应用前仍使用已保存画像' : '应用前仍使用原描述' }}</small>
		</div>
	</section>
</template>

<style scoped>
.profile-panel, .profile-tools, .summary { display: grid; gap: 10px; min-width: 0; }
.profile-panel, .summary { background: var(--panel-2); border: 1px solid var(--border); padding: 14px; border-radius: 12px; font-size: 13px; }
.line { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.line progress { flex: 1; height: 9px; accent-color: var(--accent); }
.line b { color: var(--accent-text); font-size: 16px; }
.line .minimum { width: 76px; padding: 5px 7px; }
button[aria-pressed="true"], .advice { color: var(--accent-text); background: var(--accent-soft); }
button[aria-pressed="true"] { border-color: var(--accent); }
.advice { margin: 0; padding: 9px 12px; border-radius: 8px; }
.criteria, .advice { overflow-wrap: anywhere; white-space: pre-wrap; }
</style>
