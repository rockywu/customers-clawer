<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import LocalReplies from './LocalReplies.vue';
import Avatar from './Avatar.vue';
import Icon from './Icon.vue';
import LeadScore from './LeadScore.vue';
import LeadSource from './LeadSource.vue';
import WorkspaceFeedback from './WorkspaceFeedback.vue';
import { CONTACT_STATES, contactState, customerKey, highlightLeadComment, leadRegion, leadScore, leadTime } from './leadDisplay';
import { INTENT, MODES, PLATFORMS, fitLevel, taskHref, type Lead } from './model';
import { deliveryLimitCheck } from './taskDisplay';
import { useWorkspace } from './useWorkspace';

const props = defineProps<{ id: string; fromTask?: boolean; results: Lead[] }>();
const emit = defineEmits<{ close: []; select: [id: string] }>();
const { accounts, data, ready, live, busy, browseAccount, stopTask } = useWorkspace();
const editing = ref<Lead>();
const copyMessage = ref('');
const profileJob = ref<number>();
const activeProfile = computed(() => profileJob.value ? data.accounts.find(a => a.browse?.id === profileJob.value) : undefined);
function openProfile() {
	const row = lead.value;
	if (!row?.subject || !row.profile) return;
	void browseAccount(row.account, {kind:'profile', job: row.task, subject: row.subject}, id => profileJob.value = id);
}
const dialog = ref<HTMLDialogElement>();
watch(dialog, element => element?.showModal());
watch(() => props.id, () => { copyMessage.value = ''; });
onBeforeUnmount(() => dialog.value?.close());
const lead = computed(() => data.leads.find(item => String(item.id) === props.id));
const history = computed(() => {
	if (!lead.value) return [];
	const key = customerKey(lead.value);
	return data.leads.filter(item => customerKey(item) === key).sort((a, b) => b.at - a.at);
});
const position = computed(() => {
	const index = props.results.findIndex(item => String(item.id) === props.id);
	if (index >= 0 || !lead.value) return index;
	const key = customerKey(lead.value);
	return props.results.findIndex(item => customerKey(item) === key);
});
const task = computed(() => data.tasks.find(item => item.id === lead.value?.task));
const mode = computed(() => lead.value?.mode ?? task.value?.mode);
const account = computed(() => lead.value ? accounts.value[lead.value.account] : undefined);
const showRegion = computed(() => lead.value?.detail?.commentRegion !== undefined ||
	(account.value?.platform === 'douyin' && (mode.value === 'keyword' || mode.value === 'peer')));
const fit = computed(() => lead.value?.detail?.fit);
const score = computed(() => lead.value ? leadScore(lead.value) : undefined);
const atDeliveryLimit = computed(() => !!lead.value && deliveryLimitCheck(task.value, data.leads)(lead.value));
const comment = computed(() => highlightLeadComment(lead.value?.comment || '未取得原文',
	fit.value?.evidence ? [fit.value.evidence] : [lead.value?.detail?.reason, lead.value?.detail?.demand]));
const breakdown = computed(() => fit.value ? [
	{ label: '业务对象', value: fit.value.object, max: 30 },
	{ label: '本人项目', value: fit.value.project, max: 30 },
	{ label: '行动', value: fit.value.action, max: 40 },
] : []);
function move(offset: number) {
	const item = props.results[position.value + offset];
	if (item && position.value >= 0) emit('select', String(item.id));
}
async function copy(value: string, label: string) {
	const id = props.id;
	try {
		await navigator.clipboard.writeText(value);
		if (id === props.id) copyMessage.value = label + '已复制';
	} catch {
		if (id === props.id) copyMessage.value = '复制失败，请选中文字复制';
	}
}
</script>

