<script setup lang="ts">
import { computed, ref } from 'vue';
import Icon from '../Icon.vue';
import { CONTACT_STATES, contactState, leadTime } from '../leadDisplay';
import LeadDetail from '../LeadDetail.vue';
import Popconfirm from '../Popconfirm.vue';
import TaskConfiguration from '../TaskConfiguration.vue';
import TaskEntry from '../TaskEntry.vue';
import TaskRadar from '../TaskRadar.vue';
import TaskRing from '../TaskRing.vue';
import TaskState from '../TaskState.vue';
import { INTENT, progress, workspaceHref } from '../model';
import { deliveryLimitCheck, taskAfter, taskScreening, taskStage, taskTitle, taskWhen } from '../taskDisplay';
import { useWorkspace } from '../useWorkspace';
import { aiTimeLeft, aiWaitMessage } from '../workspaceError';

const props = defineProps<{ id: string }>();
const { accounts, busy, clock, continueAi, data, deleteTask, focusTask, live, patch, query, ready,
	replacement, restartTask, schedules, showPreview, stopTask } = useWorkspace();
const task = computed(() => data.tasks.find(item => String(item.id) === props.id));
const orderedTerms = computed(() => {
	const search = task.value?.searchProgress;
	if (!search) return [];
	return (search.order ?? search.terms.map((_,i) => i)).map(i => ({ i, row: search.terms[i] }));
});
const account = computed(() => task.value ? accounts.value[task.value.account] : undefined);
const schedule = computed(() => task.value?.schedule ? schedules.value[task.value.schedule] : undefined);
const leads = computed(() => data.leads.filter(item => String(item.task) === props.id).sort((first, second) => second.at - first.at));
const selectedLeadId = ref<string>();
const sourceVideos = computed(() => new Set(leads.value.map(lead => lead.detail?.contentId).filter(Boolean)).size);
const atDeliveryLimit = computed(() => deliveryLimitCheck(task.value, leads.value));
const listHref = computed(() => {
	const { state, account, entry } = query.value;
	return workspaceHref('tasks', { state, account, entry });
});
const percent = computed(() => task.value ? Math.round(parseFloat(progress(task.value))) : 0);
const elapsed = computed(() => {
	if (task.value?.state !== 'running' || !task.value.created) return '';
	const minutes = Math.max(0, Math.floor((+clock.value - task.value.created) / 60_000));
	if (!minutes) return '不到 1 分钟';
	return minutes < 60 ? `${minutes} 分钟` : `${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分钟`;
});
const deliverySummary = computed(() => {
	const counts = { local: 0, untouched: 0, confirmed: 0, verified: 0, draft: 0, unknown: 0, blocked: 0 };
	for (const lead of leads.value) if (lead.localReply || lead.detail?.delivery) counts[contactState(lead)]++;
	return [counts.local && `本地草稿 ${counts.local}`, counts.verified && `已发送 ${counts.verified}`, counts.draft && `草稿 ${counts.draft}`,
		counts.confirmed && `人工核实 ${counts.confirmed}`, counts.unknown && `待核实 ${counts.unknown}`, counts.blocked && `未通过检查 ${counts.blocked}`].filter(Boolean).join(' · ');
});
const confirmAi = ref('');
const hasIssue = computed(() => !!task.value?.diagnosticCode && task.value.state !== 'insufficient' && !(task.value.state === 'stopped' && task.value.diagnosticCode === 'STOP'));
const terminal = computed(() => task.value?.state === 'failed' || task.value?.state === 'insufficient' || task.value?.state === 'stopped');
const needsVerification = computed(() => task.value?.state === 'running' && /^请在 Chrome .*(安全验证|确认设备|扫码登录)/.test(task.value.stage));
</script>

