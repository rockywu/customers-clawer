<script setup lang="ts">
import { computed, toRefs } from 'vue';
import Avatar from '../Avatar.vue';
import TaskRow from '../TaskRow.vue';
import { ACCOUNT_STATES, MODES, PLATFORMS, midnight, when } from '../model';
import { useWorkspace } from '../useWorkspace';

const { identity, accounts, busy, clock, data, issues, live, navigate, running, scheduled, verify, visibleAccounts } = useWorkspace();
const { preview, username, scriptVersion } = toRefs(identity);
const leadsToday = computed(() => visibleAccounts.value.reduce((count, item) => count + item.today, 0));
const today = computed(() => scheduled(midnight(clock.value), midnight(clock.value, 1)));
const elapsedToday = computed(() => today.value.filter(({ time }) => time <= +clock.value).length);
const upcoming = computed(() => scheduled(+clock.value, midnight(clock.value, 3)).slice(0, 6));
</script>

<template>
	<div class="kpis">
		<div class="card kpi tilt">
			<small>今日新线索</small><b>{{ leadsToday }}</b
			><span v-if="preview">比昨天同期多 18%</span><span v-else>今日已保存</span>
		</div>
		<div class="card kpi tilt">
			<small>运行中任务</small><b>{{ running.length }}</b
			><span>同时最多 {{ data.settings.windows }} 个浏览器窗口</span>
		</div>
		<div class="card kpi tilt">
			<small>今日定时</small><b>{{ elapsedToday }} / {{ today.length }}</b
			><span>已到点 / 今日计划次数</span>
		</div>
		<div class="card kpi tilt">
			<small>平台账号</small><b>{{ visibleAccounts.length }}</b
			><span v-if="issues.length" style="color: var(--bad)">{{ issues.length }} 个需要处理</span
			><span v-else-if="visibleAccounts.some((a) => a.state === 'running' && !a.verified)"
				>正在核验</span
			>
			<span v-else>{{ visibleAccounts.length ? '全部正常' : '尚未添加账号' }}</span>
		</div>
	</div>
	<div class="two">
		<div class="grid">
			<section class="card">
				<header>
					<h2>正在运行</h2>
					<span class="sub">每个账号同时只跑一个任务</span>
					<div class="right">
						<button class="btn sm" @click="navigate('tasks', { new: '1' })">新建任务</button>
					</div>
				</header>
				<div class="list" style="padding-top: 8px">
					<TaskRow
						v-for="task in running"
						:key="task.id"
						:task="task"
						:account="accounts[task.account]"
						@open="navigate('tasks', { open: String(task.id) })"
					/>
					<p v-if="!running.length" class="empty">当前没有任务在运行</p>
				</div>
			</section>
			<section class="card">
				<header>
					<h2>需要处理</h2>
					<span class="sub">处理后自动恢复定时运行</span>
				</header>
				<div class="list" style="padding-top: 8px">
					<div
						v-for="a in issues"
						:key="a.id"
						class="row"
						tabindex="0"
						@click="navigate('accounts', { open: a.id })"
						@keydown.enter.self="navigate('accounts', { open: a.id })"
					>
						<Avatar v-bind="a" />
						<div class="main-col">
							<b>{{ a.name }}</b>
							<span class="tag" :class="ACCOUNT_STATES[a.state][1]">{{
								ACCOUNT_STATES[a.state][0]
							}}</span>
							<p class="muted small">
								{{
									a.state === 'captcha'
										? '平台弹出验证，已暂停该账号今天的定时运行。打开浏览器完成验证后可恢复。'
										: a.state === 'unverified'
											? a.loginStage || '未核验'
											: '平台登录已失效，绑定它的定时任务会被跳过。'
								}}
							</p>
						</div>
						<button class="btn sm" :disabled="!live || busy" @click.stop="verify(a.id)">
							{{
								a.state === 'captcha' ? '去验证' : a.state === 'unverified' ? '核验账号' : '重新登录'
							}}
						</button>
					</div>
					<p v-if="!issues.length" class="empty">没有需要处理的事项</p>
				</div>
			</section>
		</div>
		<div class="grid">
			<section class="card">
				<header>
					<h2>接下来的定时</h2>
					<div class="right">
						<button class="btn sm ghost" @click="navigate('schedules')">全部定时</button>
					</div>
				</header>
				<div class="list" style="padding-top: 8px">
					<div
						v-for="{ item, time } in upcoming"
						:key="`${item.id}/${time}`"
						class="row"
						tabindex="0"
						role="button"
						@click="navigate('schedules', { edit: item.id })"
						@keydown.enter.self="navigate('schedules', { edit: item.id })"
					>
						<div style="width: 86px" class="small">
							<b>{{ when(time, clock) }}</b>
						</div>
						<div class="main-col">
							<b class="ellipsis" style="display: block">{{ item.name }}</b
							><span class="muted small"
								>{{ PLATFORMS[item.platform] }} · {{ MODES[item.mode] }} ·
								{{ item.accounts.length }} 个账号</span
							>
						</div>
					</div>
					<p v-if="!upcoming.length" class="empty">暂无定时任务</p>
				</div>
			</section>
			<section class="card">
				<header>
					<h2>软件授权</h2>
					<span class="sub">来自服务端，只读</span>
				</header>
				<div class="body">
					<table class="account-table" style="font-size: 13px">
						<tbody>
							<tr>
								<td class="muted">软件账号</td>
								<td>{{ username }}</td>
							</tr>
							<tr>
								<td class="muted">获客权限</td>
								<td><span class="tag ok">正常</span></td>
							</tr>
							<tr>
								<td class="muted">登录状态</td>
								<td>
									{{ preview ? '每 10 分钟自动续期，12月21日 08:40 后需重新输入密码' : '已登录' }}
								</td>
							</tr>
							<tr>
								<td class="muted">本设备</td>
								<td>{{ preview ? 'MacBook Pro · 已登记' : '已登记' }}</td>
							</tr>
							<tr>
								<td class="muted">脚本版本</td>
								<td>
									{{ preview ? 'v12 · 12月14日发布' : scriptVersion ? 'v' + scriptVersion : '—' }}
								</td>
							</tr>
						</tbody>
					</table>
				</div>
			</section>
		</div>
	</div>
</template>
