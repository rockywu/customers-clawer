<script setup lang="ts">
import { computed } from 'vue';
import Avatar from '../Avatar.vue';
import RunTimeline from '../RunTimeline.vue';
import { MODES, PLATFORMS, WEEK, hm, midnight, occurrences, ruleText, when } from '../model';
import { useWorkspace } from '../useWorkspace';

const { accounts, busy, clock, data, patch, query, scheduled, schedules, toggleSchedule } = useWorkspace();
const scheduleTabs = [
	['list', '规则列表'],
	['week', '未来 7 天'],
	['history', '运行记录'],
] as const;
const scheduleView = computed(() => scheduleTabs.find(([key]) => key === query.value.view)?.[0] || 'list');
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
</script>

<template>
	<div class="toolbar">
		<div class="seg" role="group" aria-label="定时视图">
			<button
				v-for="[key, label] in scheduleTabs"
				:key="key"
				:aria-pressed="scheduleView === key"
				@click="patch({ view: key === 'list' ? '' : key })"
			>
				{{ label }}
			</button>
		</div>
		<span class="muted small"
			>定时规则只保存在这台电脑上，不会上传。软件开着（可在托盘里）且已登录时才会自动执行。</span
		>
		<div class="right">
			<button class="btn primary" @click="patch({ edit: 'new' })">新建定时</button>
		</div>
	</div>
	<section v-if="scheduleView === 'list'" class="card">
		<div class="list">
			<div
				v-for="item in data.schedules"
				:key="item.id"
				class="row"
				style="padding: 16px 20px"
				tabindex="0"
				@click="patch({ edit: item.id })"
				@keydown.enter.self="patch({ edit: item.id })"
			>
				<button
					class="switch"
					role="switch"
					:aria-checked="item.enabled"
					:aria-label="'启用 ' + item.name"
					:disabled="busy"
					@click.stop="toggleSchedule(item)"
				></button>
				<div class="main-col">
					<div style="display: flex; gap: 8px; align-items: center; flex-wrap: wrap">
						<b>{{ item.name }}</b
						><span class="tag">{{ PLATFORMS[item.platform] }} · {{ MODES[item.mode] }}</span>
					</div>
					<p class="muted small ellipsis">
						{{ ruleText(item.rule, clock)
						}}{{ item.jitter ? ` · 随机延后 0–${item.jitter} 分钟` : '' }} · {{ item.source }} · 目标
						{{ item.target }} 人
					</p>
				</div>
				<div class="hide-sm" style="display: flex">
					<span
						v-for="id in item.accounts"
						:key="id"
						:title="accounts[id]?.name"
						style="margin-left: -8px; border: 2px solid var(--panel); border-radius: 50%"
						><Avatar v-if="accounts[id]" v-bind="accounts[id]" :size="28"
					/></span>
				</div>
				<div style="min-width: 170px; text-align: right" class="small">
					<div v-if="item.enabled && nextRuns[item.id]">
						下次 <b>{{ when(nextRuns[item.id], clock) }}</b>
					</div>
					<div v-else class="muted">{{ item.enabled ? '没有后续运行' : '已暂停' }}</div>
					<div :class="item.last?.result === 'failed' ? 'bad-text' : 'faint'">
						{{
							item.last
								? `上次 ${when(item.last.at, clock)} · ${item.last.result === 'done' ? '保存 ' + item.last.saved + ' 人' : '部分失败'}`
								: '还没运行过'
						}}
					</div>
				</div>
			</div>
			<p v-if="!data.schedules.length" class="empty">暂无定时规则</p>
		</div>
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
		<div class="body">
			<RunTimeline :runs="data.runs" :now="clock" :accounts="accounts" :schedules="schedules" />
		</div>
	</section>
</template>