<template>
	<article v-if="task" class="task-detail" aria-label="任务详情">
		<header class="task-heading">
			<a class="btn sm task-back" :href="listHref" aria-label="返回任务列表" title="返回任务列表"><Icon name="back" :size="18" /></a>
			<div class="task-heading-copy">
				<div class="task-title">
					<h2>{{ taskTitle(task) }}</h2>
					<TaskState :task="task" />
					<TaskEntry :mode="task.mode" :platform="account?.platform" />
				</div>
				<p class="muted small">
					{{ account?.name ?? '已移除的账号' }}<template v-if="task.config"> · {{ taskScreening(task) }} · {{ taskAfter(task) }}</template>
					 · <a v-if="schedule" class="text-action" :href="workspaceHref('schedules', { edit: schedule.id })">定时 · {{ schedule.name }}</a>
					<template v-else>{{ task.schedule ? '定时 · 已删除的规则' : '手动启动' }}</template>
					<template v-if="task.created"> · 开始于 {{ taskWhen(task.created, clock) }}</template>
				</p>
			</div>
			<div v-if="!replacement" class="task-actions">
				<button v-if="live && task.state === 'running'" class="btn sm" @click="showPreview(task.id)">
					<Icon name="screen" :size="15" />任务画面
				</button>
				<button v-if="task.state === 'running'" class="btn sm danger" :disabled="!live || busy" @click="stopTask(task.id)">停止任务</button>
				<button v-if="terminal && task.resumable" class="btn sm primary" :disabled="!live || busy" @click="restartTask(task.id)">继续任务</button>
				<button v-if="task.config && (terminal || task.state === 'done')" class="btn sm" :class="{ primary: !task.resumable }" :disabled="!live || busy" @click="patch({ new: '1' })">克隆任务</button>
				<Popconfirm v-if="terminal && task.exitSync !== 'pending'" label="删除任务" :question="`确定删除任务 #${task.id} 吗？`"
					confirm-label="确认删除" placement="bottom-end" :disabled="!live || busy"
					@confirm="deleteTask(task.id)">已保存的线索仍可查看。</Popconfirm>
			</div>
		</header>

		<section class="card task-notices" aria-label="任务提示">
			<slot />
			<section v-if="task.aiWait" class="task-banner" role="alert">
				<Icon name="alert" :size="18" />
				<div>
					<strong>需要处理 AI 异常 · {{ task.aiWait.op }}</strong>
					<p>{{ aiWaitMessage(task.aiWait.code) }}<template v-if="task.aiWait.waits">已自动处理 {{ task.aiWait.waits }} 次。</template></p>
					<p>{{ task.aiWait.receiptOnly ? '先查询原请求结果，避免重复计费。' : '重试会重新调用 AI，可能产生费用。' }}</p>
					<p v-if="task.aiWait.expiresAt">{{ aiTimeLeft(task.aiWait.expiresAt, +clock) }}，已保存的客户会保留。</p>
				</div>
				<div class="task-actions">
					<button class="btn sm primary" :disabled="!live || busy" @click="continueAi(task.id, task.aiWait.event, false)">{{ task.aiWait.receiptOnly ? '核对原请求' : '重试 AI' }}</button>
					<template v-if="task.aiWait.allowNew">
						<button v-if="confirmAi === task.aiWait.event" class="btn sm danger" :disabled="!live || busy"
							@click="continueAi(task.id, task.aiWait.event, true)">确认承担可能的重复费用并重新调用</button>
						<button v-else class="btn sm" :disabled="!live || busy" @click="confirmAi = task.aiWait.event">重新调用 AI</button>
					</template>
				</div>
			</section>
			<section v-if="hasIssue || task.skipped || task.skipReason || needsVerification" class="task-banner">
				<Icon name="alert" :size="18" />
				<div>
					<strong>{{ needsVerification ? '需要平台验证' : hasIssue ? '运行遇到问题' : '已跳过部分作品' }}</strong>
					<p v-if="hasIssue || needsVerification">{{ taskStage(task) }}</p>
					<p v-if="task.skipped || task.skipReason">
						{{ task.skipped ? `跳过作品 ${task.skipped} 次` : '跳过作品' }}<template v-if="task.skipReason"> · 有些作品或评论未能确认。</template>
					</p>
					<p v-if="needsVerification">请在原窗口使用同一账号完成验证。若页面显示“重新开始任务”，请点击它继续。</p>
					<p v-else-if="hasIssue && terminal && !task.resumable">请先检查账号和已保存的线索，再决定是否重新创建任务。</p>
					<p v-else-if="task.skipReason && task.state === 'running'">可在运行记录中查看当前进度。</p>
				</div>
				<button v-if="needsVerification" class="btn sm" type="button" :disabled="!live" @click="focusTask(task.id)">前往原窗口</button>
			</section>
			<section v-if="replacement && task.resumable" class="task-banner" role="alert">
				<Icon name="alert" :size="18" />
				<div><b>服务端脚本已变更</b>（{{ replacement.replacement.slice(0, 8) }}）
					<p>确认后将用新脚本创建任务，只补齐剩余 {{ replacement.remaining }} 人。原任务将从列表移除，已保存的 {{ task.saved }} 条线索仍可查看。</p>
				</div>
				<div class="task-actions">
					<button class="btn sm" :disabled="busy" @click="replacement = undefined">取消</button>
					<button class="btn sm primary" :disabled="!live || busy" @click="restartTask(task.id, replacement.replacement)">确认换版继续</button>
				</div>
			</section>
			<p v-else-if="terminal && task.resumable" class="muted small">
				继续任务会保留已保存的线索，{{ task.saved < task.target ? `补齐剩余 ${task.target - task.saved} 人` : '处理未完成的步骤' }}。脚本变化时需确认。
			</p>
		</section>

		<div class="task-hud">
			<section class="card hud hud-progress" role="progressbar" aria-label="获客进度" :aria-valuenow="percent"
				:aria-valuetext="`已保存 ${task.saved} 人，目标 ${task.target} 人`">
				<TaskRing :percent="percent" :label="`${percent}%`" />
				<div><div class="hud-label">已保存客户</div><strong class="hud-value">{{ task.saved }} <span>/ {{ task.target }}</span></strong><div class="small muted">目标 {{ task.target }} 人</div></div>
			</section>
			<section class="card hud">
				<div class="hud-label">已读{{ task.mode === 'live' ? '弹幕' : '评论' }}</div>
				<strong class="hud-value">{{ task.reads }}</strong>
				<div v-if="task.commentDays" class="small muted">
					近 {{ task.commentDays }} 天<template v-if="task.commentStats"> · 本次运行超期 {{ task.commentStats.expired }} · 时间不明 {{ task.commentStats.unknown }} · AI 分析 {{ task.commentStats.analyzed }}<template v-if="task.commentStats.priorRecipients"> · 跳过已发送或待核实客户 {{ task.commentStats.priorRecipients }} 人</template></template>
				</div>
				<div v-if="task.commentRegions?.length" class="small muted">
					筛选区域 {{ task.commentRegions.length > 3 ? task.commentRegions.length + ' 个地区' : task.commentRegions.join('、') }}<template v-if="task.commentStats"> · 不符 {{ task.commentStats.outsideRegion ?? 0 }} · 不明 {{ task.commentStats.unknownRegion ?? 0 }}</template>
				</div>
				<div v-if="task.mode !== 'live'" class="small muted">
					<template v-if="task.videos != null">
						<template v-if="task.workflowVersion">已采集 {{ task.videos }} 个视频页</template>
						<template v-else>从 {{ task.videos }} 个视频页读到评论</template>
					</template>
					<template v-else>旧任务未记录视频页总数</template>
					<template v-if="sourceVideos"> · 线索来自 {{ sourceVideos }} 个视频</template>
				</div>
			</section>
			<section v-if="elapsed" class="card hud">
				<div class="hud-label">已运行时长</div><strong class="hud-value">{{ elapsed }}</strong>
			</section>
			<section v-if="task.config" class="card hud">
				<div class="hud-label">找到客户后</div><strong>{{ taskAfter(task) }}</strong>
				<p v-if="deliverySummary" class="small muted">{{ deliverySummary }}</p>
			</section>
		</div>

		<section v-if="task.searchProgress" class="card task-panel search-progress">
			<header><Icon name="search" :size="17" /><h3>搜索词进度</h3>
				<span class="small muted">{{ task.searchProgress.ended || ('第 ' + task.searchProgress.round + ' 轮') }}</span>
			</header>
			<p v-if="task.searchProgress.action && !task.searchProgress.ended && task.state !== 'done'" class="small muted term-action">
				最近采集步骤 · {{ task.searchProgress.action }}
			</p>
			<p v-if="task.searchProgress.suggestReview" class="small muted term-action">
				{{ task.searchProgress.ended ? '本次搜索未达标。' : '连续两轮未新增客户。' }}
				可克隆任务，调整或补充搜索词后确认。当前任务不会自动增词。
			</p>
			<p v-if="task.searchProgress.order && orderedTerms.length > 1" class="small muted term-action">
				{{ task.searchProgress.orderReason || (task.searchProgress.round === 1 ? '首轮按确认顺序执行' : '本轮按下表顺序执行') }}。每轮结束后优先安排单位时间获客或命中较多的词，再比较可送审比例和重复比例。所有原词均保留。
			</p>
			<p v-if="task.searchProgress.filters" class="small muted">
				{{ task.searchProgress.partialHistory ? '新版记录期间去重统计' : '任务累计去重统计' }} · 超期 {{ task.searchProgress.filters.expired }} · 时间不明 {{ task.searchProgress.filters.unknown }} · 地区不符 {{ task.searchProgress.filters.outsideRegion }} · 地区不明 {{ task.searchProgress.filters.unknownRegion }}
			</p>
			<details v-if="task.searchProgress.verifiedLists !== undefined" class="small muted">
				<summary>页面核验与恢复记录</summary>
				<p>抖音搜索核验 {{ task.searchProgress.verifiedLists }} 次 · 返回原列表 {{ task.searchProgress.returns }} 次 · 打开后跳过重复 {{ task.searchProgress.postOpenSkips }} 次 · 重建列表 {{ task.searchProgress.recoveries }} 次</p>
				<p v-if="task.searchProgress.lastSuccess">最近成功 · {{ task.searchProgress.lastSuccess }}</p>
				<p v-if="task.searchProgress.lastFailure">最近异常 · {{ task.searchProgress.lastFailure }} · {{ task.searchProgress.nextAction }}</p>
			</details>
			<div class="term-scroll" tabindex="0" role="region" aria-label="各搜索词的采集结果">
				<table>
					<thead><tr><th>搜索词</th><th>执行次数</th><th>视频</th><th>跳过重复</th><th>已读</th><th>可送审 / 占比</th><th>AI 分析</th><th>命中</th><th>获客</th><th title="不含等待 AI 和人工验证的时间">采集用时</th><th>进度</th></tr></thead>
					<tbody>
						<tr v-for="{ row, i } in orderedTerms" :key="row.term">
							<th scope="row">{{ row.term }}</th>
							<td>{{ row.turns }}</td><td>{{ row.videos }}</td><td>{{ row.duplicates }}</td>
							<td>{{ row.reads }}</td><td>{{ row.eligible ?? '—' }}<template v-if="row.reads && row.eligible !== undefined && !task.searchProgress.partialHistory"> / {{ (100 * row.eligible / row.reads).toFixed(1) }}%</template></td><td>{{ row.analyzed }}</td><td>{{ row.matches ?? '—' }}</td><td>{{ row.saved }}</td>
							<td>{{ Math.floor(row.ms / 60000) }}分{{ Math.floor(row.ms / 1000) % 60 }}秒</td>
							<td><strong v-if="i === task.searchProgress.index && task.state === 'running' && !task.searchProgress.ended">{{ task.aiWait ? '等待 AI' : '当前搜索词' }}</strong>
								<template v-else>{{ row.last || (row.turns ? '已执行' : '尚未执行') }}</template></td>
						</tr>
					</tbody>
				</table>
			</div>
			<details v-if="task.searchProgress.events.length" class="small muted"><summary>最近的视频处理与换词记录</summary>
				<p v-for="(event, i) in task.searchProgress.events.slice().reverse()" :key="i">{{ event }}</p>
			</details>
		</section>
		<div class="task-panels">
			<section class="card task-panel">
				<header><Icon :name="task.mode === 'live' ? 'live' : 'radar'" :size="17" /><h3>{{ task.mode === 'live' ? '直播雷达' : '扫描雷达' }}</h3></header>
				<TaskRadar :leads="leads" :scanning="task.state === 'running' && !task.aiWait" :minimum="task.config?.ai?.profile?.minimum" />
			</section>
			<section class="card task-panel">
				<header><Icon name="clock" :size="17" /><h3>本任务的运行记录</h3></header>
				<div class="task-records">
					<div v-if="task.stage || task.workflowNode" class="task-record">
						<div class="record-title"><span class="muted small">最近状态</span><TaskState :task="task" /></div>
						<p v-if="task.stage">{{ taskStage(task) }}</p>
						<p v-if="task.exitSync && task.state !== 'running'" class="muted small">
							{{ task.workerExited ? (task.exitClean === true ? '采集进程正常退出' : task.exitClean === false ? '采集进程异常退出' : '已核实进程退出') : '正在核对进程' }}
							· {{ task.exitSync === 'pending' ? '等待核对浏览器和服务端状态，不会自动重跑' : task.exitSync === 'cancelled' ? '服务端已取消' : '服务端已确认结束' }}
						</p>
						<p v-if="task.aiSplits || task.aiSkipped" class="muted small">AI 自动拆批 {{ task.aiSplits || 0 }} 次，跳过 {{ task.aiSkipped || 0 }} 条无法识别的评论，未计入获客人数。</p>
						<details v-if="task.diagnosticCode || task.skipReason || task.workflowNode || task.aiWait" class="muted small">
							<summary>诊断详情</summary>
							<p v-if="task.diagnosticCode">任务：{{ task.diagnosticCode }}</p>
							<p v-if="task.skipReason">跳过：{{ task.skipReason }}</p>
							<p v-if="task.aiWait">AI：{{ task.aiWait.code }}</p>
							<p v-if="task.workflowNode">执行节点：{{ task.workflowNode }}</p>
						</details>
					</div>
					<div v-if="task.created" class="task-record">
						<div class="record-title"><span>任务创建</span><time class="muted small">{{ taskWhen(task.created, clock) }}</time></div>
						<p v-if="task.source" class="muted small">来源 · {{ task.searchTerms?.join('、') || task.source }}</p>
					</div>
					<p v-if="!task.stage && !task.workflowNode && !task.created" class="empty">暂无运行记录</p>
				</div>
			</section>
			<section class="card task-panel">
				<header><Icon name="users" :size="17" /><h3>本任务线索</h3><span class="tag accent lead-count">{{ leads.length }} 位</span></header>
				<div class="task-leads">
					<button v-for="lead in leads" :key="lead.id" type="button" class="lead-mini" aria-haspopup="dialog"
						@click="selectedLeadId = String(lead.id)">
						<TaskRing v-if="lead.detail?.fit" :percent="lead.detail.fit.total" :label="String(lead.detail.fit.total)" />
						<span v-else class="tag legacy-score">{{ lead.detail?.score ? INTENT[lead.detail.score] : '未评分' }}</span>
						<div class="lead-copy">
							<b class="ellipsis" :title="lead.detail?.demand || lead.comment">{{ lead.detail?.demand || lead.comment || '未取得评论文字' }}</b>
							<p class="small muted lead-author"><span class="ellipsis">{{ lead.name }}</span><span v-if="lead.detail?.commentRegion" title="所在区域"><Icon name="pin" :size="12" />{{ lead.detail.commentRegion }}</span></p>
							<p class="small muted" :title="leadTime(lead.published)">{{ task.mode === 'live' ? '互动' : '发布' }} {{ leadTime(lead.published, true) }}</p>
							<p v-if="atDeliveryLimit(lead)" class="small muted">该作品已达到本次发送上限，保留为草稿。</p>
						</div>
						<span v-if="lead.localReply || lead.detail?.delivery" class="tag delivery-tag" :class="['verified', 'confirmed'].includes(contactState(lead)) ? 'ok' : contactState(lead) === 'unknown' ? 'warn' : ''">{{ CONTACT_STATES[contactState(lead)] }}</span>
					</button>
					<p v-if="!leads.length" class="empty">还没有线索</p>
				</div>
			</section>
		</div>
		<div class="task-configs"><TaskConfiguration :task="task" :account="account" /></div>
		<LeadDetail v-if="selectedLeadId !== undefined" :id="selectedLeadId" :results="leads" from-task @select="selectedLeadId = $event" @close="selectedLeadId = undefined" />
	</article>
	<section v-else class="card empty">
		<slot />
		<p v-if="!ready">正在读取任务…</p>
		<p v-else>没有找到任务 #{{ id }}。已保存的客户仍可在线索中查看。</p>
		<a class="text-action" :href="listHref">返回任务列表</a>
	</section>
