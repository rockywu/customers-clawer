<script setup lang="ts">
import { computed } from 'vue';
import Avatar from '../Avatar.vue';
import Icon from '../Icon.vue';
import TaskEntry from '../TaskEntry.vue';
import { RUN_STATES, WEEK, hm, midnight, occurrences, ruleText, when, workspaceHref, type Schedule } from '../model';
import { scheduleRunMessage } from '../taskDisplay';
import { useWorkspace } from '../useWorkspace';

const { accounts, busy, clock, data, patch, query, resolveMissed, scheduled, schedules, toggleSchedule } = useWorkspace();
const scheduleTabs = [
	['list', '规则列表'],
	['week', '未来 7 天'],
	['history', '运行记录'],
] as const;
const scheduleView = computed(() => scheduleTabs.find(([key]) => key === query.value.view)?.[0] || 'list');
const history = computed(() => [...data.runs].sort((left, right) => right.at - left.at));
const editHref = (id: string) => workspaceHref('schedules', { ...query.value, new: '', edit: id });
const calendar = computed(() =>
	Array.from({ length: 7 }, (_, index) => {
		const date = new Date(midnight(clock.value, index));
		return {
			date,
			label: `${index === 0 ? '今天' : WEEK[date.getDay()]} · ${date.getMonth() + 1}月${date.getDate()}日`,
			slots: scheduled(+date, midnight(clock.value, index + 1)),
		};
	}),
);
const nextRuns = computed(() =>
	Object.fromEntries(
		data.schedules.map((item) => [
			item.id,
			occurrences(item.rule, +clock.value, midnight(clock.value, 30))[0],
		]),
	),
);
function sourceText(item: Schedule) {
	if (item.mode === 'keyword') return item.source ? `「${item.searchTerms?.join('、') || item.source}」` : '请先编辑并确认搜索词';
	return item.source.replace(/^https?:\/\/(www\.)?/, '') || '未填写链接';
}
</script>

