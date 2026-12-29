<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import Avatar from '../Avatar.vue';
import Icon from '../Icon.vue';
import LeadScore from '../LeadScore.vue';
import TaskEntry from '../TaskEntry.vue';
import TaskRing from '../TaskRing.vue';
import TaskState from '../TaskState.vue';
import { leadDemand, leadScore, leadTime } from '../leadDisplay';
import { ACCOUNT_STATES, midnight, MODES, PLATFORMS, taskHref, workspaceHref, type Account, type Task } from '../model';
import { taskStage, taskTitle, taskWhen } from '../taskDisplay';
import { useWorkspace } from '../useWorkspace';

const { accounts, clock, live, showPreview, data, issues, openAccountFix, ready, running, scheduled, visibleAccounts } = useWorkspace();
const leadsToday = computed(() => visibleAccounts.value.reduce((count, account) => count + account.today, 0));
const commentsRead = computed(() => data.tasks.reduce((count, task) => count + (task.mode === 'live' ? 0 : task.reads), 0));
const runningCount = computed(() => running.value.length);
const interrupted = computed(() => data.tasks.filter(task => task.state === 'failed').sort((left, right) => right.created - left.created));
const unknownDeliveries = computed(() => data.leads.filter(lead => lead.detail?.delivery === 'unknown' && !lead.confirmedAt).length);
const missedRuns = computed(() => data.runs.filter(run => run.state === 'missed').length);
const issueCount = computed(() => issues.value.length + interrupted.value.length + unknownDeliveries.value + missedRuns.value);
const upcoming = computed(() => data.settings.autorun ? scheduled(+clock.value, midnight(clock.value, 3)).slice(0, 6) : []);
const recent = computed(() => [...data.leads].sort((left, right) => right.at - left.at || right.id - left.id).slice(0, 6)
	.map(lead => ({ lead, score: leadScore(lead) })));

const number = new Intl.NumberFormat('zh-CN');
const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
const reducedMotion = ref(motion.matches);
const hudValues = ref([0, 0, 0]);
function updateMotion(event: MediaQueryListEvent) {
	reducedMotion.value = event.matches;
}
onMounted(() => motion.addEventListener('change', updateMotion));
onUnmounted(() => motion.removeEventListener('change', updateMotion));
watch([leadsToday, commentsRead, runningCount, reducedMotion], ([leads, comments, count, reduce], _, onCleanup) => {
	const target = [leads, comments, count];
	const initial = hudValues.value;
	if (reduce || target.every((value, index) => value === initial[index])) {
		hudValues.value = target;
		return;
	}
	const start = performance.now();
	let frame = requestAnimationFrame(step);
	function step(time: number) {
		const fraction = Math.min(1, Math.max(0, (time - start) / 480));
		const progress = 1 - (1 - fraction) ** 3;
		hudValues.value = target.map((value, index) => Math.round(initial[index] + (value - initial[index]) * progress));
		if (fraction < 1) frame = requestAnimationFrame(step);
	}
	onCleanup(() => cancelAnimationFrame(frame));
}, { immediate: true });

const metrics = computed(() => [
	{ label: '今日新客户', icon: 'users', value: leadsToday.value, hint: '今日已保存' },
	{ label: '已读评论', icon: 'leads', value: commentsRead.value, hint: '任务记录累计 · 不含直播弹幕' },
	{ label: '运行中任务', icon: 'radar', value: runningCount.value, hint: ready.value ? `同时最多 ${data.settings.windows} 个浏览器窗口` : '正在读取窗口上限' },
] as const);

function progress(task: Task) {
	return task.target > 0 ? Math.min(100, Math.round(task.saved / task.target * 100)) : 0;
}
function issueText(account: Account) {
	if (account.state === 'captcha') return '上次任务遇到验证，重新执行时请留意任务窗口。';
	if (account.state === 'relogin') return '平台登录已失效，绑定的定时任务可能被跳过。';
	return account.loginStage ? '上次核验未完成，请重试。' : '请核验平台登录状态。';
}
</script>

