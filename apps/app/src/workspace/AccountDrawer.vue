<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import Avatar from './Avatar.vue';
import Icon from './Icon.vue';
import Popconfirm from './Popconfirm.vue';
import TaskRow from './TaskRow.vue';
import WorkspaceFeedback from './WorkspaceFeedback.vue';
import { ACCOUNT_STATES, PLATFORMS, accountIssue, accountLeadCap, localDateTime, ruleText, taskHref, type Account } from './model';
import { useWorkspace } from './useWorkspace';

const props = defineProps<{ account: Account }>();
const emit = defineEmits<{ close: [] }>();
const { busy, clock, data, live, navigate, openAccountFix, removeAccount, updateAccount } = useWorkspace();
const accountTasks = computed(() => data.tasks.filter(task => task.account === props.account.id).sort((first, second) => second.created - first.created).slice(0, 5));
const accountSchedules = computed(() => data.schedules.filter(schedule => schedule.accounts.includes(props.account.id)));
const remark = ref(props.account.remark);
const cap = ref(props.account.cap);
watch(() => props.account.remark, value => { remark.value = value; });
watch(() => props.account.cap, value => { cap.value = value; });
const dirty = computed(() => remark.value.trim() !== props.account.remark || cap.value !== props.account.cap);
const banner = computed(() => {
	const { state, loginStage } = props.account;
	if (state === 'captcha') return { tone: 'warn', icon: 'shield', action: '核验登录', text: '上次任务遇到验证。这里可检查登录状态，采集验证请在任务窗口完成。' } as const;
	if (state === 'relogin') return { tone: 'bad', icon: 'alert', action: '重新登录', text: '平台登录已失效。重新登录前，绑定的定时任务不会使用此账号。' } as const;
	if (state === 'unverified') return { tone: 'accent', icon: 'shield', action: '核验账号', text: loginStage ? '上次核验未完成。请重新核验，再开始获客。' : '尚未核验。请先核验账号，再开始获客。' } as const;
});

function saveSettings() {
	if (!dirty.value || !Number.isInteger(cap.value) || cap.value < 1 || cap.value > 10000) return;
	updateAccount(props.account.id, remark.value.trim(), cap.value);
}
</script>

<template>
	<header class="account-drawer-head">
		<Avatar v-bind="account" :size="52" />
		<div class="acc-identity">
			<h2>{{ account.name }} <small v-if="account.handle" class="muted">@{{ account.handle }}</small></h2>
			<div class="account-labels">
				<span class="platform-pill" :class="account.platform"><Icon name="search" :size="13" />{{ PLATFORMS[account.platform] }}</span>
				<span v-if="account.policy?.paused" class="tag bad">已停用</span>
				<span v-else class="tag" :class="ACCOUNT_STATES[account.state][1]"><i v-if="account.state === 'running'" class="account-pulse" aria-hidden="true"></i>{{ ACCOUNT_STATES[account.state][0] }}</span>
			</div>
		</div>
		<button class="x" aria-label="关闭" @click="emit('close')"><Icon name="x" :size="18" /></button>
	</header>
	<div class="scroll">
		<WorkspaceFeedback />
		<div v-if="account.policy?.paused" class="banner account-banner bad" role="status">
			<Icon name="alert" :size="18" /><p>该账号已被管理员停用<template v-if="account.policy.reason">：{{ account.policy.reason }}</template></p>
		</div>
		<div v-else-if="banner" class="banner account-banner" :class="banner.tone" role="status">
			<Icon :name="banner.icon" :size="18" /><p>{{ banner.text }}</p>
			<button class="btn sm" :class="banner.tone === 'accent' ? 'primary' : banner.tone === 'warn' ? 'warn' : 'danger'" @click="openAccountFix(account)">{{ banner.action }}</button>
		</div>
		<section class="dsec" aria-labelledby="account-settings">
			<h3 id="account-settings">账号设置</h3>
			<form @submit.prevent="saveSettings">
				<div class="fr account-fields">
					<label class="f">备注名<input v-model="remark" class="input" placeholder="例如：主号" maxlength="80" :disabled="!live || busy" /></label>
					<label class="f">每日线索上限<input v-model.number="cap" class="input" type="number" min="1" max="10000" required :disabled="!live || busy" /></label>
				</div>
				<div class="account-settings-foot">
					<p class="muted small">浏览器资料单独保存在本机。<template v-if="account.verified">最近核验 {{ localDateTime(account.verified) }}，不代表现在仍在线。</template></p>
					<button v-if="live" class="btn sm" :disabled="!dirty || busy">保存设置</button>
				</div>
			</form>
		</section>
		<section v-if="account.policy" class="dsec" aria-labelledby="account-usage">
			<h3 id="account-usage">今日用量 / 上限（北京时间）</h3>
			<div class="card list">
				<div class="row"><span>线索</span><b>{{ account.policy.used.lead }} / {{ accountLeadCap(account) }}</b></div>
				<div class="row"><span>评论回复</span><b>{{ account.policy.used.comment }} / {{ account.policy.limits.comment }}</b></div>
				<div class="row"><span>私信</span><b>{{ account.policy.used.message }} / {{ account.policy.limits.message }}</b></div>
			</div>
			<p class="muted small">采集线索取本机与服务端较低的上限；所有账号每天合计最多发送 50 条。</p>
		</section>
		<section class="dsec" aria-labelledby="account-schedules">
			<h3 id="account-schedules">绑定的定时任务（{{ accountSchedules.length }}）</h3>
			<div class="card list">
				<a v-for="item in accountSchedules" :key="item.id" class="row account-schedule" :href="`#/schedules?edit=${encodeURIComponent(item.id)}`">
					<div class="main-col"><b>{{ item.name }}</b><p class="muted small">{{ ruleText(item.rule, clock) }}</p></div>
					<span class="tag" :class="{ ok: item.enabled }">{{ item.enabled ? '启用' : '暂停' }}</span>
				</a>
				<p v-if="!accountSchedules.length" class="empty">还没有绑定定时任务</p>
			</div>
		</section>
		<section class="dsec" aria-labelledby="account-recent">
			<h3 id="account-recent">最近任务</h3>
			<div class="card list">
				<TaskRow v-for="item in accountTasks" :key="item.id" :task="item" :account="account" :href="taskHref(item.id)" />
				<p v-if="!accountTasks.length" class="empty">还没有任务</p>
			</div>
		</section>
	</div>
	<footer class="account-drawer-foot">
		<Popconfirm label="移除账号" :question="`确定从平台账号列表移除「${account.name}」吗？`"
			confirm-label="确认移除" placement="top-start" :disabled="!live || busy || account.state === 'running'"
			@confirm="removeAccount(account.id)" />
		<div v-if="!account.policy?.paused && !accountIssue(account) && account.state !== 'running'" class="right">
			<button class="btn sm" @click="openAccountFix(account)">重新核验</button>
			<button class="btn sm primary" @click="navigate('tasks', { new: '1', pf: account.platform, acc: account.id })">用此账号开始获客</button>
		</div>
	</footer>
</template>
