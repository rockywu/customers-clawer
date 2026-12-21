<script setup lang="ts">
import { computed } from 'vue';
import Icon from './Icon.vue';
import LeadScore from './LeadScore.vue';
import { HIGH_LEAD_SCORE, leadDateBounds, leadDateKey, leadDemand, leadLocalDay, leadScore, leadStats } from './leadDisplay';
import { workspaceHref, type Lead } from './model';
import { taskTitle, taskWhen } from './taskDisplay';
import { useWorkspace } from './useWorkspace';

const { accounts, clock, data } = useWorkspace();
const todayStart = computed(() => +leadLocalDay(clock.value));
const tomorrowStart = computed(() => +leadLocalDay(clock.value, 1));
const todayLeads = computed(() => data.leads.filter(lead => lead.at >= todayStart.value && lead.at < tomorrowStart.value));
const today = computed(() => leadStats(todayLeads.value));
const weekCount = computed(() => {
	const [start, end] = leadDateBounds('week', clock.value)!;
	return data.leads.filter(lead => lead.at >= start && lead.at < end).length;
});
const days = computed(() => {
	const byDate = new Map<string, Lead[]>();
	const start = +leadLocalDay(clock.value, -6);
	for (const lead of data.leads) {
		if (lead.at < start || lead.at >= tomorrowStart.value) continue;
		const key = leadDateKey(lead.at);
		const group = byDate.get(key);
		if (group) group.push(lead);
		else byDate.set(key, [lead]);
	}
	return Array.from({ length: 7 }, (_, index) => {
		const date = leadLocalDay(clock.value, index - 6);
		const key = leadDateKey(date);
		return { ...leadStats(byDate.get(key) ?? []), key, label: index === 6 ? '今天' : index === 5 ? '昨天' : `${date.getMonth() + 1}/${date.getDate()}` };
	});
});
const biggestDay = computed(() => Math.max(1, ...days.value.map(day => day.count)));
const distribution = computed(() => {
	const bins = [{ label: '0–59', count: 0 }, { label: '60–69', count: 0 }, { label: '70–79', count: 0 }, { label: '80–89', count: 0 }, { label: '90–100', count: 0 }];
	for (const lead of todayLeads.value) {
		const score = leadScore(lead);
		if (score !== undefined) bins[Math.min(4, Math.max(0, Math.floor(score / 10) - 5))].count++;
	}
	return bins;
});
const biggestBin = computed(() => Math.max(1, ...distribution.value.map(bin => bin.count)));
const runs = computed(() => {
	const grouped = new Map<number, Lead[]>();
	const tasks = new Map(data.tasks.map(task => [task.id, task]));
	for (const lead of data.leads) {
		const group = grouped.get(lead.task);
		if (group) group.push(lead);
		else grouped.set(lead.task, [lead]);
	}
	return Array.from(grouped, ([id, leads]) => {
		const task = tasks.get(id);
		const latest = leads.reduce((latest, lead) => lead.at > latest.at ? lead : latest);
		let best: { lead: Lead; score: number } | undefined;
		for (const lead of leads) {
			const score = leadScore(lead);
			if (score !== undefined && (!best || score > best.score)) best = { lead, score };
		}
		return { id, task, best, ...leadStats(leads), at: task?.created ?? latest.at, account: accounts.value[task?.account ?? latest.account]?.name };
	}).sort((left, right) => right.at - left.at);
});
const delta = computed(() => today.value.count - days.value[5].count);
</script>

