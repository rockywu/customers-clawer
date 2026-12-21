<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import Avatar from '../Avatar.vue';
import LeadSource from '../LeadSource.vue';
import { ARCHIVE, DELIVERY, INTENT, MODES, PLATFORMS, taskHref, when, workspaceHref, type Lead } from '../model';
import { deliveryLimitCheck, taskWhen } from '../taskDisplay';
import { useWorkspace } from '../useWorkspace';

const { accounts, clock, copyLead, data, leadView, live, patch, query, ready } = useWorkspace();
const openedLead = computed(() => data.leads.find(lead => String(lead.id) === query.value.open));
const sourceTask = computed(() => data.tasks.find(task => task.id === openedLead.value?.task));
const atDeliveryLimit = computed(() => deliveryLimitCheck(sourceTask.value, data.leads));
function sourceLabel(lead: Lead) {
	return `${accounts.value[lead.account]?.name ?? '已移除的账号'} 的任务 #${lead.task}`;
}
const { intent, leadLimit, leadSearch, minimumFit } = leadView;
const filteredLeads = computed(() =>
	data.leads.filter(
		(lead) =>
			(!intent.value || String(lead.detail?.score ?? 0) === intent.value) &&
			(!minimumFit.value || (lead.detail?.fit?.total ?? 0) >= minimumFit.value) &&
			(!leadSearch.value.trim() ||
				[
					lead.name,
					lead.entry,
					lead.comment,
					lead.source,
					lead.commentId,
					lead.detail?.title,
					lead.detail?.demand,
					lead.detail?.scenario,
				].some((v) => v?.toLowerCase().includes(leadSearch.value.trim().toLowerCase()))) &&
			(!query.value.account || lead.account === query.value.account) &&
			(!query.value.task || String(lead.task) === query.value.task) &&
			(!query.value.date || fromDate(lead.at) === query.value.date),
	),
);
function fromDate(timestamp: number) {
	const date = new Date(timestamp);
	return [date.getFullYear(), date.getMonth() + 1, date.getDate()]
		.map((part) => String(part).padStart(2, '0'))
		.join('-');
}
const sentinel = ref<HTMLElement>();
watch(sentinel, (element, _, cleanup) => {
	if (!element) return;
	const observer = new IntersectionObserver(
		([entry]) => {
			if (entry.isIntersecting) leadLimit.value += 30;
		},
		{ rootMargin: '160px' },
	);
	observer.observe(element);
	cleanup(() => observer.disconnect());
});
function exportLeads() {
	const cells = (value: string | number) => {
		const raw = String(value);
		const neutral = /^\s*[=+@-]|^[\t\r]/.test(raw) ? "'" + raw : raw;
		return '"' + neutral.replaceAll('"', '""') + '"';
	};
	const rows = filteredLeads.value.map((lead) =>
		[
			lead.name,
			lead.comment,
			lead.profile ?? '',
			lead.entry ?? '',
			lead.detail?.title ?? '',
			lead.source ?? '',
			lead.detail?.contentId ?? '',
			lead.commentId ?? '',
			lead.published ?? '',
			INTENT[lead.detail?.score ?? 0],
			lead.detail?.demand ?? '',
			lead.detail?.reason ?? '',
			lead.detail?.scenario ?? '',
			lead.detail?.draft ?? '',
			lead.detail?.delivery ? DELIVERY[lead.detail.delivery] : '',
			lead.archive ? ARCHIVE[lead.archive] : '',
			accounts.value[lead.account]?.name ?? '',
			lead.task,
			new Date(lead.at).toISOString(),
			lead.detail?.fit?.version ?? '',
			lead.detail?.fit?.minimum ?? '',
			lead.detail?.fit?.total ?? '',
			lead.detail?.fit?.object ?? '',
			lead.detail?.fit?.project ?? '',
			lead.detail?.fit?.action ?? '',
			lead.detail?.fit?.evidence ?? '',
		]
			.map(cells)
			.join(','),
	);
	const url = URL.createObjectURL(
		new Blob(
			[
				'\ufeff昵称,原评论,主页,任务来源,作品标题,作品或直播间地址,内容编号,评论编号,评论发布时间,意向,客户需求,判断依据,场景,回复内容,回复状态,归档状态,平台账号,任务,时间,画像版本,最低匹配分,匹配分,业务对象,本人项目,行动,匹配依据\n',
				rows.join('\n'),
			],
			{
				type: 'text/csv;charset=utf-8',
			},
		),
	);
	const download = document.createElement('a');
	download.href = url;
	download.download = '获客线索.csv';
	download.click();
	setTimeout(() => URL.revokeObjectURL(url), 1000);
}
</script>

