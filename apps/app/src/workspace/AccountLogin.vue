<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import Icon from './Icon.vue';
import WorkspaceFeedback from './WorkspaceFeedback.vue';
import { PLATFORMS, type Account, type Platform } from './model';
import { useWorkspace } from './useWorkspace';

const props = defineProps<{ account?: Account }>();
const emit = defineEmits<{ close: [] }>();
const { addAccount, availablePlatforms, busy, live, navigate, patch, query, verify, visibleAccounts } = useWorkspace();
const adding = computed(() => query.value.add === '1');
const platform = computed<Platform>(() => props.account?.platform ?? (query.value.pf === 'kuaishou' ? 'kuaishou' : query.value.pf === 'xhs' && availablePlatforms.value.xhs ? 'xhs' : 'douyin'));
const mode = computed(() => {
	if (query.value.login === 'captcha' || query.value.login === 'relogin' || query.value.login === 'check') return query.value.login;
	return props.account?.state === 'captcha' ? 'captcha' : props.account?.state === 'relogin' ? 'relogin' : 'check';
});
const trackingId = computed(() => adding.value ? query.value.login : props.account?.id);
const tracked = computed(() => visibleAccounts.value.find(account => account.id === trackingId.value && account.platform === platform.value));
const active = computed(() => tracked.value?.state === 'running' && !!tracked.value.loginStage);
const started = computed(() => adding.value ? !!query.value.login : !!query.value.login || active.value);
const title = computed(() => adding.value ? '添加平台账号' : mode.value === 'captcha' ? '核验登录状态' : mode.value === 'relogin' ? '重新登录' : '核验账号');
const browserAction = computed(() => mode.value === 'captcha' && !adding.value ? '打开账号专用浏览器'
	: mode.value === 'check' && !adding.value ? '打开浏览器并核验' : `打开${PLATFORMS[platform.value]}登录页`);
const stage = computed(() => tracked.value?.loginStage);
const verifiedBefore = computed(() => Number(query.value.verifiedBefore ?? 0));
const complete = computed(() => tracked.value?.state === 'ok' && tracked.value.verified > verifiedBefore.value && stage.value === '授权成功');
const steps = ['打开登录页', '扫码登录', '读取账号资料', '核验账号'];
const loginStages = ['请在 Chrome 官方页面登录并确认设备', '请在 Chrome 官方页面确认设备', '请在 Chrome 的抖音页面扫码登录', '请在 Chrome 的快手页面扫码登录', '请在 Chrome 的小红书页面扫码登录', '请返回官方登录页'];
const currentStep = computed(() => {
	if (complete.value) return steps.length;
	if (active.value && stage.value === '已核验账号') return 3;
	if (active.value && stage.value === '正在核对抖音本人资料') return 2;
	if (active.value && ['正在启动', '正在启动 Chrome', '正在打开官方页面'].includes(stage.value ?? '')) return 0;
	return 1;
});
const completedSteps = computed(() => currentStep.value !== 1 || (active.value && loginStages.includes(stage.value ?? '')) ? currentStep.value : 0);
const showSteps = computed(() => adding.value || mode.value === 'relogin');
const waiting = computed(() => !complete.value && (!stage.value || active.value || stage.value === '授权成功'));
const instruction = computed(() => complete.value ? '账号已核验'
	: !waiting.value ? '本次操作未完成'
	: !showSteps.value && mode.value === 'captcha' ? '请在账号专用浏览器确认登录状态'
	: currentStep.value === 0 || currentStep.value > 1 ? steps[currentStep.value] : '请在打开的浏览器窗口里登录');
const heading = ref<HTMLElement>();
watch(started, () => {
	if (document.activeElement === document.body) heading.value?.focus();
}, { flush: 'post' });

function launch() {
	if (adding.value) addAccount(platform.value);
	else if (props.account) verify(props.account, mode.value);
}
function openDetails() {
	if (tracked.value) navigate('accounts', { platform: query.value.platform, open: tracked.value.id });
}
</script>

