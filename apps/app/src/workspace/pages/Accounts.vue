<script setup lang="ts">
import { computed, ref } from 'vue';
import Avatar from '../Avatar.vue';
import Icon from '../Icon.vue';
import { ACCOUNT_STATES, MODES, PLATFORMS, accountIssue, accountLeadCap, localDateTime, progress, type Account, type Platform } from '../model';
import { useWorkspace } from '../useWorkspace';
import { taskStage } from '../taskDisplay';

const { accounts, stopBrowse, historyPlatforms, data, moveAccount, navigate, openAccountFix, patch, query, running, visibleAccounts } = useWorkspace();
const platforms = computed(() => Object.keys(historyPlatforms.value) as Platform[]);
const platformFilters = computed(() => ['all', ...platforms.value] as const);
const selectedPlatform = computed(() => platforms.value.find((key) => key === query.value.platform));
const groups = computed(() => (selectedPlatform.value ? [selectedPlatform.value] : platforms.value));
const accountGroups = computed(() => ({
	xhs: visibleAccounts.value.filter((item) => item.platform === 'xhs'),
	douyin: visibleAccounts.value.filter((item) => item.platform === 'douyin'),
	kuaishou: visibleAccounts.value.filter((item) => item.platform === 'kuaishou'),
}));
const currentTasks = computed(() => new Map(running.value.map(task => [task.account, task])));
const scheduleCounts = computed(() => {
	const counts = new Map<string, number>();
	for (const schedule of data.schedules) {
		if (schedule.enabled) for (const id of schedule.accounts) counts.set(id, (counts.get(id) ?? 0) + 1);
	}
	return counts;
});
const dragId = ref<string>();
const dropId = ref<string>();
async function moveAndFocus(source: string, target?: string) {
	if (!target || source === target) return;
	const card = document.getElementById(`account-card-${source}`);
	const active = document.activeElement;
	await moveAccount(source, target);
	if (card?.isConnected && (document.activeElement === active || document.activeElement === document.body)) {
		card.focus({ preventScroll: true });
	}
}
function moveByKey(account: Account, event: KeyboardEvent) {
	if (!event.altKey || !['ArrowLeft', 'ArrowUp', 'ArrowRight', 'ArrowDown'].includes(event.key)) return;
	event.preventDefault();
	const group = accountGroups.value[account.platform];
	const shift = event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 1;
	void moveAndFocus(account.id, group[group.indexOf(account) + shift]?.id);
}
function dragStart(account: Account, event: DragEvent) {
	if (!event.dataTransfer) return;
	event.dataTransfer.setData('text/plain', account.id);
	event.dataTransfer.effectAllowed = 'move';
	dragId.value = account.id;
}
function dragOver(account: Account, event: DragEvent) {
	if (!dragId.value || accounts.value[dragId.value]?.platform !== account.platform) return;
	event.preventDefault();
	dropId.value = account.id;
}
function dropAccount(account: Account, event: DragEvent) {
	if (!dragId.value || accounts.value[dragId.value]?.platform !== account.platform) return;
	event.preventDefault();
	void moveAndFocus(dragId.value, account.id);
	clearDrag();
}
function clearDrag() {
	dragId.value = undefined;
	dropId.value = undefined;
}
</script>