<template>
	<div class="lead-kpis" role="group" aria-label="线索汇总">
		<a class="card lead-kpi" :href="workspaceHref('leads', { view: 'list', day: 'today' })">
			<span>今天新增</span><strong>{{ today.count }}</strong>
			<small>{{ delta === 0 ? '与昨天持平' : `比昨天${delta > 0 ? '多' : '少'} ${Math.abs(delta)} 位` }}</small>
		</a>
		<a class="card lead-kpi" :href="workspaceHref('leads', { view: 'list', day: 'today', min: String(HIGH_LEAD_SCORE) })">
			<span>今天 {{ HIGH_LEAD_SCORE }} 分以上</span><strong class="high-text">{{ today.high }}</strong>
			<small v-if="today.count">占今天新增的 {{ Math.round(today.high / today.count * 100) }}%</small><small v-else>今天还没有新增客户</small>
		</a>
		<div class="card lead-kpi">
			<span>今天平均分</span><strong>{{ today.average ?? '—' }}</strong><small>{{ today.scored ? `按 ${today.scored} 位有分客户计算` : '暂无有分客户' }}</small>
		</div>
		<a class="card lead-kpi" :href="workspaceHref('leads', { view: 'list', day: 'week' })">
			<span>本周新增</span><strong>{{ weekCount }}</strong><small>从本周周一开始统计</small>
		</a>
	</div>
	<div class="lead-charts">
		<section class="card lead-chart">
			<header><h2>最近 7 天</h2><div class="chart-legend small"><span><i class="high"></i>80 分以上</span><span><i class="scored"></i>80 分以下</span><span><i class="unscored"></i>无匹配分</span></div></header>
			<div class="chart-grid days">
				<a v-for="day in days" :key="day.key" :href="workspaceHref('leads', { view: 'list', date: day.key })" :aria-label="`${day.key}：${day.count} 位，${day.high} 位高分`">
					<div class="chart-stack" :style="{ height: `${day.count / biggestDay * 100}%` }">
						<span class="chart-number">{{ day.count }}</span>
						<span class="high" :style="{ flexGrow: day.high }"></span><span class="scored" :style="{ flexGrow: day.scored - day.high }"></span><span class="unscored" :style="{ flexGrow: day.count - day.scored }"></span>
					</div>
					<span class="chart-label">{{ day.label }}</span>
				</a>
			</div>
		</section>
		<section class="card lead-chart">
			<header><h2>今天的匹配分分布</h2><span class="muted small">{{ today.scored ? `${today.scored} 位有分客户` : '暂无匹配分' }}</span></header>
			<div class="chart-grid distribution" aria-label="分数分布">
				<div v-for="bin in distribution" :key="bin.label" :aria-label="`${bin.label} 分：${bin.count} 位`">
					<div class="chart-stack" :style="{ height: `${bin.count / biggestBin * 100}%` }"><span class="chart-number">{{ bin.count }}</span><span class="scored"></span></div>
					<span class="chart-label">{{ bin.label }}</span>
				</div>
			</div>
		</section>
	</div>
	<section class="card lead-runs">
		<header><h2>每次获客</h2><span class="small muted">按来源任务查看保存的客户</span><a class="btn sm quiet" :href="workspaceHref('leads', { view: 'list' })"><Icon name="list" :size="14" />查看全部客户</a></header>
		<table v-if="runs.length">
			<thead><tr><th>时间</th><th>任务</th><th>账号</th><th>保存</th><th>80 分以上</th><th>平均分</th><th>分数最高的客户</th></tr></thead>
			<tbody>
				<tr v-for="run in runs" :key="run.id">
					<td>{{ taskWhen(run.at, clock) }}</td>
					<td><a class="text-action" :href="workspaceHref('leads', { view: 'list', task: String(run.id) })">#{{ run.id }}<span v-if="run.task"> · {{ taskTitle(run.task) }}</span></a></td>
					<td>{{ run.account ?? '已移除的账号' }}</td><td>{{ run.count }}</td><td>{{ run.scored ? run.high : '—' }}</td><td>{{ run.average ?? '—' }}</td>
					<td><span v-if="run.best" class="best-lead"><LeadScore :score="run.best.score" />{{ leadDemand(run.best.lead) }}</span><span v-else class="muted">无匹配分</span></td>
				</tr>
			</tbody>
		</table>
		<p v-else class="empty">暂无获客记录</p>
	</section>
</template>

<style scoped>
.lead-kpis, .lead-charts { display: grid; gap: 16px; }
.lead-kpis { grid-template-columns: repeat(4, minmax(0, 1fr)); }
.lead-kpi { display: grid; padding: 14px 18px; gap: 2px; color: var(--muted); }
.lead-kpi strong { color: var(--text); font: 700 clamp(25px, 2.25vw, 38px)/1.35 var(--mono); }
.lead-kpi .high-text { color: var(--ok-text); }
a.lead-kpi:hover { border-color: var(--accent); }
.lead-charts { grid-template-columns: minmax(0, 1.45fr) minmax(0, 1fr); }
.lead-chart { min-width: 0; padding-bottom: 18px; }
.lead-chart > header, .lead-runs > header { flex-wrap: wrap; }
.lead-chart > header > :last-child:not(h2), .lead-runs > header > a { margin-left: auto; }
.chart-legend { display: flex; gap: 10px; flex-wrap: wrap; color: var(--muted); }
.chart-legend i { display: inline-block; width: 8px; height: 8px; border-radius: 50%; margin-right: 4px; }
.high { background: var(--ok); }
.scored { background: var(--accent); }
.unscored { background: var(--muted); }
.chart-grid { display: grid; gap: clamp(6px, 1.2vw, 24px); height: clamp(115px, 15vh, 175px); margin: 24px 18px 0; }
.chart-grid.days { grid-template-columns: repeat(7, minmax(0, 1fr)); }
.chart-grid.distribution { grid-template-columns: repeat(5, minmax(0, 1fr)); }
.chart-grid > * { position: relative; display: flex; flex-direction: column; justify-content: end; gap: 5px; text-align: center; }
.chart-stack { position: relative; display: flex; flex-direction: column; min-height: 1px; background: var(--border); }
.chart-stack > span:not(.chart-number) { flex-basis: 0; }
.distribution .chart-stack > .scored { flex: 1; }
.chart-number { position: absolute; inset: auto 0 100%; font: 12px/1.5 var(--mono); }
.chart-label { color: var(--muted); font-size: 12px; }
.days a:hover .chart-label { color: var(--accent-text); background: var(--accent-soft); }
.lead-runs table { width: 100%; border-collapse: collapse; table-layout: fixed; }
.lead-runs :is(td, th) { padding: 9px clamp(6px, 1vw, 18px); border-top: 1px solid var(--border); text-align: left; overflow-wrap: anywhere; }
.lead-runs th { color: var(--muted); font-size: 12px; font-weight: 500; }
.lead-runs th:nth-child(2), .lead-runs th:last-child { width: 24%; }
.best-lead { display: flex; align-items: center; gap: 8px; }
.best-lead > :first-child { flex: none; }
@media (max-width: 760px) {
	.lead-kpis, .lead-charts { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@media (max-width: 560px) {
	.lead-charts { grid-template-columns: minmax(0, 1fr); }
}
</style>