<template>
	<section v-if="query.open !== undefined" class="card lead-detail" aria-label="线索详情">
		<header><a class="text-action" :href="workspaceHref('leads', { ...query, open: undefined })">返回线索列表</a></header>
		<div v-if="openedLead" class="lead">
			<Avatar :name="openedLead.name" />
			<div style="min-width: 0">
				<h2>{{ openedLead.name }}</h2>
				<p class="small muted">{{ taskWhen(openedLead.at, clock) }}</p>
				<LeadSource :lead="openedLead" :at-delivery-limit="atDeliveryLimit(openedLead)" />
				<p class="small muted">来自 <a class="text-action" :href="taskHref(openedLead.task)">{{ sourceLabel(openedLead) }}</a></p>
			</div>
			<button class="btn sm" :disabled="!openedLead.profile" @click="copyLead(openedLead)">复制主页</button>
		</div>
		<p v-else class="empty">{{ ready ? '没有找到这条线索' : '正在读取线索…' }}</p>
	</section>
	<template v-else>
	<div class="toolbar" style="flex-wrap: wrap">
		<input
			v-model="leadSearch"
			class="input select-inline"
			type="search"
			size="22" placeholder="搜索昵称、原评论或作品"
			aria-label="搜索线索"
		/>
		<input v-if="data.leads.some(lead => lead.detail?.fit)" class="input" style="width:124px" type="number"
			min="1" max="100" v-model.number="minimumFit" placeholder="最低匹配分" aria-label="最低匹配分" />
		<select class="input select-inline" v-model="intent" aria-label="按意向筛选">
			<option value="">全部意向</option>
			<option v-for="(label, i) in INTENT" :value="String(i)" :key="i">{{ label }}</option>
		</select>
		<select
			class="input select-inline"
			:value="query.account ?? ''"
			aria-label="按账号筛选"
			@change="patch({ account: ($event.target as HTMLSelectElement).value, task: '' })"
		>
			<option value="">全部账号</option>
			<option v-for="a in data.accounts" :key="a.id" :value="a.id">
				{{ PLATFORMS[a.platform] }} · {{ a.name }}
			</option>
		</select>
		<select
			v-if="live"
			class="input select-inline"
			:value="query.task ?? ''"
			aria-label="按任务筛选"
			@change="patch({ task: ($event.target as HTMLSelectElement).value })"
		>
			<option value="">全部任务</option>
			<option
				v-for="task in data.tasks.filter((item) => !query.account || query.account === item.account)"
				:key="task.id"
				:value="task.id"
			>
				#{{ task.id }} · {{ MODES[task.mode] }}
			</option>
		</select>
		<input
			v-if="live"
			class="input select-inline"
			type="date"
			:value="query.date ?? ''"
			aria-label="按日期筛选"
			@change="patch({ date: ($event.target as HTMLInputElement).value })"
		/>
		<span class="muted small">共 {{ filteredLeads.length }} 条</span>
		<div class="right">
			<button class="btn" :disabled="!live || !filteredLeads.length" @click="exportLeads">
				导出表格
			</button>
		</div>
	</div>
	<section class="card">
		<div class="list">
			<div v-for="lead in filteredLeads.slice(0, leadLimit)" :key="lead.id" class="lead">
				<Avatar :name="lead.name" />
				<div style="min-width: 0">
					<b>{{ lead.name }}</b> <span class="faint small">· {{ when(lead.at, clock) }}</span>
					<LeadSource :lead="lead" />
					<p class="muted small">
						来自 <a class="text-action" :href="taskHref(lead.task)">{{ sourceLabel(lead) }}</a>
						<template v-if="accounts[lead.account]"> · {{ PLATFORMS[accounts[lead.account].platform] }}</template>
					</p>
				</div>
				<button class="btn sm" :disabled="!lead.profile" @click="copyLead(lead)">复制主页</button>
			</div>
		</div>
		<p v-if="!filteredLeads.length" class="empty">没有符合条件的线索</p>
		<div
			v-else-if="leadLimit < filteredLeads.length"
			ref="sentinel"
			:key="leadLimit"
			class="sentinel"
		>
			正在加载更多…
		</div>
		<div v-else class="sentinel">已经到底了</div>
	</section>
	</template>
</template>

<style scoped>
.lead-detail > .lead { padding: 16px 20px; }
.lead-detail h2 { overflow-wrap: anywhere; }
</style>