<template>
	<div class="toolbar accounts-toolbar">
		<div class="seg" role="group" aria-label="平台">
			<button
				v-for="key in platformFilters"
				:key="key"
				:aria-pressed="(selectedPlatform ?? 'all') === key"
				@click="patch({ platform: key === 'all' ? '' : key })"
			>
				{{ key === 'all' ? '全部' : PLATFORMS[key] }}
				<span class="faint">{{
					key === 'all' ? visibleAccounts.length : accountGroups[key].length
				}}</span>
			</button>
		</div>
		<span class="muted small"
			>一个软件账号可添加多个抖音、快手账号，每个账号使用独立的浏览器资料，互不影响。拖动卡片左上角可调整顺序。</span
		>
		<div class="right">
			<button class="btn sm primary" @click="patch({ add: '1', pf: selectedPlatform })"><Icon name="plus" :size="15" />添加平台账号</button>
		</div>
	</div>
	<section v-for="platform in groups" :key="platform" class="account-group" :aria-labelledby="`accounts-${platform}`">
		<h2 :id="`accounts-${platform}`" class="platform-pill" :class="platform">
			<Icon name="search" :size="13" /><span>{{ PLATFORMS[platform] }} · {{ accountGroups[platform].length }} 个账号</span>
		</h2>
		<div class="acc-grid">
			<article
				v-for="a in accountGroups[platform]"
				:key="a.id"
				:id="`account-card-${a.id}`"
				class="card hud acc-card"
				:class="{ dragging: dragId === a.id, drop: dropId === a.id && dragId !== a.id }"
				tabindex="0"
				:aria-label="`${a.name}，按 Alt+方向键调整顺序`"
				@click="patch({ open: a.id })"
				@keydown.enter.self="patch({ open: a.id })"
				@keydown.self="moveByKey(a, $event)"
				@dragover="dragOver(a, $event)"
				@drop="dropAccount(a, $event)"
			>
				<div class="acc-head">
					<span
						class="handle"
						title="拖动调整顺序"
						aria-hidden="true"
						draggable="true"
						@click.stop
						@dragstart="dragStart(a, $event)"
						@dragend="clearDrag"
						><Icon name="grip" :size="16" filled
					/></span>
					<Avatar v-bind="a" :size="52" />
					<div class="acc-identity">
						<b class="ellipsis" :title="a.name">{{ a.name }}</b>
						<span v-if="a.handle || a.remark" class="muted small ellipsis">{{ [a.handle && '@' + a.handle, a.remark].filter(Boolean).join(' · ') }}</span>
					</div>
					<span v-if="a.policy?.paused" class="tag bad">已停用</span>
					<span v-else class="tag" :class="ACCOUNT_STATES[a.state][1]"><i v-if="a.state === 'running'" class="account-pulse" aria-hidden="true"></i>{{
						ACCOUNT_STATES[a.state][0]
					}}</span>
				</div>
				<template v-if="a.state === 'running'">
					<div v-for="task in [currentTasks.get(a.id)].filter(item => !!item)" :key="task.id" class="acc-run">
						<p class="small muted ellipsis" :title="`${MODES[task.mode]} · ${taskStage(task)}`">{{ MODES[task.mode] }} · {{ taskStage(task) }}</p>
						<div class="bar" role="progressbar" aria-label="获客进度" :aria-valuemax="task.target" :aria-valuenow="Math.min(task.saved, task.target)">
							<i :style="{ width: progress(task) }"></i>
						</div>
					</div>
					<p v-if="a.browse" class="acc-run small muted">{{ a.loginStage || '正在浏览平台页面' }}</p>
					<p v-else-if="!currentTasks.has(a.id) && a.loginStage" class="acc-run small muted ellipsis">正在核验账号，请留意专用浏览器窗口。</p>
				</template>
				<div class="stats">
					<div v-if="typeof a.today === 'number'"><b>{{ a.today }}</b><small>今日线索</small></div>
					<div><b>{{ accountLeadCap(a) }}</b><small>每日上限</small></div>
					<div><b>{{ scheduleCounts.get(a.id) ?? 0 }}</b><small>定时任务</small></div>
				</div>
				<div class="acc-foot">
					<span v-if="a.policy?.paused" class="bad-text ellipsis" :title="a.policy.reason">{{ a.policy.reason || '该账号已被管理员停用' }}</span>
					<span v-else-if="a.state === 'relogin'" class="bad-text">登录已失效，请重新登录</span>
					<span v-else-if="a.state === 'captcha'" class="acc-warning">上次任务遇到验证</span>
					<span v-else-if="a.state === 'unverified'">{{ a.loginStage ? '上次核验未完成，请重试。' : '尚未核验' }}</span>
					<span v-else-if="a.verified">最近核验 {{ localDateTime(a.verified) }}</span>
					<span class="acc-actions">
						<button v-if="a.browse" type="button" class="btn sm" @click.stop="stopBrowse(a.browse.id)">关闭浏览窗口</button>
						<button
							v-else-if="!a.policy?.paused && accountIssue(a)"
							class="btn sm"
							:class="a.state === 'unverified' ? 'primary' : 'warn'"
							@click.stop="openAccountFix(a)"
						>
							{{
								a.state === 'relogin' ? '重新登录' : a.state === 'unverified' ? '核验' : '核验登录'
							}}
						</button>
						<button
							v-else-if="!a.policy?.paused && a.state !== 'running'"
							class="btn sm"
							@click.stop="navigate('tasks', { new: '1', pf: a.platform, acc: a.id })"
						>
							开始获客
						</button>
					</span>
				</div>
			</article>
			<button class="add-card" :disabled="platform === 'xhs' && !data.xhsPeer" @click="patch({ add: '1', pf: platform })">
				<span aria-hidden="true"><Icon name="plus" :size="20" /></span>添加{{ PLATFORMS[platform] }}账号
			</button>
		</div>
	</section>
</template>