<template>
	<section class="hud-grid" aria-label="工作台概览">
		<div v-for="(metric, index) in metrics" :key="metric.label" class="card hud-card">
			<h2 class="hud-label"><Icon :name="metric.icon" :size="16" />{{ metric.label }}</h2>
			<span class="hud-value" aria-hidden="true">{{ ready ? number.format(hudValues[index]) : '—' }}</span>
			<span class="visually-hidden">{{ ready ? number.format(metric.value) : '加载中' }}</span>
			<p class="small muted">{{ metric.hint }}</p>
		</div>
	</section>
	<div class="home-grid">
		<div class="home-column">
			<section class="card home-section" aria-labelledby="home-running">
				<header>
					<h2 id="home-running">正在运行</h2>
					<span class="sub">每个账号同时只跑一个任务</span>
					<button v-if="live && running.length" class="btn sm" @click="showPreview(running[0].id)">
						<Icon name="screen" :size="15" />任务画面
					</button>
					<a class="btn sm ghost section-link" href="#/tasks?state=running">全部任务</a>
				</header>
				<div v-if="running.length" class="task-stack">
					<a v-for="task in running" :key="task.id" class="task-card" :href="taskHref(task.id)">
						<TaskRing :percent="progress(task)" :label="`${progress(task)}%`" />
						<div class="task-copy">
							<div class="task-meta"><TaskState :task="task" /><TaskEntry :mode="task.mode" :platform="accounts[task.account]?.platform" /><span class="small muted task-id">#{{ task.id }}</span></div>
							<h3>{{ taskTitle(task) }}</h3>
							<p class="small muted">{{ accounts[task.account]?.name ?? '已移除的账号' }} · 创建于 {{ taskWhen(task.created, clock) }}</p>
							<p v-if="task.stage" class="task-stage">{{ taskStage(task) }}</p>
							<div class="task-totals small muted">
								<span><b>{{ number.format(task.saved) }}</b> / {{ number.format(task.target) }} 位客户已保存</span>
								<span>已读{{ task.mode === 'live' ? '弹幕' : '评论' }} <b>{{ number.format(task.reads) }}</b> 条</span>
							</div>
						</div>
					</a>
				</div>
				<div v-else class="empty task-empty">
					<p>{{ ready ? '当前没有任务在运行' : '正在读取工作台数据…' }}</p>
					<a v-if="ready" class="btn primary" href="#/tasks?new=1"><Icon name="plus" :size="16" />新建获客任务</a>
				</div>
			</section>

			<section class="card home-section" aria-labelledby="home-recent">
				<header>
					<h2 id="home-recent">最近线索</h2>
					<a v-if="live && ready" class="text-action small" href="#/leads?view=outreach" title="按北京时间统计，待核实占用额度">本机今日触达 {{ data.deliveryUsed ?? 0 }} / 50 人</a>
					<a class="btn sm ghost section-link" href="#/leads">全部线索</a>
				</header>
				<div v-if="recent.length" class="recent-grid">
					<a v-for="{ lead, score } in recent" :key="lead.id" class="recent-card" :href="workspaceHref('leads', { open: String(lead.id) })">
						<LeadScore v-if="score !== undefined" :score="score" />
						<Avatar v-else :name="lead.name" :size="39" />
						<div class="row-copy">
							<b class="ellipsis" :title="leadDemand(lead)">{{ leadDemand(lead) }}</b>
							<p class="small muted recent-info" :title="leadTime(lead.published)">
								<span class="ellipsis">{{ lead.name }}</span>
								<span v-if="lead.detail?.commentRegion" title="所在区域"><Icon name="pin" :size="12" />{{ lead.detail.commentRegion }}</span>
								<span>{{ lead.mode === 'live' ? '互动' : '发布' }} {{ leadTime(lead.published, true) }}</span>
							</p>
						</div>
					</a>
				</div>
				<p v-else-if="ready" class="empty">还没有已保存的线索，运行获客任务后可在这里查看。</p>
			</section>
		</div>

		<div class="home-column">
			<section class="card home-section" aria-labelledby="home-issues">
				<header>
					<h2 id="home-issues">需要处理</h2>
					<span v-if="issueCount" class="tag bad">{{ issueCount }}</span>
				</header>
				<div v-if="issueCount" class="home-list">
					<a v-if="unknownDeliveries" class="home-row row-link" :href="workspaceHref('leads', { view: 'outreach', delivery: 'unknown' })">
						<span class="issue-icon"><Icon name="alert" :size="18" /></span>
						<div class="row-copy"><b>{{ unknownDeliveries }} 条触达待核实</b><p class="small muted">请先核对平台记录，避免重复发送。</p></div>
					</a>
					<a v-if="missedRuns" class="home-row row-link" href="#/schedules?view=history">
						<span class="issue-icon"><Icon name="clock" :size="18" /></span>
						<div class="row-copy"><b>错过 {{ missedRuns }} 次定时任务</b><p class="small muted">前往运行记录，按账号补跑或忽略。</p></div>
					</a>
					<div v-for="account in issues" :key="account.id" class="home-row issue-row">
						<a class="row-link" :href="workspaceHref('accounts', { open: account.id })">
							<Avatar :name="account.name" :platform="account.platform" />
							<div class="row-copy">
								<div class="task-meta"><b>{{ account.name }}</b><span class="tag" :class="ACCOUNT_STATES[account.state][1]">{{ ACCOUNT_STATES[account.state][0] }}</span></div>
								<p class="small muted">{{ issueText(account) }}</p>
							</div>
						</a>
						<button class="btn sm" type="button" @click="openAccountFix(account)">{{ account.state === 'captcha' ? '核验登录' : account.state === 'relogin' ? '重新登录' : '核验账号' }}</button>
					</div>
					<a v-for="task in interrupted.slice(0, 5)" :key="task.id" :href="taskHref(task.id)" class="home-row row-link">
						<span class="issue-icon"><Icon name="alert" :size="18" /></span>
						<div class="row-copy">
							<div class="task-meta"><b>任务 #{{ task.id }}</b><TaskState :task="task" /></div>
							<p class="small muted">{{ taskStage(task) || taskTitle(task) }}</p>
						</div>
					</a>
					<a v-if="interrupted.length > 5" class="home-row row-link small" href="#/tasks?state=failed">查看全部中断任务</a>
				</div>
				<p v-else-if="ready" class="empty">没有需要处理的事项</p>
			</section>

			<section class="card home-section" aria-labelledby="home-upcoming">
				<header>
					<h2 id="home-upcoming">接下来的定时</h2>
					<a class="btn sm ghost section-link" href="#/schedules">全部定时</a>
				</header>
				<div v-if="upcoming.length" class="home-list">
					<a v-for="{ item, time } in upcoming" :key="`${item.id}/${time}`" class="home-row row-link" :href="workspaceHref('schedules', { edit: item.id })">
						<time class="schedule-time" :datetime="new Date(time).toISOString()">{{ taskWhen(time, clock) }}</time>
						<div class="row-copy">
							<b class="ellipsis" :title="item.name">{{ item.name }}</b>
							<p class="small muted">{{ PLATFORMS[item.platform] }} · {{ MODES[item.mode] }} · {{ item.accounts.length }} 个账号</p>
						</div>
					</a>
				</div>
				<p v-else-if="ready && !data.settings.autorun" class="empty">自动执行定时任务已关闭，<a class="text-action" href="#/settings">前往设置</a></p>
				<p v-else-if="ready" class="empty">暂无即将执行的定时任务</p>
			</section>
		</div>
	</div>