<template>
	<div class="toolbar">
		<div class="seg" role="group" aria-label="查看方式">
			<button
				v-for="[key, label] in scheduleTabs"
				:key="key"
				:aria-pressed="scheduleView === key"
				@click="patch({ view: key === 'list' ? '' : key })"
			>
				{{ label }}
			</button>
		</div>
		<span class="muted small schedule-hint"
			>定时规则只保存在这台电脑上，不会上传。软件开着（可在托盘里）且已登录时才会自动执行。</span
		>
		<button class="btn sm primary schedule-create" @click="patch({ edit: '', new: '1' })"><Icon name="plus" :size="15" /> 新建定时</button>
	</div>
	<div v-if="!data.settings.autorun" class="banner warn schedule-notice">
		<Icon name="alert" :size="18" />
		<p>「自动执行定时任务」已关闭，所有定时规则已暂停。</p>
		<a class="btn sm" href="#/settings">去设置</a>
	</div>
	<section v-if="scheduleView === 'list'" class="card schedule-list" aria-label="定时规则">
			<article
				v-for="item in data.schedules"
				:key="item.id"
				class="schedule-row"
				:aria-label="item.name"
				@click="patch({ edit: item.id })"
			>
				<button
					class="switch"
					role="switch"
					:aria-checked="item.enabled"
					:aria-label="`启用「${item.name}」`"
					:disabled="busy || !item.ai || !item.source"
					@click.stop="toggleSchedule(item)"
				></button>
				<div class="schedule-info">
					<div class="schedule-name">
						<a :href="editHref(item.id)" @click.stop>{{ item.name }}</a>
						<TaskEntry :platform="item.platform" :mode="item.mode" />
					</div>
					<p class="muted small ellipsis" :title="sourceText(item)">
						{{ ruleText(item.rule, clock)
						}}{{ item.jitter ? ` · 随机延后 0–${item.jitter} 分钟` : '' }} · {{ sourceText(item) }} · 目标
						{{ item.target }} 人<template v-if="item.commentRegions?.length"> · 筛选区域 {{ item.commentRegions.join('、') }}</template><template v-if="item.mode !== 'live'"> · {{ item.commentDays ? '近 ' + item.commentDays + ' 天评论' : '旧评论时间规则' }}</template>
					</p>
				</div>
				<div class="schedule-avatars" role="group" aria-label="绑定账号">
					<span
						v-for="id in item.accounts.filter(id => accounts[id] && !accounts[id].removed)"
						:key="id"
						:title="accounts[id].name"
						role="img" :aria-label="accounts[id].name"
						><Avatar :name="accounts[id].name" :size="28" /></span>
				</div>
				<div class="schedule-next small">
					<b v-if="!item.ai" class="warn-text">请补充客户描述</b>
					<template v-else-if="data.settings.autorun && item.enabled && nextRuns[item.id]">
						<span class="muted">下次</span>
						<b class="schedule-next-time">{{ when(nextRuns[item.id], clock) }}</b>
					</template>
					<b v-else class="muted">{{ data.settings.autorun && item.enabled ? '没有后续运行' : '已暂停' }}</b>
					<div :class="item.last?.result === 'failed' ? 'bad-text' : 'muted'" :title="item.last ? scheduleRunMessage(item.last.result, item.last.reason) : undefined">
						{{
							item.last
								? `上次 ${when(item.last.at, clock)} · ${item.last.result === 'failed' ? '部分失败' : (item.last.result === 'done' ? '' : RUN_STATES[item.last.result][0] + '，') + '保存 ' + item.last.saved + ' 人'}`
								: '还没运行过'
						}}
					</div>
				</div>
			</article>
			<p v-if="!data.schedules.length" class="empty">暂无定时规则</p>
	</section>
	<section v-else-if="scheduleView === 'week'" class="card" style="overflow: hidden">
		<header style="padding-bottom: 14px">
			<h2>未来 7 天</h2>
			<span class="sub">浅色为已过去的时间点，点击查看规则</span>
		</header>
		<div class="week">
			<div
				v-for="(day, index) in calendar"
				:key="+day.date"
				class="day"
				:class="{ today: index === 0 }"
			>
				<h4>{{ day.label }}</h4>
				<button
					v-for="{ item, time } in day.slots"
					:key="`${item.id}/${time}`"
					class="slot"
					:class="[item.platform, { past: time < +clock }]"
					@click="patch({ edit: item.id })"
				>
					<b>{{ hm(time) }}</b> {{ item.name }}<br /><span style="opacity: 0.8"
						>{{ item.accounts.length }} 个账号</span
					>
				</button>
				<span v-if="!day.slots.length" class="faint small">无</span>
			</div>
		</div>
	</section>
	<section v-else class="card">
		<header>
			<h2>运行记录</h2>
			<span class="sub">每个时间点、每个账号只会执行一次</span>
		</header>
		<div v-for="run in history" :key="`${run.schedule}/${run.account}/${run.at}`" class="schedule-history-row">
			<time class="small">{{ when(run.at, clock) }}</time>
			<span class="ellipsis">
				<a v-if="schedules[run.schedule]" class="text-action" :href="editHref(run.schedule)">{{ schedules[run.schedule].name }}</a>
				<template v-else>已删除的规则</template>
				<span class="small muted"> · {{ accounts[run.account]?.name ?? '已移除的账号' }}</span>
			</span>
			<span class="small muted ellipsis" :title="scheduleRunMessage(run.state, run.reason)">{{ scheduleRunMessage(run.state, run.reason) }}</span>
			<div class="run-actions">
				<span class="tag" :class="RUN_STATES[run.state][1]">{{ RUN_STATES[run.state][0] }}</span>
				<template v-if="run.state === 'missed'">
					<button v-if="schedules[run.schedule]?.enabled && (schedules[run.schedule].savedAt ?? 0) * 1000 <= run.at"
						class="btn sm" :disabled="busy || accounts[run.account]?.state !== 'ok'" title="仅用本行账号采集一次" @click="resolveMissed(run, false)">补跑</button>
					<button class="btn sm" :disabled="busy" @click="resolveMissed(run, true)">忽略</button>
				</template>
			</div>
		</div>
		<p v-if="!history.length" class="empty">暂无运行记录</p>
	</section>
</template>

<style scoped>
.schedule-hint { flex: 1 1 300px; }
.schedule-create { margin-left: auto; display: inline-flex; align-items: center; gap: 6px; }
.schedule-notice { margin: 0; }
.schedule-row { display: grid; grid-template-columns: 44px minmax(0, 1fr) 120px 190px; gap: 16px; align-items: center; padding: 16px 20px; cursor: pointer; }
.schedule-row + .schedule-row, .schedule-history-row + .schedule-history-row { border-top: 1px solid var(--line); }
.schedule-row:hover, .schedule-row:focus-within { background: var(--accent-soft); }
.schedule-info { min-width: 0; }
.schedule-info p { margin: 4px 0 0; }
.schedule-name { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.schedule-name a { max-width: 100%; overflow-wrap: anywhere; color: var(--text); font-weight: 700; }
.schedule-name a:hover { color: var(--accent-text); }
.schedule-avatars { display: flex; flex-wrap: wrap; align-items: center; padding-left: 8px; }
.schedule-avatars > span { display: flex; margin-left: -8px; border: 2px solid var(--panel-solid); border-radius: 50%; }
.schedule-avatars :deep(.avatar) { border-radius: 50% !important; }
.schedule-next { text-align: right; }
.schedule-next b { display: block; }
.schedule-next-time, .schedule-history-row time { font-family: var(--mono); }
.run-actions { display: flex; align-items: center; gap: 8px; }
.schedule-history-row { display: grid; grid-template-columns: 110px minmax(0, 1fr) minmax(0, 1fr) auto; gap: 12px; align-items: center; padding: 12px 20px; }
@media (max-width: 900px) {
	.schedule-row { grid-template-columns: 38px minmax(0, 1fr) 155px; gap: 10px; }
	.schedule-avatars { grid-column: 2; grid-row: 2; }
	.schedule-next { grid-column: 3; grid-row: 1 / span 2; }
}
</style>