</template>

<style scoped>
.task-detail { display: grid; gap: 16px; }
.task-heading { display: flex; align-items: flex-start; gap: 12px; }
.task-heading-copy { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.task-title, .task-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
.task-title h2 { margin: 0; font-size: 20px; line-height: 1.45; }
.task-heading-copy p { margin-top: 8px; }
.task-back { padding-inline: 7px; color: var(--text); }
.task-actions { justify-content: flex-end; }
.task-heading > .task-actions { margin-left: auto; }
.task-notices { display: grid; gap: 8px; padding: 12px 16px; border-color: color-mix(in srgb, var(--warn) 36%, var(--line)); background: var(--warn-soft); overflow-wrap: anywhere; }
.task-notices:empty { display: none; }
.task-notices :deep(.workspace-error) { padding: 0; border: 0; background: transparent; }
.task-banner { display: flex; align-items: center; flex-wrap: wrap; gap: 10px; }
.task-banner > svg { color: var(--warn-text); }
.task-banner > div:not(.task-actions) { flex: 1 1 300px; min-width: 0; }
.task-banner p { font-size: 13px; }
.task-hud { display: flex; flex-wrap: wrap; gap: 16px; }
.hud { position: relative; flex: 1 1 155px; display: grid; align-content: center; gap: 4px; min-height: 118px; min-width: 0; padding: 16px 20px; }
.hud-progress { flex: 1.35 1 220px; display: flex; align-items: center; gap: 16px; --ring-size: 88px; --ring-font: 22px; }
.hud-progress .task-ring { --ring-tone: var(--warn); }
.hud-label { color: var(--muted); font-size: 12px; }
.hud-value { font-size: 25px; font-variant-numeric: tabular-nums; }
.hud-value span { color: var(--muted); font-size: 18px; }
:global(html[data-theme='neon'] .task-detail .hud::after) { content: ''; position: absolute; inset: 7px; pointer-events: none; border-radius: 9px; opacity: .5; background: linear-gradient(var(--accent), var(--accent)) top left / 11px 1px, linear-gradient(var(--accent), var(--accent)) top left / 1px 11px, linear-gradient(var(--accent), var(--accent)) bottom right / 11px 1px, linear-gradient(var(--accent), var(--accent)) bottom right / 1px 11px; background-repeat: no-repeat; }
.task-panels { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.25fr) minmax(0, 1.1fr); gap: 16px; }
.task-panel { display: flex; flex-direction: column; min-width: 0; }
.task-panel > header { display: flex; align-items: center; gap: 9px; min-height: 50px; padding: 10px 17px; border-bottom: 1px solid var(--line); }
.task-panel h3 { font-size: 14px; }
.task-panel .lead-count { margin-left: auto; }
.task-records, .task-leads { display: grid; align-content: start; gap: 8px; padding: 10px; overflow: auto; max-height: min(530px, 62vh); }
.task-record { padding: 10px 12px; border: 1px solid var(--line); border-radius: var(--r-sm); overflow-wrap: anywhere; }
.task-record p { margin-top: 4px; }
.record-title { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.lead-mini { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 11px; padding: 9px 11px; border: 1px solid var(--line); border-radius: var(--r-sm); background: var(--field); color: var(--text); text-align: left; }
.lead-mini:hover { background: var(--accent-soft); }
.lead-mini:focus-visible { outline-offset: -2px; }
.lead-copy { flex: 1 1 104px; min-width: 0; }
.lead-copy b { display: block; }
.lead-author { display: flex; align-items: center; gap: 8px; margin: 3px 0; }
.lead-author span + span { display: flex; align-items: center; gap: 3px; border-left: 1px solid var(--line-2); padding-left: 8px; flex: none; max-width: 70%; overflow-wrap: anywhere; }
.legacy-score { padding-inline: 6px; }
.delivery-tag { white-space: normal; font-size: 11px; }
.task-configs { display: flex; flex-wrap: wrap; align-items: start; gap: 16px; }
.task-configs > * { flex: 1 1 300px; }
@media (max-width: 1050px) { .task-panels { grid-template-columns: repeat(2, minmax(0, 1fr)); } .task-panel:last-child { grid-column: 1 / -1; } }
@media (max-width: 720px) { .task-heading { flex-wrap: wrap; } .task-heading-copy { flex-basis: 75%; } .task-panels { grid-template-columns: minmax(0, 1fr); } }
</style>

<style scoped>
.search-progress { min-width: 0; }
.term-action { padding: 0 16px; }
.term-scroll { overflow-x: auto; }
.term-scroll table { width: 100%; border-collapse: collapse; font-size: 13px; font-variant-numeric: tabular-nums; }
.term-scroll th, .term-scroll td { padding: 9px 10px; text-align: right; white-space: nowrap; border-bottom: 1px solid var(--line); }
.term-scroll th:first-child, .term-scroll :is(th,td):last-child { text-align: left; white-space: normal; min-width: 8em; overflow-wrap: anywhere; }
.search-progress details { padding: 12px 16px; }
.search-progress summary { cursor: pointer; }
</style>