<template>
	<dialog ref="dialog" class="drawer lead-drawer" aria-label="客户详情" @cancel.prevent="emit('close')" @click.self="emit('close')">
		<header>
			<Avatar v-if="lead" :name="lead.name" :platform="account?.platform" :size="46" />
			<div class="lead-heading" aria-live="polite">
				<h2>{{ lead?.name || '客户详情' }}</h2>
				<div v-if="lead" class="small muted">
					<template v-if="account">{{ PLATFORMS[account.platform] }} · </template>{{ mode ? MODES[mode] + ' · ' : '' }}任务 #{{ lead.task }}
				</div>
			</div>
			<span v-if="lead && (lead.detail?.delivery || lead.localReply)" class="tag" :class="{ warn: ['blocked', 'unknown'].includes(contactState(lead)), ok: ['verified', 'confirmed'].includes(contactState(lead)) }">{{ CONTACT_STATES[contactState(lead)] }}</span>
			<button class="x" type="button" aria-label="关闭详情" autofocus @click="emit('close')"><Icon name="x" :size="18" /></button>
		</header>
		<div v-if="lead" :key="id" class="scroll">
			<WorkspaceFeedback />
			<section class="original">
				<div class="section-title">
					<h3><Icon name="chat" :size="17" />{{ mode === 'live' ? '直播互动' : '原评论' }}</h3>
					<button v-if="lead.comment" class="text-action small" @click="copy(lead.comment, '原文')"><Icon name="copy" :size="14" />复制原文</button>
				</div>
				<blockquote><template v-for="(part, index) in comment" :key="index"><mark v-if="part.hit">{{ part.text }}</mark><template v-else>{{ part.text }}</template></template></blockquote>
				<dl class="facts" :class="{ paired: !showRegion }">
					<div>
						<dt><Icon name="clock" :size="14" />{{ mode === 'live' ? '互动时间' : '评论发布时间' }}</dt>
						<dd>{{ leadTime(lead.published) }}</dd>
					</div>
					<div v-if="showRegion">
						<dt><Icon name="pin" :size="14" />所在区域</dt>
						<dd :class="{ muted: !lead.detail?.commentRegion }">{{ leadRegion(lead) }}</dd>
					</div>
					<div>
						<dt><Icon name="radar" :size="14" />{{ lead.detail?.observed ? '采集时间' : '任务创建时间' }}</dt>
						<dd>{{ leadTime(lead.at) }}</dd>
					</div>
				</dl>
			</section>
			<section class="analysis">
				<div class="section-title">
					<h3><Icon name="spark" :size="17" />客户需求</h3>
					<span class="tag">{{ INTENT[lead.detail?.score ?? 0] ?? INTENT[0] }}</span>
				</div>
				<p v-if="lead.detail?.demand" class="lead-need">{{ lead.detail.demand }}</p>
				<p v-else class="muted">暂无需求摘要</p>
				<p v-if="lead.detail?.reason" class="lead-reason">{{ lead.detail.reason }}</p>
				<p v-if="lead.detail?.scenario" class="small muted">命中场景 · {{ lead.detail.scenario }}</p>
				<div v-if="score !== undefined && fit" class="score-panel">
					<div class="score-summary">
						<LeadScore :score="score" large />
						<div><strong>{{ fitLevel(score) }}</strong><p class="small muted">匹配门槛 {{ fit.minimum }} 分</p></div>
					</div>
					<div class="breakdown" role="group" aria-label="评分分项">
						<div v-for="part in breakdown" :key="part.label" class="breakdown-row">
							<span>{{ part.label }}</span><progress :value="part.value" :max="part.max" :aria-label="part.label" /><b>{{ part.value }}<span class="muted">/{{ part.max }}</span></b>
						</div>
					</div>
				</div>
				<p v-if="fit?.evidence && fit.evidence !== lead.comment" class="small muted">匹配依据「{{ fit.evidence }}」</p>
				<p v-if="fit" class="small muted">匹配分反映与筛选标准的吻合程度，不代表成交概率。</p>
			</section>
			<section v-if="history.length > 1" class="history" aria-label="客户来源与触达历史">
				<h3><Icon name="clock" :size="17" />全部来源与触达 · {{ history.length }}</h3>
				<button v-for="item in history" :key="item.id" class="history-row" type="button"
					:aria-current="item.id === lead.id" @click="emit('select', String(item.id))">
					<span>#{{ item.task }} · {{ accounts[item.account]?.name || '已移除账号' }} · {{ leadTime(item.at, true) }}</span>
					<span class="tag">{{ CONTACT_STATES[contactState(item)] }}</span>
					<span class="small muted">{{ item.comment }}</span>
				</button>
			</section>
			<section v-if="live && (lead.canEditReply || lead.localReply)">
				<div class="section-title">
					<h3>{{ lead.localReply ? (lead.localReply.channel === 'private_message' ? '本地私信草稿' : '本地评论草稿') : '人工回复' }}</h3>
					<button v-if="lead.canEditReply" type="button" class="text-action" @click="editing = lead">{{ lead.localReply ? '编辑草稿' : '写草稿' }}</button>
				</div>
				<template v-if="lead.localReply">
					<p>{{ lead.localReply.text }}</p>
					<button type="button" class="text-action small" @click="copy(lead.localReply.text, '本地草稿')">复制草稿</button>
					<span class="muted small"> · {{ leadTime(lead.localReply.at) }} · 未发送</span>
				</template>
			</section>
			<LeadSource :lead="lead" :account="account?.name" :at-delivery-limit="atDeliveryLimit" @copy="copy" />
		</div>
		<div v-else class="scroll">
			<WorkspaceFeedback />
			<p class="muted">{{ ready ? '这位客户已不在当前数据中。可以刷新数据后再查看。' : '正在读取客户详情…' }}</p>
		</div>
		<footer v-if="lead">
			<nav v-if="position >= 0 && results.length > 1" aria-label="浏览线索">
				<button class="x" aria-label="上一条" title="上一条" :disabled="position === 0" @click="move(-1)"><Icon name="back" :size="16" /></button>
				<span>{{ position + 1 }} / {{ results.length }}</span>
				<button class="x next" aria-label="下一条" title="下一条" :disabled="position === results.length - 1" @click="move(1)"><Icon name="back" :size="16" /></button>
			</nav>
			<span v-if="copyMessage" class="small muted" role="status">{{ copyMessage }}</span>
			<button v-if="fromTask" type="button" class="btn sm quiet task-link" @click="emit('close')">返回任务</button>
			<a v-else-if="task" class="btn sm quiet task-link" :href="taskHref(lead.task)">查看任务 #{{ lead.task }}</a>
			<button v-if="activeProfile && profileJob" type="button" class="btn sm" :disabled="busy" @click="stopTask(profileJob)">关闭主页窗口</button>
			<button v-else-if="live && lead.subject && lead.profile" type="button" class="btn sm" :disabled="busy || !account || account.removed || account.state === 'running'" @click="openProfile">打开主页</button>
			<button class="btn sm primary" :disabled="!lead.profile" @click="lead.profile && copy(lead.profile, '主页链接')"><Icon name="copy" :size="14" />复制主页</button>
		</footer>
	</dialog>
	<LocalReplies v-if="editing" :leads="[editing]" @close="editing = undefined" />
