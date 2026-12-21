<script setup lang="ts">
import { computed, ref } from 'vue';
import Avatar from '../Avatar.vue';
import Icon from '../Icon.vue';
import { ACCOUNT_STATES, MODES, PLATFORMS, accountIssue, ago, progress, type Account, type Platform } from '../model';
import { useWorkspace } from '../useWorkspace';

const { accounts, busy, clock, data, live, moveAccount, navigate, patch, query, running, verify, visibleAccounts } = useWorkspace();
const platforms = Object.keys(PLATFORMS) as Platform[];
const platformFilters = ['all', ...platforms] as const;
const selectedPlatform = computed(() => platforms.find((key) => key === query.value.platform));
const groups = computed(() => (selectedPlatform.value ? [selectedPlatform.value] : platforms));
const accountGroups = computed(() => ({
	douyin: visibleAccounts.value.filter((item) => item.platform === 'douyin'),
	kuaishou: visibleAccounts.value.filter((item) => item.platform === 'kuaishou'),
}));
const dragId = ref<string>();
const dropId = ref<string>();
function moveByKey(account: Account, event: KeyboardEvent) {
	if (!event.altKey || !['ArrowLeft', 'ArrowUp', 'ArrowRight', 'ArrowDown'].includes(event.key)) return;
	event.preventDefault();
	const group = accountGroups.value[account.platform];
	const shift = event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 1;
	moveAccount(account.id, group[group.indexOf(account) + shift]?.id);
}
function dragOver(account: Account, event: DragEvent) {
	if (!dragId.value || accounts.value[dragId.value]?.platform !== account.platform) return;
	event.preventDefault();
	dropId.value = account.id;
}
function dropAccount(account: Account, event: DragEvent) {
	if (!dragId.value || accounts.value[dragId.value]?.platform !== account.platform) return;
	event.preventDefault();
	moveAccount(dragId.value, account.id);
	clearDrag();
}
function clearDrag() {
	dragId.value = undefined;
	dropId.value = undefined;
}
</script>

<template>
	<div class="toolbar">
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
			<button class="btn primary" @click="patch({ add: '1' })">添加平台账号</button>
		</div>
	</div>
	<template v-for="platform in groups" :key="platform">
		<div class="group-title">
			<h3>{{ PLATFORMS[platform] }}</h3>
			<span class="muted small">{{ accountGroups[platform].length }} 个账号</span>
		</div>
		<div class="acc-grid">
			<article
				v-for="a in accountGroups[platform]"
				:key="a.id"
				class="card acc"
				:class="{ dragging: dragId === a.id, drop: dropId === a.id && dragId !== a.id }"
				tabindex="0"
				:aria-label="`${a.name}，按 Alt+方向键调整顺序`"
				@click="patch({ open: a.id })"
				@keydown.enter.self="patch({ open: a.id })"
				@keydown.self="moveByKey(a, $event)"
				@dragover="dragOver(a, $event)"
				@drop="dropAccount(a, $event)"
			>
				<div class="head">
					<span
						class="handle"
						title="拖动调整顺序"
						aria-hidden="true"
						draggable="true"
						@click.stop
						@dragstart="dragId = a.id"
						@dragend="clearDrag"
						><Icon name="grip" :size="16" filled
					/></span>
					<Avatar v-bind="a" :size="40" />
					<div>
						<b class="ellipsis">{{ a.name }}</b
						><span class="muted small ellipsis" style="display: block"
							>{{ a.handle ? '@' + a.handle : ''
							}}{{ a.remark ? (a.handle ? ' · ' : '') + a.remark : '' }}</span
						>
					</div>
					<span class="tag" :class="ACCOUNT_STATES[a.state][1]">{{
						ACCOUNT_STATES[a.state][0]
					}}</span>
				</div>
				<div v-for="task in running.filter((item) => item.account === a.id)" :key="task.id">
					<p class="small muted ellipsis">{{ MODES[task.mode] }} · {{ task.stage }}</p>
					<div class="bar" style="margin-top: 6px">
						<i :style="{ width: progress(task), background: 'var(--run)' }"></i>
					</div>
				</div>
				<div class="stats">
					<div>
						<small>今日线索</small><b>{{ a.today }}</b>
					</div>
					<div>
						<small>每日上限</small><b>{{ a.cap }}</b>
					</div>
					<div>
						<small>定时任务</small
						><b>{{
							data.schedules.filter((item) => item.enabled && item.accounts.includes(a.id)).length
						}}</b>
					</div>
				</div>
				<div class="foot">
					<span v-if="a.state === 'relogin'" style="color: var(--bad)">登录已失效，需重新扫码</span>
					<span v-else-if="a.state === 'captcha'" style="color: var(--warn-text)"
						>需在浏览器里完成平台验证</span
					>
					<span v-else>最近核验 {{ a.verified ? ago(a.verified, clock) : '—' }}</span>
					<span class="right">
						<button
							v-if="accountIssue(a)"
							class="btn sm"
							:disabled="!live || busy"
							@click.stop="verify(a.id)"
						>
							{{
								a.state === 'relogin' ? '重新登录' : a.state === 'unverified' ? '核验账号' : '去验证'
							}}
						</button>
						<button
							v-else-if="a.state !== 'running'"
							class="btn sm"
							@click.stop="navigate('tasks', { new: '1', acc: a.id })"
						>
							开始获客
						</button>
					</span>
				</div>
			</article>
			<button class="add-card" @click="patch({ add: '1', pf: platform })">
				＋ 添加{{ PLATFORMS[platform] }}账号
			</button>
		</div>
	</template>
</template>
