<script setup lang="ts">
import { computed, nextTick, ref } from 'vue';
import { MODES, PLATFORMS, SOURCE_LABELS, type Account, type Task } from './model';

const props = defineProps<{ task: Task; account: Account }>();
const expanded = ref(false);
const section = ref<HTMLElement>();
async function toggle() {
	expanded.value = !expanded.value;
	await nextTick();
	if (expanded.value) section.value?.scrollIntoView({ block: 'start' });
	else section.value?.parentElement?.scrollTo({ top: 0 });
}
const config = computed(() => props.task.config);
const ai = computed(() => config.value?.ai);
const reply = computed(() => {
	if (!config.value) return '';
	if (!ai.value || config.value.channel === 'manual') return '仅采集';
	const channel = config.value.channel === 'comment_reply' ? '评论' : '私信';
	return ai.value.send ? `自动发送${channel} · 每个作品最多 ${config.value.perVideo} 人` : `${channel}仅生成草稿`;
});
</script>

<template>
	<section ref="section" class="card task-config" aria-label="任务配置">
		<div class="overview">
			<strong>{{ PLATFORMS[account.platform] }} · {{ MODES[task.mode] }}</strong>
			<span class="source" :title="task.source">{{ task.source || '由 AI 生成搜索词' }}</span>
			<button v-if="config" class="text-action" :aria-expanded="expanded" aria-controls="task-settings"
				@click="toggle">{{ expanded ? '收起配置' : '查看配置' }}</button>
		</div>
		<div v-if="config" class="summary small">
			<span>{{ ai ? 'AI 筛选' : config.keywords.length ? '关键词筛选' : '全部评论' }}<template v-if="ai?.profile"> · 匹配分 ≥ {{ ai.profile.minimum }}</template></span>
			<span>{{ reply }}</span>
			<span v-if="ai?.strict && config.channel !== 'manual'">仅回复命中场景</span>
		</div>
		<div v-if="config" v-show="expanded" id="task-settings">
			<dl>
				<dt>执行账号</dt><dd>{{ account.name }}{{ account.removed ? '（已移除）' : '' }}</dd>
				<dt>线索目标</dt>
				<dd>
					<template v-if="config.requestedTarget && config.requestedTarget !== task.target">
						设置 {{ config.requestedTarget }} 人，按当时账号剩余额度执行 {{ task.target }} 人
					</template>
					<template v-else>{{ task.target }} 人</template>
				</dd>
				<dt>{{ SOURCE_LABELS[task.mode] }}</dt>
				<dd>{{ task.source || '尚未生成' }}<span v-if="config.autoSearch" class="muted">（AI 自动生成）</span></dd>
				<dt>评论关键词</dt><dd>{{ config.keywords.join('、') || '未设置' }}</dd>
				<template v-if="ai">
					<dt>目标客户</dt><dd>{{ ai.target }}</dd>
					<dt>客户画像</dt>
					<dd v-if="ai.profile">
						<b>{{ ai.profile.industry }} · 匹配分 ≥ {{ ai.profile.minimum }}</b>
						<div class="small muted">画像 v{{ ai.profile.version }} · 原描述清晰度 {{ ai.profile.clarity }}/100</div>
						{{ ai.profile.description }}
					</dd>
					<dd v-else>按原描述筛选</dd>
				</template>
				<template v-if="ai && config.channel !== 'manual'">
					<dt>回复意图</dt><dd>{{ ai.goal || '未设置' }}</dd>
					<dt>传达关键词</dt><dd>{{ ai.keywords || '未设置' }}</dd>
					<dt>禁止出现的词</dt><dd>{{ ai.forbidden || '未设置' }}</dd>
					<template v-if="!ai.strict && ai.rules.length">
						<dt>未命中场景</dt><dd>按通用意图回复</dd>
					</template>
				</template>
			</dl>
			<dl v-for="(rule, index) in ai?.rules" :key="index">
				<dt>语义场景 {{ index + 1 }}</dt><dd><b>{{ rule.condition }}</b></dd>
				<template v-if="!rule.fixed">
					<dt>回复方向</dt><dd>{{ rule.goal || '沿用通用意图' }}</dd>
				</template>
				<dt>{{ rule.fixed ? '固定话术' : '参考短语' }}</dt><dd>{{ rule.examples || '未设置' }}</dd>
			</dl>
			<dl>
				<dt>{{ task.workflowVersion?.startsWith('local:') ? '本地脚本' : '服务端脚本' }}</dt>
				<dd>{{ task.workflowVersion ? 'JSON ' + task.workflowVersion.replace(/^local:/, '') : task.scriptVersion ? 'v' + task.scriptVersion : '未领取' }}</dd>
				<template v-if="task.acquisitionId">
					<dt>服务端任务编号</dt><dd>{{ task.acquisitionId }}</dd>
				</template>
			</dl>
		</div>
	</section>
</template>

<style scoped>
.task-config { padding: 14px 16px; font-size: 13px; scroll-margin-top: 12px; }
.overview, .summary { display: flex; align-items: center; gap: 10px; }
.source { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.summary { margin-top: 8px; flex-wrap: wrap; gap: 6px 16px; color: var(--muted); }
dl {
	display: grid;
	grid-template-columns: 104px minmax(0, 1fr);
	gap: 9px 14px;
	margin: 12px 0 0;
	padding-top: 12px;
	border-top: 1px solid var(--border);
}
dt { color: var(--muted); }
dd { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; user-select: text; -webkit-user-select: text; }
</style>