</template>

<style scoped>
.history-row { width: 100%; display: grid; grid-template-columns: minmax(0,1fr) auto; align-items: center; gap: 6px; padding: 10px; background: transparent; border: 0; border-radius: 8px; color: inherit; text-align: left; cursor: pointer; font: inherit; }
.history-row:hover, .history-row[aria-current=true] { background: var(--accent-soft); }
.history-row span:last-child { grid-column: 1 / -1; }
.history-row span { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.lead-drawer { box-sizing: border-box; margin: 0 0 0 auto; inset: 0 0 0 auto; width: min(624px, 100vw); height: 100%; max-width: none; max-height: none; padding: 0; border: 0; color: var(--text); }
.lead-drawer:not([open]) { display: none; }
.lead-drawer::backdrop { background: var(--scrim); }
.lead-drawer .scroll { min-height: 0; gap: 20px; user-select: text; -webkit-user-select: text; }
.lead-heading { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.lead-heading h2 { font-size: 19px; margin-bottom: 2px; }
.lead-drawer header > .tag { white-space: normal; max-width: 40%; }
.lead-drawer :deep(.section-title), .lead-drawer :deep(h3), .lead-drawer :deep(.text-action), dt, nav, .score-summary { display: flex; align-items: center; gap: 7px; }
.lead-drawer :deep(.section-title) { justify-content: space-between; margin-bottom: 10px; }
.lead-drawer :deep(h3) { font-size: 15px; }
.lead-drawer :deep(h3 svg) { color: var(--accent-text); }
.original { padding: 16px 18px; border: 1px solid var(--line-2); border-radius: 14px; background: linear-gradient(115deg, rgba(var(--accent-rgb), .065), transparent 78%), var(--panel-2); }
blockquote { margin: 10px 0 16px; font-size: 18px; font-weight: 550; line-height: 1.65; white-space: pre-wrap; }
mark { color: inherit; background: var(--mark); border-radius: 3px; }
.facts { display: grid; grid-template-columns: 1fr .7fr 1fr; margin: 0; padding-top: 13px; border-top: 1px solid var(--line-2); }
.facts.paired { grid-template-columns: 1fr 1fr; }
.facts div + div { border-left: 1px solid var(--line-2); padding-left: 18px; }
dt { color: var(--muted); font-size: 12px; }
dd { margin: 4px 0 0; font-weight: 600; font-variant-numeric: tabular-nums; }
.lead-need { font-size: 17px; font-weight: 650; }
.analysis p { white-space: pre-wrap; }
.analysis p + p, .score-panel + p { margin-top: 6px; }
.lead-reason { line-height: 1.7; }
.score-panel { display: grid; grid-template-columns: auto 1fr; align-items: center; gap: 24px; margin: 14px 0 10px; padding: 13px 16px; border-radius: 12px; border: 1px solid var(--line-2); }
.score-summary { gap: 12px; }
.score-summary .lead-score { width: 58px; height: 58px; font-size: 19px; }
.breakdown { border-left: 1px solid var(--line-2); padding-left: 22px; display: grid; gap: 6px; }
.breakdown-row { display: grid; grid-template-columns: 4.5em minmax(0, 1fr) 3.5em; align-items: center; gap: 8px; font-size: 12px; }
.breakdown-row progress { width: 100%; height: 6px; appearance: none; accent-color: var(--accent); }
progress::-webkit-progress-bar { background: var(--line-2); border-radius: 5px; }
progress::-webkit-progress-value { background: var(--accent); border-radius: 5px; }
.breakdown-row b, nav { font-variant-numeric: tabular-nums; text-align: right; }
.breakdown-row b span { font-weight: 400; }
nav { gap: 8px; font-size: 13px; }
nav .x { border: 1px solid var(--line-2); color: var(--text); }
nav .next { transform: rotate(180deg); }
.task-link { margin-left: auto; }
</style>
