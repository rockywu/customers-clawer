<script setup lang="ts">
import { computed } from 'vue';
import { sourceCard, leadTime } from './leadDisplay';
import Popconfirm from './Popconfirm.vue';
import { useWorkspace } from './useWorkspace';
import Icon from './Icon.vue';
import { SOURCE_LABELS, DELIVERY, ARCHIVE, type Lead } from './model';
const props = defineProps<{ lead: Lead; account?: string; atDeliveryLimit?: boolean }>();
const { live, busy, confirmDelivery } = useWorkspace();
const work = computed(() => sourceCard(props.lead.detail?.title));
const emit = defineEmits<{ copy: [value: string, label: string] }>();
</script>

<template>
	<section v-if="lead.detail?.delivery || lead.detail?.draft || lead.detail?.receipt" class="response">
		<div class="section-title">
			<h3><Icon name="chat" :size="17" />{{ lead.detail.channel === 'private_message' ? '私信' : '评论回复' }}</h3>
			<button v-if="lead.detail.draft && lead.detail.delivery !== 'blocked'" class="text-action small" @click="emit('copy', lead.detail.draft, '回复')"><Icon name="copy" :size="14" />复制回复</button>
		</div>
		<strong v-if="lead.confirmedAt">人工核实已发送 · {{ leadTime(lead.confirmedAt) }}</strong>
		<strong v-else-if="lead.detail.delivery" :class="{ 'warn-text': lead.detail.delivery === 'blocked', 'bad-text': lead.detail.delivery === 'unknown' }">{{ DELIVERY[lead.detail.delivery] }}</strong>
		<p v-if="lead.detail.draft && lead.detail.delivery !== 'blocked'">{{ lead.detail.draft }}</p>
		<p v-if="atDeliveryLimit" class="small muted">该作品已达到本次发送上限，保留为草稿。</p>
		<p v-if="lead.detail.receipt" class="small muted">回执 · {{ lead.detail.receipt }}</p>
		<p v-if="lead.confirmedAt" class="small muted">仅本机记录，平台回执仍未知。请勿重复发送。</p>
		<Popconfirm v-if="lead.canConfirm && lead.subject" placement="top-start" label="确认已发送" question="已在平台核对这条消息发送成功？"
			confirm-label="记录核实结果" :disabled="!live || busy" @confirm="confirmDelivery(lead.task, lead.subject!)">
			只在本机记录人工核实结果，保留原始回执状态，不会再次发送。
		</Popconfirm>
	</section>
	<section class="source-detail">
		<div class="section-title">
			<h3><Icon name="play" :size="17" />{{ lead.mode === 'live' ? '来源直播间' : '来源作品' }}</h3>
			<button v-if="lead.source" class="text-action small" @click="emit('copy', lead.source, '链接')"><Icon name="copy" :size="14" />复制链接</button>
		</div>
		<div v-if="work.title" class="work">
			<p class="work-title">{{ work.title }}</p>
			<p v-if="work.author" class="work-byline small muted">
				<span>{{ work.author }}</span><span>采集时显示「{{ work.date }}」</span>
			</p>
		</div>
		<dl>
			<template v-if="lead.entry">
				<dt>{{ lead.mode ? SOURCE_LABELS[lead.mode] : '任务来源' }}</dt><dd>{{ lead.entry }}</dd>
			</template>
			<dt>采集账号</dt><dd>{{ account || '已移除的账号' }}</dd>
			<template v-if="lead.archive"><dt>归档状态</dt><dd :class="{ 'warn-text': lead.archive === 'pending' }">{{ ARCHIVE[lead.archive] }}</dd></template>
			<template v-if="work.metadata"><dt>作品卡片信息</dt><dd>{{ work.metadata }}</dd></template>
			<template v-if="lead.source && lead.source !== lead.entry"><dt>来源链接</dt><dd>{{ lead.source }}</dd></template>
			<template v-if="lead.detail?.contentId"><dt>{{ lead.mode === 'live' ? '内容' : '作品' }}编号</dt><dd>{{ lead.detail.contentId }}</dd></template>
			<template v-if="lead.commentId"><dt>{{ lead.mode === 'live' ? '互动' : '评论' }}编号</dt><dd>{{ lead.commentId }}</dd></template>
			<template v-if="lead.parentCommentId"><dt>上级评论编号</dt><dd>{{ lead.parentCommentId }}</dd></template>
			<template v-if="lead.rootCommentId && lead.rootCommentId !== lead.parentCommentId"><dt>主评论编号</dt><dd>{{ lead.rootCommentId }}</dd></template>
			<template v-if="lead.profile"><dt>客户主页</dt><dd>{{ lead.profile }}</dd></template>
		</dl>
	</section>
</template>

<style scoped>
section { border-top: 1px solid var(--line-2); padding-top: 18px; }
.response p { margin-top: 6px; white-space: pre-wrap; }
.work { margin-bottom: 14px; }
.work-byline { display: flex; flex-wrap: wrap; gap: 4px 14px; margin-top: 5px; }
.work-title { font-weight: 550; line-height: 1.7; white-space: pre-wrap; }
dl { display: grid; grid-template-columns: 6.5em minmax(0, 1fr); gap: 9px 12px; font-size: 13px; margin: 0; }
dt { color: var(--muted); }
dd { margin: 0; overflow-wrap: anywhere; }
</style>
