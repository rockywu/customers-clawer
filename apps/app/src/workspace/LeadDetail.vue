<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import Avatar from './Avatar.vue';
import Icon from './Icon.vue';
import LeadScore from './LeadScore.vue';
import LeadSource from './LeadSource.vue';
import WorkspaceFeedback from './WorkspaceFeedback.vue';
import { highlightLeadComment, leadDemand, leadScore } from './leadDisplay';
import { INTENT, MODES, PLATFORMS, fitLevel, taskHref } from './model';
import { deliveryLimitCheck, taskWhen } from './taskDisplay';
import { useWorkspace } from './useWorkspace';

const props = defineProps<{ id: string }>();
const { accounts, clock, data, patch, ready } = useWorkspace();
const copyMessage = ref('');
const dialog = ref<HTMLDialogElement>();
watch(dialog, element => element?.showModal());
watch(() => props.id, () => { copyMessage.value = ''; });
onBeforeUnmount(() => dialog.value?.close());
const lead = computed(() => data.leads.find(item => String(item.id) === props.id));
const task = computed(() => data.tasks.find(item => item.id === lead.value?.task));
const account = computed(() => lead.value ? accounts.value[lead.value.account] : undefined);
const fit = computed(() => lead.value?.detail?.fit);
const score = computed(() => lead.value ? leadScore(lead.value) : undefined);
const atDeliveryLimit = computed(() => !!lead.value && deliveryLimitCheck(task.value, data.leads)(lead.value));
const comment = computed(() => highlightLeadComment(lead.value?.comment || '未取得评论文字', [lead.value?.detail?.reason, lead.value?.detail?.demand]));
const breakdown = computed(() => fit.value ? [
	{ label: '业务对象', value: fit.value.object, max: 30 },
	{ label: '本人项目', value: fit.value.project, max: 30 },
	{ label: '行动', value: fit.value.action, max: 40 },
] : []);
function close() { patch({ open: undefined }); }
async function copyProfile() {
	const profile = lead.value?.profile;
	if (!profile) return;
	try {
		await navigator.clipboard.writeText(profile);
		copyMessage.value = '主页链接已复制。';
	} catch {
		copyMessage.value = '没能复制主页链接，可以再点一次。';
	}
}
</script>

<template>
	<dialog ref="dialog" class="drawer lead-drawer" aria-label="客户详情" @cancel.prevent="close" @click.self="close">
		<header>
			<Avatar v-if="lead" :name="lead.name" />
			<div class="lead-heading">
				<h2>{{ lead?.name ?? '客户详情' }}</h2>
				<span v-if="lead" class="small muted">{{ taskWhen(lead.at, clock) }}</span>
			</div>
			<button class="x" type="button" aria-label="关闭详情" autofocus @click="close"><Icon name="x" :size="18" /></button>
		</header>
		<div v-if="lead" class="scroll">
			<WorkspaceFeedback />
			<section>
				<h3>客户需求</h3>
				<p class="lead-need">{{ leadDemand(lead) }}</p>
			</section>
			<section>
				<h3>原评论和匹配依据</h3>
				<blockquote><template v-for="(part, index) in comment" :key="index"><mark v-if="part.hit">{{ part.text }}</mark><template v-else>{{ part.text }}</template></template></blockquote>
				<p v-if="lead.detail?.reason" class="small lead-reason">{{ lead.detail.reason }}</p>
				<p v-if="fit?.evidence && fit.evidence !== lead.detail?.reason" class="small muted lead-reason">匹配依据「{{ fit.evidence }}」</p>
				<span v-if="lead.detail?.scenario" class="tag">{{ lead.detail.scenario }}</span>
			</section>
			<section v-if="score !== undefined && fit">
				<h3>匹配分</h3>
				<div class="score-panel">
					<LeadScore :score="score" large />
					<div><b>{{ fitLevel(score) }}</b><p class="small muted">匹配分表示与筛选标准的吻合程度，不代表成交概率。</p></div>
				</div>
				<details class="score-breakdown">
					<summary>评分分项</summary>
					<div v-for="part in breakdown" :key="part.label" class="breakdown-row">
						<span>{{ part.label }}</span><progress :value="part.value" :max="part.max" :aria-label="part.label" /><b>{{ part.value }}/{{ part.max }}</b>
					</div>
					<p class="small muted">保存门槛 {{ fit.minimum }} 分</p>
				</details>
			</section>
			<section v-else>
				<h3>意向</h3>
				<p><span class="tag">{{ INTENT[lead.detail?.score ?? 0] ?? INTENT[0] }}</span> <span class="small muted">无匹配分</span></p>
			</section>
			<section>
				<h3>来源</h3>
				<div class="lead-origin"><a class="text-action" :href="taskHref(lead.task)">任务 #{{ lead.task }}</a><span v-if="lead.mode || task">{{ MODES[lead.mode ?? task!.mode] }}</span><span>{{ account ? `${PLATFORMS[account.platform]} · ${account.name}` : '已移除的账号' }}</span></div>
				<LeadSource :lead="lead" :at-delivery-limit="atDeliveryLimit" />
			</section>
		</div>
		<div v-else class="scroll">
			<WorkspaceFeedback />
			<p class="muted">{{ ready ? '这位客户已不在当前数据中。可以刷新数据后再查看。' : '正在读取客户详情…' }}</p>
		</div>
		<footer v-if="lead">
			<span v-if="copyMessage" class="small muted" role="status">{{ copyMessage }}</span>
			<button class="btn sm" :disabled="!lead.profile" @click="copyProfile">复制主页</button>
			<a class="btn sm quiet" :href="taskHref(lead.task)">查看任务 #{{ lead.task }}</a>
		</footer>
	</dialog>
</template>

<style scoped>
.lead-drawer { box-sizing: border-box; margin: 0 0 0 auto; inset: 0 0 0 auto; width: min(600px, 100vw); height: 100%; max-width: none; max-height: none; padding: 0; border: 0; color: var(--text); }
.lead-drawer:not([open]) { display: none; }
.lead-drawer::backdrop { background: var(--scrim); }
.lead-drawer .scroll { min-height: 0; overscroll-behavior: contain; }
.lead-heading { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.lead-drawer h3 { font-size: 14px; margin: 0 0 8px; }
.lead-drawer p { margin: 0; }
.lead-drawer section { overflow-wrap: anywhere; }
.lead-need { font-size: 17px; font-weight: 650; white-space: pre-wrap; }
blockquote { margin: 0; padding: 10px 14px; border-left: 3px solid var(--accent); border-radius: 0 8px 8px 0; background: var(--panel-2); white-space: pre-wrap; user-select: text; }
mark { color: var(--text); background: var(--mark); box-shadow: inset 0 -2px var(--accent); }
.lead-drawer .lead-reason { margin: 8px 0; }
.score-panel { display: flex; align-items: center; gap: 14px; }
.score-panel > :first-child { flex: none; }
.score-breakdown { margin-top: 8px; border: 1px solid var(--border); border-radius: 8px; padding: 8px 12px; }
.score-breakdown summary { cursor: pointer; }
.breakdown-row { display: grid; grid-template-columns: 5.5em minmax(0, 1fr) 4em; align-items: center; gap: 8px; padding: 5px 0; }
.breakdown-row progress { width: 100%; accent-color: var(--accent); }
.lead-origin { display: flex; flex-wrap: wrap; gap: 4px 12px; margin-bottom: 8px; color: var(--muted); }
.lead-drawer footer { justify-content: space-between; }
</style>