<template>
	<header class="account-modal-head">
		<div>
			<div class="eyebrow">{{ adding ? 'ADD ACCOUNT' : mode === 'relogin' ? 'RELOGIN' : 'VERIFY' }}</div>
			<h2 id="dialog-title" ref="heading" tabindex="-1">{{ title }}</h2>
			<p v-if="account" class="muted">{{ account.name }} · {{ PLATFORMS[account.platform] }}</p>
		</div>
		<button class="x" aria-label="关闭" @click="emit('close')"><Icon name="x" :size="18" /></button>
	</header>
	<div v-if="!started" class="account-modal-body">
		<template v-if="adding">
			<p class="muted">会打开一个全新的浏览器窗口，请在平台的官方网页登录要添加的账号。软件不会读取你平时使用的浏览器。</p>
			<div class="pf-cards" role="group" aria-label="选择平台">
				<button v-for="(label, key) in availablePlatforms" :key="key" class="pfc" :aria-pressed="platform === key" :disabled="busy" @click="patch({ pf: key })">
					<span class="platform-logo" :class="key" aria-hidden="true">{{ PLATFORMS[key][0] }}</span>
					<span><b>{{ label }}</b><small>已添加 {{ visibleAccounts.filter(item => item.platform === key).length }} 个</small></span>
				</button>
			</div>
		</template>
		<div v-else class="banner account-banner" :class="mode === 'captcha' ? 'warn' : 'accent'">
			<Icon name="shield" :size="18" />
			<p v-if="mode === 'captcha'">此处只核验账号登录状态。采集时出现的验证需要在任务原窗口完成。</p>
			<p v-else-if="mode === 'relogin'">登录已失效。请在该账号专用的浏览器窗口重新登录原账号。</p>
			<p v-else>软件会打开该账号专用的浏览器窗口，核验登录状态和账号资料。</p>
		</div>
	</div>
	<div v-else class="account-modal-body lflow" :class="{ 'has-steps': showSteps }">
		<div class="lbrowser">
			<div class="browser-heading"><Icon name="screen" :size="16" />{{ PLATFORMS[platform] }} · 账号专用浏览器</div>
			<div class="browser-instructions" role="status">
				<b>{{ instruction }}</b>
				<p v-if="!waiting && !complete">请确认平台网页已完成登录或验证，再重试。</p>
				<p v-else-if="active && stage && loginStages.includes(stage)">{{ stage }}</p>
				<p v-if="waiting && !complete">登录或验证请在平台网页完成。没有收到新的状态时，此处不会自动跳到下一步。</p>
			</div>
		</div>
		<ol v-if="showSteps" class="steps" aria-label="登录步骤">
			<li v-for="(step, index) in steps" :key="step" :class="{ cur: waiting && index === currentStep, done: index < completedSteps }" :aria-current="waiting && index === currentStep ? 'step' : undefined">
				<span class="step-number" aria-hidden="true"><Icon v-if="index < completedSteps" name="check" :size="13" /><template v-else>{{ index + 1 }}</template></span>
				<span :aria-label="index < completedSteps ? `${step}（已完成）` : undefined">{{ step }}</span>
			</li>
		</ol>
	</div>
	<WorkspaceFeedback class="account-modal-status" />
	<footer class="account-modal-foot">
		<button class="btn" @click="emit('close')">{{ started ? '关闭' : '取消' }}</button>
		<button v-if="!started" class="btn primary" :disabled="!live || busy || account?.state === 'running'" @click="launch">
			<Icon name="screen" :size="16" />{{ busy ? '正在请求打开浏览器…' : browserAction }}
		</button>
		<template v-else>
			<button v-if="tracked && !waiting && !complete" class="btn primary" :disabled="!live || busy" @click="verify(tracked, mode)">重试核验</button>
			<button v-if="tracked" class="btn" :class="{ primary: waiting || complete }" @click="openDetails">查看账号详情</button>
		</template>
	</footer>
</template>
