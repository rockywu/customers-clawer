<script setup lang="ts">
import { computed } from 'vue';
import Icon from './Icon.vue';
import { SOURCE_LABELS, type Account, type Task } from './model';
import { taskScreening } from './taskDisplay';

const props = defineProps<{ task: Task; account?: Account }>();
const config = computed(() => props.task.config);
const ai = computed(() => config.value?.ai);
</script>

<template>
	<details v-if="config" class="card task-config">
		<summary><Icon name="spark" :size="16" />实际生效的筛选标准</summary>
		<div id="task-settings" class="config-content">
			<dl>
				<dt>筛选方式</dt><dd>{{ taskScreening(task) }}</dd>
				<template v-if="task.mode !== 'live'">
					<dt>评论时间</dt><dd>{{ task.commentDays ? '近 ' + task.commentDays + ' 天' : '旧规则（180 天内）' }}</dd>
				</template>
				<template v-if="task.mode !== 'live' && account?.platform === 'douyin'">
					<dt>评论属地</dt><dd>{{ task.commentRegions?.join('、') || '不限地区' }}</dd>
				</template>
				<dt>执行账号</dt><dd>{{ account?.name ?? '已移除的账号' }}{{ account?.removed ? '（已移除）' : '' }}</dd>
				<dt>线索目标</dt>
				<dd>
					<template v-if="config.requestedTarget && config.requestedTarget !== task.target">
						设置 {{ config.requestedTarget }} 人，按当时账号剩余额度执行 {{ task.target }} 人
					</template>
					<template v-else>{{ task.target }} 人</template>
				</dd>
				<dt>{{ SOURCE_LABELS[task.mode] }}</dt>
				<dd>{{ task.searchTerms?.join('、') || task.source || '尚未生成' }}<span v-if="config.autoSearch" class="muted">（AI 自动生成）</span></dd>
				<template v-if="ai">
					<dt>想找</dt><dd>{{ ai.target }}</dd>
					<template v-if="ai.profile">
						<dt>行业</dt><dd>{{ ai.profile.industry }}</dd>
						<dt>门槛</dt><dd>匹配分 ≥ {{ ai.profile.minimum }}</dd>
						<dt>筛选和排除</dt><dd>{{ ai.profile.description }}</dd>
					</template>
				</template>
				<template v-if="ai && config.channel !== 'manual'">
					<dt>回复意图</dt><dd>{{ ai.goal || '未设置' }}</dd>
					<dt>传达关键词</dt><dd>{{ ai.keywords || '未设置' }}</dd>
					<dt>禁止出现的词</dt><dd>{{ ai.forbidden || '未设置' }}</dd>
					<template v-if="ai.strict"><dt>回复场景</dt><dd>仅回复命中场景</dd></template>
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
		</div>
	</details>
	<details v-if="task.workflowVersion || task.scriptVersion != null || task.acquisitionId" class="card task-config">
		<summary><Icon name="list" :size="16" />脚本版本</summary>
		<div id="task-script" class="config-content">
			<dl>
				<template v-if="task.workflowVersion || task.scriptVersion != null">
				<dt>{{ task.workflowVersion?.startsWith('local:') ? '本地脚本' : '服务端脚本' }}</dt>
				<dd>{{ task.workflowVersion ? 'JSON ' + task.workflowVersion.replace(/^local:/, '') : 'v' + task.scriptVersion }}</dd>
				</template>
				<template v-if="task.acquisitionId">
					<dt>服务端任务编号</dt><dd>{{ task.acquisitionId }}</dd>
				</template>
			</dl>
		</div>
	</details>
</template>

<style scoped>
.task-config { min-width: 0; font-size: 13px; }
summary { display: flex; align-items: center; gap: 8px; padding: 15px 18px; cursor: pointer; font-weight: 650; list-style: none; }
summary::-webkit-details-marker { display: none; }
summary::after { content: '⌄'; margin-left: auto; color: var(--muted); }
details[open] > summary::after { transform: rotate(180deg); }
.config-content { padding: 0 18px 16px; }
dl {
	display: grid;
	grid-template-columns: 104px minmax(0, 1fr);
	gap: 9px 14px;
	margin: 0 0 12px;
	padding-top: 12px;
	border-top: 1px solid var(--border);
}
dl:last-child { margin-bottom: 0; }
dt { color: var(--muted); }
dd { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; user-select: text; -webkit-user-select: text; }
</style>
