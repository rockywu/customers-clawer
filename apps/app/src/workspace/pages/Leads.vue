<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import LocalReplies from '../LocalReplies.vue';
import Avatar from '../Avatar.vue';
import Icon from '../Icon.vue';
import LeadSummary from '../LeadSummary.vue';
import LeadDetail from '../LeadDetail.vue';
import LeadScore from '../LeadScore.vue';
import { ARCHIVE, DELIVERY, INTENT, MODES, PLATFORMS, workspaceHref, type Lead } from '../model';
import { CONTACT_STATES, contactState, customerKey, customerSources, LEAD_DAYS, leadDateBounds, leadDateKey, leadDemand, leadTime, leadScore, minimumLeadScore, parseLeadSearch } from '../leadDisplay';
import { taskTitle } from '../taskDisplay';
import { useWorkspace } from '../useWorkspace';

const { accounts, historyPlatforms, clock, data, live, navigate, patch, query, ready } = useWorkspace();
const editing = ref<Lead[]>();
const leadLimit = ref(30);
const searchText = ref('');
const searchMessage = ref('');
const tasks = computed(() => new Map(data.tasks.map(task => [task.id, task])));
const byPublication = computed(() => query.value.time === 'published');
const dateRange = computed(() => leadDateBounds(query.value.day, clock.value));
const minimumFit = computed(() => minimumLeadScore(query.value.min));
const outreach = computed(() => query.value.view === 'outreach');
const view = computed(() => outreach.value ? 'outreach' : 'list');
const channels = { private_message: '私信', comment_reply: '评论回复' } as const;
const filterKeys = ['platform', 'delivery', 'channel', 'day', 'date', 'min', 'intent', 'task', 'account', 'q', 'search'] as const;
const listView = computed(() => outreach.value || query.value.view === 'list' || !!query.value.open || filterKeys.some(key => !!query.value[key]));
const chips = computed(() => filterKeys.flatMap(key => {
	const value = query.value[key];
	if (!value) return [];
	const time = byPublication.value ? '发布' : '采集';
	const day = LEAD_DAYS[value as keyof typeof LEAD_DAYS];
	const label = { platform: PLATFORMS[value as keyof typeof PLATFORMS], delivery: CONTACT_STATES[value as keyof typeof CONTACT_STATES],
		channel: channels[value as keyof typeof channels], day: day && time + ' · ' + day, date: time + ' · ' + value, min: minimumFit.value ? `${minimumFit.value} 分以上` : undefined,
		intent: INTENT[Number(value)], task: `任务 #${value}`, account: accounts.value[value]?.name ?? '已移除的账号', q: `提到：${value.replaceAll(',', '、')}`, search: `搜索：${value}` }[key];
	return label ? [{ key, label }] : [];
}));
const examples = ['今天 80 分以上的客户', '最近 3 天问报价的', '本周找设计师的客户'];
watch(() => query.value.ask, value => { searchText.value = value ?? ''; searchMessage.value = ''; }, { immediate: true });
watch([view, byPublication, ...filterKeys.map(key => () => query.value[key])], () => { leadLimit.value = 30; });
function search(text: string) {
	const parsed = parseLeadSearch(text, { tasks: [...new Set([...data.tasks.map(task => task.id), ...data.leads.map(lead => lead.task)])], accounts: data.accounts });
	if (!Object.keys(parsed).length) {
		searchMessage.value = '没能找到支持的筛选条件。可以说日期、最低分、任务编号、账号名称或用引号指定关键词。';
		return;
	}
	searchMessage.value = '';
	navigate('leads', { ...parsed, time: query.value.time, min: parsed.min === undefined ? undefined : String(parsed.min), view: view.value, ask: text.trim() });
}
function removeCondition(key: string) { patch({ [key]: undefined, view: view.value }); }
function updateFilter(key: string, value: string) {
	patch({ [key]: value, ...(key === 'platform' ? { account: '', task: '' } : key === 'account' ? { task: '' } : key === 'date' ? { day: '' } : key === 'day' ? { date: '' } : {}), view: view.value });
}
const visibleAccounts = computed(() => data.accounts.filter(account => !query.value.platform || account.platform === query.value.platform));
function matchAccount(id: string) {
	return (!query.value.account || query.value.account === id) && (!query.value.platform || accounts.value[id]?.platform === query.value.platform);
}
const taskOptions = computed(() => {
	const ids = new Set(data.tasks.filter(task => matchAccount(task.account)).map(task => task.id));
	for (const lead of data.leads) if (matchAccount(lead.account)) ids.add(lead.task);
	return [...ids];
});
const matchesBySource = computed(() => {
	const search = query.value.search?.trim().toLowerCase();
	const words = (query.value.q ?? '').split(/[,，、]/).map(word => word.trim().toLowerCase()).filter(Boolean);
	const time = (lead: Lead) => byPublication.value ? Date.parse(lead.published ?? '') : lead.at;
	const matches = data.leads.filter(
		(lead) =>
			(!outreach.value || !!lead.detail?.delivery || !!lead.localReply) &&
			(!query.value.delivery || contactState(lead) === query.value.delivery) &&
			(!query.value.channel || (lead.localReply?.channel ?? lead.detail?.channel) === query.value.channel) &&
			(!query.value.intent || String(lead.detail?.score ?? 0) === query.value.intent) &&
			(!minimumFit.value || (leadScore(lead) ?? 0) >= minimumFit.value) &&
			(!search || [lead.name, lead.localReply?.text, lead.detail?.draft, lead.detail?.receipt, lead.detail?.commentRegion, lead.entry, lead.comment, lead.source, lead.commentId, lead.detail?.title, lead.detail?.demand, lead.detail?.scenario]
				.some(value => value?.toLowerCase().includes(search))) &&
			(!words.length || [lead.comment, lead.detail?.demand, lead.detail?.reason].some(value => {
				const text = value?.toLowerCase();
				return text && words.some(word => text.includes(word));
			})) &&
			matchAccount(lead.account) &&
			(!query.value.task || String(lead.task) === query.value.task) &&
			(!query.value.date || leadDateKey(time(lead)) === query.value.date) &&
			(!dateRange.value || (time(lead) >= dateRange.value[0] && time(lead) < dateRange.value[1])),
	);
	// Keep undated comments visible at the end of the unfiltered list.
	if (byPublication.value) matches.sort((a, b) => (time(b) || 0) - (time(a) || 0));
	return matches;
});
const groups = computed(() => customerSources(matchesBySource.value));
const grouped = computed(() => !outreach.value && query.value.group === 'customer');
const filteredLeads = computed(() => grouped.value ? Array.from(groups.value.values(), group => group[0]) : matchesBySource.value);
const selected = ref(new Set<number>());
const selectedRows = computed(() => filteredLeads.value.filter(lead => selected.value.has(lead.id)));
const shown = computed(() => filteredLeads.value.slice(0, leadLimit.value));
const allShown = computed(() => shown.value.length > 0 && shown.value.every(lead => selected.value.has(lead.id)));
watch([view, grouped, byPublication, ...filterKeys.map(key => () => query.value[key])], () => selected.value.clear());
function toggleShown() {
	const remove = allShown.value;
	for (const lead of shown.value) {
		if (remove) selected.value.delete(lead.id);
		else selected.value.add(lead.id);
	}
}
function openRow(event: MouseEvent, lead: Lead) {
	if ((event.target as HTMLElement).closest('a, input, label, button')) return;
	(event.currentTarget as HTMLElement).querySelector('a')?.focus({ preventScroll: true });
	patch({ open: String(lead.id) });
}
const sentinel = ref<HTMLElement>();
const autoLoad = 'IntersectionObserver' in window;
function loadMore() {
	leadLimit.value = Math.min(leadLimit.value + 30, filteredLeads.value.length);
}
watch(sentinel, (element, _, cleanup) => {
	if (!element || !autoLoad) return;
	const observer = new IntersectionObserver(
		([entry]) => {
			if (entry.isIntersecting && entry.target === sentinel.value) loadMore();
		},
		{ root: element.closest('main'), rootMargin: '160px 0px' },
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
	const rows = (selectedRows.value.length ? selectedRows.value : filteredLeads.value).map((lead) =>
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
			lead.detail?.observed ? new Date(lead.at).toISOString() : '',
			lead.detail?.fit?.version ?? '',
			lead.detail?.fit?.minimum ?? '',
			lead.detail?.fit?.total ?? '',
			lead.detail?.fit?.object ?? '',
			lead.detail?.fit?.project ?? '',
			lead.detail?.fit?.action ?? '',
			lead.detail?.fit?.evidence ?? '',
			lead.detail?.channel ? channels[lead.detail.channel as keyof typeof channels] ?? '' : '',
			lead.detail?.receipt ?? '',
			lead.confirmedAt ? new Date(lead.confirmedAt).toISOString() : '',
			lead.localReply?.text ?? '',
			lead.localReply ? channels[lead.localReply.channel] : '',
			lead.localReply ? new Date(lead.localReply.at).toISOString() : '',
			lead.detail?.commentRegion ?? '',
		]
			.map(cells)
			.join(','),
	);
	const url = URL.createObjectURL(
		new Blob(
			[
				'\ufeff昵称,原评论,主页,任务来源,作品标题,作品或直播间地址,内容编号,评论编号,评论发布时间,意向,客户需求,判断依据,场景,回复内容,回复状态,归档状态,平台账号,任务,采集时间,画像版本,最低匹配分,匹配分,业务对象,本人项目,行动,匹配依据,触达方式,平台回执,人工核实已发送时间,本地草稿,本地方式,本地编辑时间,所在区域\n',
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
	<div class="lead-navigation">
		<div class="seg" role="group" aria-label="查看线索">
			<a :class="{ active: !listView }" href="#/leads">汇总</a>
			<a :class="{ active: listView && !outreach }" href="#/leads?view=list">客户列表</a>
			<a :class="{ active: outreach }" href="#/leads?view=outreach">触达记录</a>
		</div>
		<span v-if="outreach && live" class="small muted">本机今日触达 {{ data.deliveryUsed ?? 0 }} / 50 人 · 按北京时间统计，待核实占用额度</span>
		<span v-else class="small muted">共 {{ data.leads.length }} 条线索</span>
	</div>
	<section class="card lead-search" :class="{ compact: listView }">
		<div v-if="!listView" class="search-heading"><span class="search-icon"><Icon name="spark" :size="22" /></span><div><h2>想找哪些客户？直接问</h2><p class="small muted">一句话转换成筛选条件，只查询已有客户，不重新分析或发送消息。</p></div></div>
		<form class="search-form" @submit.prevent="search(searchText)">
			<Icon name="search" :size="18" /><input v-model="searchText" maxlength="200" placeholder="例如：今天 80 分以上、问过报价的客户" aria-label="用一句话找客户" />
			<button type="submit" class="btn primary sm">搜索客户</button>
		</form>
		<p v-if="searchMessage" class="small warn-text" role="status">{{ searchMessage }}</p>
		<div v-else-if="!listView" class="search-examples"><span class="small muted">试试：</span><button v-for="example in examples" :key="example" class="btn sm quiet" @click="search(example)">{{ example }}</button></div>
	</section>
	<LeadSummary v-if="!listView" />
	<template v-else>
	<section class="card lead-filters">
	<div class="lead-toolbar contact-toolbar">
		<select class="input select-inline" aria-label="按平台筛选" :value="query.platform ?? ''" @change="updateFilter('platform', ($event.target as HTMLSelectElement).value)">
			<option value="">全部平台</option>
			<option v-for="(name, platform) in historyPlatforms" :key="platform" :value="platform">{{ name }}</option>
		</select>
		<select class="input select-inline" aria-label="按触达状态筛选" :value="query.delivery ?? ''" @change="updateFilter('delivery', ($event.target as HTMLSelectElement).value)">
			<option value="">全部触达状态</option>
			<template v-for="(name, key) in CONTACT_STATES" :key="key">
				<option v-if="!outreach || key !== 'untouched'" :value="key">{{ name }}</option>
			</template>
		</select>
		<select class="input select-inline" aria-label="按触达方式筛选" :value="query.channel ?? ''" @change="updateFilter('channel', ($event.target as HTMLSelectElement).value)">
			<option value="">全部方式</option>
			<option v-for="(name, key) in channels" :key="key" :value="key">{{ name }}</option>
		</select>
		<label v-if="!outreach" class="small"><input type="checkbox" :checked="grouped" @change="patch({ view: 'list', group: grouped ? undefined : 'customer' })" /> 按客户合并</label>
		<span v-if="grouped" class="small muted">每人显示排序最前的一条，详情可查全部来源</span>
		<span v-if="outreach" class="small muted">按来源逐条展示，时间筛选依据为采集或发布时间</span>
	</div>
	<div class="lead-toolbar">
		<div class="seg date-seg" role="group" aria-label="时间范围">
			<select aria-label="日期筛选依据" :value="byPublication ? 'published' : ''" @change="updateFilter('time', ($event.target as HTMLSelectElement).value)">
				<option value="">按采集</option>
				<option value="published">按发布</option>
			</select>
			<button type="button" :aria-pressed="!query.day && !query.date" @click="updateFilter('day', '')">全部</button>
			<button v-for="(label, day) in LEAD_DAYS" :key="day" type="button" :aria-pressed="query.day === day && !query.date" @click="updateFilter('day', day)">{{ label }}</button>
		</div>
		<input
			:value="query.search ?? ''" class="input select-inline lead-keyword" type="search" placeholder="搜索昵称、区域、评论或作品" aria-label="搜索线索"
			@input="updateFilter('search', ($event.target as HTMLInputElement).value)"
		/>
		<input class="input minimum-fit" type="number" min="1" max="100" :value="query.min ?? ''" placeholder="最低匹配分" aria-label="最低匹配分" @input="updateFilter('min', ($event.target as HTMLInputElement).value)" />
		<select class="input select-inline" :value="query.intent ?? ''" aria-label="按意向筛选" @change="updateFilter('intent', ($event.target as HTMLSelectElement).value)">
			<option value="">全部意向</option>
			<option v-for="(label, i) in INTENT" :value="String(i)" :key="i">{{ label }}</option>
		</select>
		<select
			class="input select-inline"
			:value="query.account ?? ''"
			aria-label="按账号筛选"
			@change="updateFilter('account', ($event.target as HTMLSelectElement).value)"
		>
			<option value="">全部账号</option>
			<option v-for="a in visibleAccounts" :key="a.id" :value="a.id">
				{{ PLATFORMS[a.platform] }} · {{ a.name }}
			</option>
		</select>
		<select
			class="input select-inline"
			:value="query.task ?? ''"
			aria-label="按任务筛选"
			@change="updateFilter('task', ($event.target as HTMLSelectElement).value)"
		>
			<option value="">全部任务</option>
			<option
				v-for="id in taskOptions" :key="id" :value="id"
			>
				#{{ id }}{{ tasks.has(id) ? ` · ${MODES[tasks.get(id)!.mode]}` : '' }}
			</option>
		</select>
		<input
			class="input select-inline"
			type="date"
			:value="query.date ?? ''"
			aria-label="按日期筛选"
			@change="updateFilter('date', ($event.target as HTMLInputElement).value)"
		/>
		<div class="lead-toolbar-end">
			<span class="muted small">{{ groups.size }} 位客户 · {{ matchesBySource.length }} 条记录</span>
			<button v-if="live && selectedRows.length" class="btn" @click="editing = selectedRows">编辑草稿</button>
			<button class="btn" :disabled="!live || !filteredLeads.length" @click="exportLeads">
				{{ selectedRows.length ? '导出选中 ' + selectedRows.length + ' 条' : '导出表格' }}
			</button>
		</div>
	</div>
	<div v-if="chips.length" class="lead-chips"><span class="small muted">{{ query.ask ? '搜索条件' : '当前条件' }}</span><span v-for="chip in chips" :key="chip.key" class="lead-chip">{{ chip.label }}<button type="button" :aria-label="`去掉条件：${chip.label}`" @click="removeCondition(chip.key)"><Icon name="x" :size="13" /></button></span><a class="text-action small" :href="workspaceHref('leads', { view })">清空</a></div>
	</section>
	<section class="card lead-list">
		<table class="lead-table" aria-label="客户列表">
			<colgroup><col class="check-col"/><col class="score-col"/><col class="customer-col"/><col class="demand-col"/><col class="comment-col"/><col class="delivery-col"/><col class="task-col"/><col class="account-col"/><col class="time-col"/></colgroup>
			<thead><tr><th><input type="checkbox" aria-label="全选已显示的记录" :checked="allShown" :disabled="!shown.length" @change="toggleShown" /></th><th>分数</th><th>客户 / 所在区域</th><th>客户需求</th><th>{{ outreach ? '回复内容' : '原评论' }}</th><th>触达状态</th><th>来源任务</th><th>账号</th><th>发布时间 / 采集时间</th></tr></thead>
			<tbody>
				<tr v-for="lead in shown" :key="lead.id" @click="openRow($event, lead)">
					<td><input type="checkbox" v-model="selected" :value="lead.id" :aria-label="'选择 ' + lead.name + ' 任务 #' + lead.task" /></td>
					<td><LeadScore v-if="leadScore(lead) !== undefined" :score="leadScore(lead)!" /><span v-else class="tag">{{ INTENT[lead.detail?.score ?? 0] ?? INTENT[0] }}</span></td>
					<td>
						<a class="customer-link" :href="workspaceHref('leads', { ...query, open: String(lead.id) })" :title="lead.name">
							<Avatar :name="lead.name" :size="28" />
							<span class="customer-identity">
								<b>{{ lead.name }}<template v-if="grouped && (groups.get(customerKey(lead))?.length ?? 0) > 1"> · {{ groups.get(customerKey(lead))?.length }} 条</template></b>
								<span v-if="lead.detail?.commentRegion" class="small muted area" :title="'所在区域 · ' + lead.detail.commentRegion">
									<Icon name="pin" :size="12" />{{ lead.detail.commentRegion }}
								</span>
							</span>
						</a>
					</td>
					<td class="lead-need-cell" :title="leadDemand(lead)">{{ leadDemand(lead) }}</td>
					<td v-if="outreach" :title="lead.localReply?.text ?? lead.detail?.draft">{{ lead.localReply?.text || lead.detail?.draft || '—' }}</td>
					<td v-else class="muted" :title="lead.comment">{{ lead.comment }}</td>
					<td><span class="tag" :class="{ warn: contactState(lead) === 'unknown', ok: ['verified','confirmed'].includes(contactState(lead)) }">{{ CONTACT_STATES[contactState(lead)] }}</span>
						<span v-if="lead.localReply" class="small muted task-label">{{ channels[lead.localReply.channel] }}</span>
						<span v-else-if="lead.detail?.channel" class="small muted task-label">{{ channels[lead.detail.channel as keyof typeof channels] }}</span>
					</td>
					<td :title="tasks.has(lead.task) ? taskTitle(tasks.get(lead.task)!) : ''">#{{ lead.task }}<span v-if="tasks.has(lead.task)" class="small muted task-label">{{ taskTitle(tasks.get(lead.task)!) }}</span></td>
					<td :title="accounts[lead.account]?.name">{{ accounts[lead.account]?.name ?? '已移除的账号' }}<span v-if="accounts[lead.account]" class="small muted task-label">{{ PLATFORMS[accounts[lead.account].platform] }}</span></td>
					<td class="small lead-time">
						<span :title="leadTime(lead.published)">{{ lead.mode === 'live' ? '互动' : '发布' }} {{ leadTime(lead.published, true) }}</span>
						<span class="muted task-label" :title="leadTime(lead.at)">{{ lead.detail?.observed ? '采集' : '任务创建' }} {{ leadTime(lead.at, true) }}</span>
					</td>
				</tr>
			</tbody>
		</table>
		<p v-if="!filteredLeads.length" class="empty">{{ ready ? '没有符合条件的客户' : '正在读取线索…' }}</p>
		<div v-else-if="leadLimit < filteredLeads.length" ref="sentinel" :key="leadLimit" class="sentinel">
			<span v-if="autoLoad">正在加载更多…</span>
			<button v-else type="button" class="btn sm" @click="loadMore">加载更多客户</button>
		</div>
		<div v-else class="sentinel">已经到底了</div>
	</section>
	</template>
	<LocalReplies v-if="editing" :leads="editing" @close="editing = undefined" />
	<LeadDetail v-if="query.open !== undefined" :id="query.open" :results="filteredLeads" @select="patch({ open: $event }, true)" @close="patch({ open: undefined })" />
</template>

<style scoped>
.lead-navigation, .lead-toolbar, .lead-toolbar-end, .lead-chips, .search-examples { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.lead-navigation { justify-content: space-between; }
.lead-navigation .seg a { padding: 5px 14px; border-radius: 6px; color: var(--muted); }
.lead-navigation .seg a:is(.active, :hover) { color: var(--accent-text); background: var(--accent-soft); }
.lead-search { padding: 20px 22px; display: grid; gap: 14px; background: radial-gradient(ellipse at top left, var(--accent-soft), transparent 55%), var(--panel); }
.lead-search.compact { padding: 12px 16px; }
.search-heading { display: flex; align-items: center; gap: 12px; }
.search-heading h2 { font-size: 16px; }
.search-heading p, .lead-search > p { margin: 0; }
.search-icon { display: grid; place-items: center; width: 40px; height: 40px; border-radius: 12px; color: var(--accent-text); background: var(--accent-soft); }
.search-form { display: flex; align-items: center; gap: 12px; padding: 7px 8px 7px 14px; border: 1px solid var(--line-2); border-radius: 10px; background: var(--field); color: var(--accent-text); }
.search-form input { flex: 1; min-width: 0; padding: 6px 0; background: transparent; border: none; color: var(--text); font: inherit; }
.search-form input:focus { outline: none; }
.search-form:focus-within { outline: 1px solid var(--accent); }
.lead-filters { padding: 12px 16px; }
.lead-toolbar { gap: 6px; }
.date-seg select { background: var(--panel-solid); color: var(--text); border: 1px solid var(--line-2); border-radius: 6px; font: inherit; padding: 3px 4px; cursor: pointer; }
.date-seg button { padding-inline: 5px; white-space: nowrap; }
.lead-toolbar .input { max-width: 134px; min-width: 0; padding: 7px 8px; }
.lead-toolbar .lead-keyword { flex: 1 1 150px; min-width: 150px; max-width: none; }
.lead-toolbar .minimum-fit { width: 105px; }
.lead-toolbar-end { margin-left: auto; gap: 8px; flex-wrap: nowrap; white-space: nowrap; }
.lead-toolbar-end .btn { padding: 7px 10px; }
@media (min-width: 1360px) and (max-width: 1550px) {
	.lead-toolbar:not(.contact-toolbar) { gap: 4px; }
	.contact-toolbar .input { max-width: 114px; }
	.date-seg { gap: 1px; }
	.date-seg select, .date-seg button { padding-inline: 2px; }
	.lead-toolbar:not(.contact-toolbar) .input, .date-seg select, .date-seg button, .lead-toolbar-end .btn { font-size: 12px; }
	.lead-toolbar:not(.contact-toolbar) .input { max-width: 94px; padding-inline: 4px; }
	.lead-toolbar:not(.contact-toolbar) .input[type='date'] { max-width: 98px; }
	.lead-toolbar:not(.contact-toolbar) .lead-keyword { max-width: none; min-width: 172px; flex-basis: 172px; }
	.lead-toolbar .minimum-fit { width: 82px; }
	.lead-toolbar-end { gap: 5px; }
	.lead-toolbar-end .btn { padding-inline: 6px; }
}
.lead-chips { border-top: 1px solid var(--line); padding-top: 10px; margin-top: 10px; }
.lead-chip { display: inline-flex; align-items: center; gap: 7px; padding: 3px 7px 3px 10px; border-radius: 7px; background: var(--accent-soft); color: var(--accent-text); overflow-wrap: anywhere; max-width: 100%; }
.lead-chip button { display: grid; place-items: center; flex: none; padding: 3px; color: inherit; border: 0; border-radius: 4px; background: transparent; cursor: pointer; }
.lead-chip button:hover { background: var(--panel-hi); }
.lead-list { overflow-x: auto; }
.lead-table { width: 100%; table-layout: fixed; border-collapse: collapse; }
.contact-toolbar { margin-bottom: 10px; }
.contact-toolbar label { display: inline-flex; align-items: center; gap: 5px; }
.lead-table { min-width: 990px; }
.check-col { width: 36px; }
.delivery-col { width: 108px; }
.score-col { width: 72px; }
.customer-col { width: max(144px, 16%); }
.task-col { width: 13%; }
.account-col { width: 13%; }
.time-col { width: 166px; }
.lead-table :is(th, td) { padding: 10px clamp(6px, 1vw, 18px); text-align: left; border-bottom: 1px solid var(--border); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.lead-table th { font-size: 12px; color: var(--muted); font-weight: 500; }
.lead-table tbody tr { cursor: pointer; }
.lead-table tbody tr:hover, .lead-table tbody tr:focus-within { background: var(--accent-soft); }
.customer-link { display: flex; align-items: center; gap: 8px; color: var(--text); min-width: 0; }
.lead-table tr:hover .customer-link { color: var(--accent-text); }
.customer-identity { min-width: 0; }
.area { display: flex; align-items: center; gap: 4px; }
.customer-link b, .task-label { display: block; overflow: hidden; text-overflow: ellipsis; }

.lead-need-cell { font-weight: 600; }
.lead-time { font-variant-numeric: tabular-nums; }

</style>
