<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import Avatar from './Avatar.vue';
import Icon from './Icon.vue';
import TaskRow from './TaskRow.vue';
import WorkspaceFeedback from './WorkspaceFeedback.vue';
import { ACCOUNT_STATES, PLATFORMS, accountIssue, localDateTime, ruleText, taskHref, type Account } from './model';
import { useWorkspace } from './useWorkspace';

const props = defineProps<{ account: Account }>();
const emit = defineEmits<{ close: [] }>();
const confirmRemoval = defineModel<boolean>('confirmRemoval', { required: true });
const { busy, clock, data, live, navigate, openAccountFix, removeAccount, updateAccount } = useWorkspace();
const accountTasks = computed(() => data.tasks.filter(task => task.account === props.account.id).sort((first, second) => second.created - first.created).slice(0, 5));
const accountSchedules = computed(() => data.schedules.filter(schedule => schedule.accounts.includes(props.account.id)));
const remark = ref(props.account.remark);
const cap = ref(props.account.cap);
const cancelRemoveButton = ref<HTMLButtonElement>();
const removeButton = ref<HTMLButtonElement>();
watch(() => props.account.remark, value => { remark.value = value; });
watch(() => props.account.cap, value => { cap.value = value; });
watch(confirmRemoval, value => (value ? cancelRemoveButton.value : removeButton.value)?.focus(), { flush: 'post' });
const dirty = computed(() => remark.value.trim() !== props.account.remark || cap.value !== props.account.cap);
const banner = computed(() => {
	const { state, loginStage } = props.account;
	if (state === 'captcha') return { tone: 'warn', icon: 'shield', action: '去验证', text: '平台要求验证。请在该账号专用的浏览器窗口完成验证。' } as const;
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
				<span class="tag" :class="ACCOUNT_STATES[account.state][1]"><i v-if="account.state === 'running'" class="account-pulse" aria-hidden="true"></i>{{ ACCOUNT_STATES[account.state][0] }}</span>
			</div>
		</div>
		<button class="x" aria-label="关闭" @click="emit('close')"><Icon name="x" :size="18" /></button>
	</header>
	<div class="scroll">
		<WorkspaceFeedback />
		<div v-if="banner" class="banner account-banner" :class="banner.tone" role="status">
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
		<template v-if="confirmRemoval">
			<p role="status" class="small">确定从平台账号列表移除「{{ account.name }}」吗？</p>
			<button ref="cancelRemoveButton" class="btn sm" @click="confirmRemoval = false">取消</button>
			<button class="btn sm danger" :disabled="!live || busy || account.state === 'running'" @click="removeAccount(account.id)">确认移除</button>
		</template>
		<template v-else>
			<button ref="removeButton" class="btn sm danger" :disabled="!live || busy || account.state === 'running'" @click="confirmRemoval = true">移除账号</button>
			<div v-if="!accountIssue(account) && account.state !== 'running'" class="right">
				<button class="btn sm" @click="openAccountFix(account)">重新核验</button>
				<button class="btn sm primary" @click="navigate('tasks', { new: '1', pf: account.platform, acc: account.id })">用此账号开始获客</button>
			</div>
		</template>
	</footer>
</template>