</template>

<style scoped>
.hud-grid, .home-grid, .home-column, .task-stack, .recent-grid { display: grid; gap: 18px; }
.hud-grid { grid-template-columns: repeat(3, minmax(0, 1fr)); }
.home-grid { grid-template-columns: minmax(0, 1.55fr) minmax(0, 1fr); }
.home-column { align-content: start; min-width: 0; }
.hud-card { min-width: 0; padding: 18px 22px; background: radial-gradient(ellipse at 100% 100%, var(--accent-soft), transparent 70%), var(--panel); }
.hud-label { display: flex; align-items: center; gap: 8px; color: var(--muted); font-size: 13px; }
.hud-label svg, .hud-value, .schedule-time { color: var(--accent-text); }
.hud-value { display: block; margin: 6px 0 3px; font: 700 clamp(30px, 2.6vw, 44px)/1.15 var(--mono); font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.visually-hidden { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.home-section > header { flex-wrap: wrap; }
.section-link { margin-left: auto; }
.task-stack, .recent-grid { gap: 10px; padding: 14px; }
.task-card, .recent-card { display: flex; align-items: center; min-width: 0; gap: 14px; border: 1px solid var(--line-2); border-radius: 12px; background: var(--field); }
.task-card { padding: 14px 18px; --ring-size: 64px; --ring-font: 15px; }
.task-card:first-child { gap: clamp(14px, 2vw, 32px); padding: 20px; --ring-size: clamp(76px, 10vw, 158px); --ring-font: clamp(20px, 2vw, 32px); background: radial-gradient(ellipse at 0 50%, var(--accent-soft), transparent 66%), var(--field); }
.task-card:hover, .recent-card:hover { border-color: var(--accent); }
.task-card:focus-visible, .recent-card:focus-visible, .row-link:focus-visible { outline-offset: -3px; }
.task-copy, .row-copy { min-width: 0; flex: 1; overflow-wrap: anywhere; }
.task-meta, .task-totals { display: flex; align-items: center; flex-wrap: wrap; gap: 5px 8px; }
.task-meta .tag { flex: none; }
.task-copy h3 { margin: 8px 0 4px; font-size: 17px; }
.task-stage { margin-top: 8px; font-size: 13px; }
.task-totals { margin-top: 8px; column-gap: 16px; }
.task-id, .task-totals b, .schedule-time { font-family: var(--mono); }
.task-totals b { color: var(--text); }
.task-empty { display: grid; justify-items: center; gap: 12px; padding: 32px 16px; }
.task-empty a { display: inline-flex; align-items: center; gap: 6px; }
.recent-grid { grid-template-columns: repeat(auto-fit, minmax(min(100%, 245px), 1fr)); }
.recent-card { padding: 10px 12px; }
.recent-info { display: flex; align-items: center; gap: 7px; }
.recent-info span:nth-child(2):not(:last-child) { display: flex; gap: 3px; align-items: center; flex: none; max-width: 45%; overflow-wrap: anywhere; }
.recent-info span:last-child { flex: none; }
.row-copy > b { display: block; }
.row-copy p { margin-top: 3px; }
.home-list { padding: 10px 0 4px; }
.home-row { padding: 11px 18px; }
.home-row + .home-row { border-top: 1px solid var(--line); }
.row-link, .issue-row { display: flex; align-items: center; gap: 12px; }
.issue-row .row-link { flex: 1; min-width: 0; }
.home-row:hover { background: var(--accent-soft); }
.issue-icon { width: 36px; height: 36px; display: grid; place-items: center; flex: none; border-radius: 10px; background: var(--bad-soft); color: var(--bad); }
.schedule-time { flex: none; min-width: 103px; font-weight: 700; font-size: 12px; }
@media (min-width: 1750px) {
	.recent-grid { grid-template-columns: repeat(3, minmax(0, 1fr)); }
}
@media (max-width: 1100px) {
	.home-grid { grid-template-columns: minmax(0, 1fr); }
}
@media (max-width: 660px) {
	.hud-grid { grid-template-columns: minmax(0, 1fr); }
	.task-card, .issue-row { flex-wrap: wrap; }
}
</style>
