<script setup lang="ts">
import { ref } from 'vue';
import { SOURCE_LABELS, DELIVERY, ARCHIVE, INTENT, fitLevel, type Lead } from './model';
defineProps<{ lead: Lead; atDeliveryLimit?: boolean }>();
const copied = ref('');
async function copy(value: string, label: string) {
	try {
		await navigator.clipboard.writeText(value);
		copied.value = label + '已复制';
	} catch {
		copied.value = '复制失败，请选中文字复制';
	}
}
</script>
<template>
	<div class="source-detail">
		<div class="facts">
			<span v-if="lead.detail?.fit" class="tag" :class="lead.detail.fit.total >= 70 ? 'ok' : 'accent'">
				匹配 {{ lead.detail.fit.total }} 分 · {{ fitLevel(lead.detail.fit.total) }}
			</span>
			<span v-else-if="lead.detail?.score" class="tag" :class="lead.detail.score === 3 ? 'ok' : 'accent'">{{
				INTENT[lead.detail.score]
			}}</span>
			<span v-if="lead.detail?.scenario" class="tag">{{ lead.detail.scenario }}</span>
			<span v-if="lead.archive" class="small" :class="lead.archive === 'pending' ? 'warn-text' : 'muted'">{{
				ARCHIVE[lead.archive]
			}}</span>
		</div>
		<p class="original">{{ lead.comment || '未取得评论文字' }}</p>
		<div v-if="lead.detail?.fit" class="small">
			<span class="muted">业务对象 {{ lead.detail.fit.object }}/30 · 本人项目 {{ lead.detail.fit.project }}/30 · 行动 {{ lead.detail.fit.action }}/40 · 门槛 {{ lead.detail.fit.minimum }}</span>
			<div>匹配依据「{{ lead.detail.fit.evidence }}」</div>
		</div>
		<div v-if="lead.source" class="origin">
			<b>{{ lead.mode === 'live' ? '直播间' : '原作品' }}</b>
			<span v-if="lead.detail?.title">{{ lead.detail.title }}</span>
			<div class="address">
				<span>{{ lead.source }}</span>
				<button class="text-action" @click="copy(lead.source, '链接')">复制链接</button>
			</div>
			<details>
				<summary>来源详情</summary>
				<div v-if="lead.entry && lead.mode">{{ SOURCE_LABELS[lead.mode] }} · {{ lead.entry }}</div>
				<div v-if="lead.detail?.contentId">内容编号 · {{ lead.detail.contentId }}</div>
				<div v-if="lead.commentId">
					{{ lead.mode === 'live' ? '互动' : '评论' }}编号 · {{ lead.commentId }}
				</div>
				<div v-if="lead.published">
					发布于
					{{
						Number.isNaN(Date.parse(lead.published))
							? lead.published
							: new Date(lead.published).toLocaleString()
					}}
				</div>
				<div v-if="lead.detail?.receipt">回执 · {{ lead.detail.receipt }}</div>
			</details>
		</div>
		<div v-if="lead.detail?.reason" class="small">
			<b>客户需求</b> {{ lead.detail.demand }} · {{ lead.detail.reason }}
		</div>
		<span v-if="lead.detail?.delivery === 'blocked'" class="small warn-text">{{ DELIVERY.blocked }}</span>
		<div v-else-if="lead.detail?.draft" class="response">
			<div class="address">
				<b :class="{ 'bad-text': lead.detail.delivery === 'unknown' }">
					{{ lead.detail.channel === 'private_message' ? '私信' : '评论' }} ·
					{{ DELIVERY[lead.detail.delivery!] }}
				</b>
				<button class="text-action" @click="copy(lead.detail.draft, '回复')">复制回复</button>
			</div>
			{{ lead.detail.draft }}
			<div v-if="atDeliveryLimit" class="small muted">该作品已达到本次发送上限，保留为草稿。</div>
		</div>
		<span v-if="copied" role="status" class="small muted">{{ copied }}</span>
	</div>
</template>
<style scoped>
.source-detail {
	display: grid;
	gap: 7px;
	min-width: 0;
	overflow-wrap: anywhere;
	user-select: text;
	-webkit-user-select: text;
}
.original {
	white-space: pre-wrap;
	margin: 0;
}
.facts,
.address {
	display: flex;
	align-items: baseline;
	gap: 8px;
	flex-wrap: wrap;
}
.facts:empty {
	display: none;
}
.address {
	justify-content: space-between;
}
.address span {
	flex: 1;
	min-width: 110px;
	color: var(--accent-text);
}
.origin,
.response {
	font-size: 13px;
	padding: 9px 12px;
	background: var(--panel-2);
	border-radius: 8px;
}
.origin b {
	margin-right: 8px;
}
.response {
	background: var(--accent-soft);
}
details {
	color: var(--muted);
	margin-top: 4px;
}
summary {
	width: fit-content;
	cursor: pointer;
}
</style>
