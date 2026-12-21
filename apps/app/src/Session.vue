<script setup lang="ts">
import { defineAsyncComponent, onMounted, onUnmounted, ref, watch } from 'vue';
import { invoke, isTauri } from '@tauri-apps/api/core';
import Workspace from './App.vue';
import Icon from './workspace/Icon.vue';
import WorkspaceBackground from './workspace/WorkspaceBackground.vue';

interface Identity { username: string; sessionId: string; scriptVersion?: number | null }
const desktop = isTauri();
const workbenchLabel = import.meta.env.DEV ? '脚本开发' : '';
const showWorkbench = ref(import.meta.env.DEV && new URLSearchParams(location.search).has('workflow-dev'));
const Workbench = import.meta.env.DEV ? defineAsyncComponent(() => import('./dev/WorkflowWorkbench.vue')) : undefined;
const preview = !desktop || import.meta.env.MODE === 'layout';
const previewLogin = ref(!desktop && location.hash === '#/login');
const current = ref<Identity | null>(null);
const usernameInput = ref<HTMLInputElement>();
const username = ref('');
const password = ref('');
const newPassword = ref('');
const visiblePassword = ref<'current' | 'new' | null>(null);
const change = ref(false);
const busy = ref(false);
const reason = ref('');
const loginFailed = ref(false);
const previewNotice = '这里只预览登录页，请在桌面应用中登录。';
let revision = 0;
let timer: ReturnType<typeof setTimeout>;
let mounted = true;
function reset() {
  password.value = '';
  newPassword.value = '';
  visiblePassword.value = null;
  change.value = false;
  loginFailed.value = false;
  current.value = null;
}
function updatePreviewLogin() {
  previewLogin.value = location.hash === '#/login';
  if (!previewLogin.value) {
    reset();
    username.value = '';
    reason.value = '';
  }
}
function loginMessage(error: string) {
  switch (error) {
    case '请检查账号、密码或新密码格式。':
      return change.value ? '请检查账号、初始密码和新密码。' : '账号或密码不对，请重试。';
    case '无法连接本地授权服务，请检查服务状态。':
      return '登录服务连不上，请检查服务是否已启动。';
    case '无法连接桌面授权组件，请检查设备配置。':
      return '桌面授权组件连不上，请检查设备配置。';
    case '账号已停用，请联系管理员。':
    case '登录尝试过于频繁，请稍后再试。':
    case '请等待上一会话停止后重新登录。':
    case '软件会话已失效，请重新登录。':
    case '无法核验获客授权。':
      return error;
    default:
      return '暂时无法登录，请稍后再试。';
  }
}
async function sync() {
  if (busy.value) return;
  const version = ++revision;
  try {
    const user = await invoke<Identity | null>('software_session');
    if (version !== revision) return;
    if (current.value && !user) {
      reset();
      reason.value = '软件会话已结束，请重新登录。';
    }
    current.value = user;
  } catch {
    if (version === revision) {
      reset();
      reason.value = '暂时无法核验登录状态，可以重新登录。';
    }
  }
}
async function poll() {
  await sync();
  if (mounted) timer = setTimeout(poll, 1000);
}
watch(usernameInput, input => input?.focus(), { flush: 'post' });
onMounted(() => {
  if (desktop) void poll();
  else window.addEventListener('hashchange', updatePreviewLogin);
});
onUnmounted(() => {
  mounted = false;
  ++revision;
  clearTimeout(timer);
  if (!desktop) window.removeEventListener('hashchange', updatePreviewLogin);
});
async function login() {
  if (busy.value) return;
  visiblePassword.value = null;
  if (previewLogin.value) {
    password.value = '';
    reason.value = previewNotice;
    return;
  }
  ++revision;
  busy.value = true;
  reason.value = '';
  try {
    current.value = await invoke<Identity>('software_login', {
      input: { username: username.value.trim(), password: password.value, newPassword: newPassword.value },
    });
    password.value = '';
    newPassword.value = '';
    change.value = false;
    loginFailed.value = false;
  } catch (error) {
    const message = String(error);
    if (message.includes('设置新密码')) {
      change.value = true;
      reason.value = '首次登录或密码已重置，请设置新密码。';
    } else {
      reason.value = loginMessage(message);
      loginFailed.value = true;
    }
  } finally { busy.value = false; }
}
async function logout() {
  if (!current.value || busy.value) return;
  ++revision;
  const { sessionId } = current.value;
  busy.value = true;
  reason.value = '';
  reset();
  try { await invoke('software_logout', { sessionId }); }
  catch { reason.value = '未能确认退出，请稍后重试。'; }
  finally { busy.value = false; }
}
</script>
<template>
	<component v-if="Workbench && showWorkbench" :is="Workbench" @close="showWorkbench = false" />
	<Workspace v-if="!showWorkbench && ((!desktop && !previewLogin) || current)" :key="current?.sessionId ?? 'layout'" :username="current?.username ?? 'rocky'" :session-id="current?.sessionId" :script-version="current?.scriptVersion" :preview="preview" :can-logout="desktop" @logout="logout">
		<template v-if="Workbench && !desktop" #preview-tools>
			<button type="button" class="btn sm" @click="showWorkbench = true">{{ workbenchLabel }}</button>
		</template>
	</Workspace>
	<main v-else-if="!showWorkbench" class="signin-screen">
		<WorkspaceBackground />
		<form class="card signin" aria-labelledby="signin-heading" @submit.prevent="login">
			<div class="signin-orb" aria-hidden="true"></div>
			<div class="signin-brand">
				<span class="logo-mark"><Icon name="radar" :size="20" /></span>
				<div><span>获客雷达</span><small>CUSTOMERS CLAWER</small></div>
			</div>
			<h1 id="signin-heading">登录智能获客</h1>
			<div class="signin-field">
				<label for="signin-username">软件账号</label>
				<input id="signin-username" ref="usernameInput" class="input" v-model="username" required autocomplete="username" maxlength="80" placeholder="请输入软件账号" />
			</div>
			<div class="signin-field">
				<label for="signin-password">{{ change ? '初始密码' : '密码' }}</label>
				<div class="signin-password">
					<input id="signin-password" class="input" v-model="password" :type="visiblePassword === 'current' ? 'text' : 'password'" required autocomplete="current-password" maxlength="256" placeholder="请输入密码" />
					<button type="button" :disabled="busy" :aria-label="visiblePassword === 'current' ? '隐藏密码' : '显示密码'" @click="visiblePassword = visiblePassword === 'current' ? null : 'current'">{{ visiblePassword === 'current' ? '隐藏' : '显示' }}</button>
				</div>
			</div>
			<div v-if="change" class="signin-field">
				<label for="signin-new-password">新密码</label>
				<div class="signin-password">
					<input id="signin-new-password" class="input" v-model="newPassword" :type="visiblePassword === 'new' ? 'text' : 'password'" required autocomplete="new-password" minlength="12" maxlength="256" placeholder="至少 12 个字符" />
					<button type="button" :disabled="busy" :aria-label="visiblePassword === 'new' ? '隐藏新密码' : '显示新密码'" @click="visiblePassword = visiblePassword === 'new' ? null : 'new'">{{ visiblePassword === 'new' ? '隐藏' : '显示' }}</button>
				</div>
			</div>
			<p v-if="reason" class="signin-error" role="alert"><Icon name="alert" :size="14" />{{ reason }}</p>
			<button type="submit" class="btn primary signin-submit" :disabled="busy" :aria-busy="busy">
				<span v-if="busy" class="signin-spinner" aria-hidden="true"></span>
				{{ busy ? '正在登录…' : change ? '修改密码并登录' : loginFailed ? '重试登录' : '登录' }}
			</button>
			<p class="signin-note">{{ previewLogin ? '当前为界面预览，不会提交账号或密码。' : '请使用管理员分配的软件账号。' }}</p>
		</form>
	</main>
</template>

<style scoped>
.signin-screen {
  min-height: 100vh;
  padding: 24px;
  display: grid;
  place-items: center;
  isolation: isolate;
  background: radial-gradient(60% 50% at 50% 40%, rgba(var(--accent-rgb), .10), transparent 70%), var(--bg);
}
.signin {
  position: relative;
  display: grid;
  gap: 16px;
  width: min(400px, 100%);
  padding: 34px 34px 30px;
  backdrop-filter: blur(var(--blur));
  box-shadow: var(--shadow), 0 1px 0 rgba(255, 255, 255, .03) inset;
  animation: signin-enter .6s var(--ease) both;
}
[data-theme='neon'] .signin::after {
  content: '';
  position: absolute;
  inset: 6px;
  pointer-events: none;
  background: linear-gradient(var(--accent), var(--accent)) top left / 12px 1px,
    linear-gradient(var(--accent), var(--accent)) top left / 1px 12px,
    linear-gradient(var(--accent), var(--accent)) bottom right / 12px 1px,
    linear-gradient(var(--accent), var(--accent)) bottom right / 1px 12px;
  background-repeat: no-repeat;
  opacity: .55;
}
.signin-orb {
  position: relative;
  width: 120px;
  height: 120px;
  margin: 0 auto 4px;
  overflow: hidden;
  border: 1px solid rgba(var(--accent-rgb), .35);
  border-radius: 50%;
  background: radial-gradient(circle, var(--accent-soft), transparent 70%);
}
.signin-orb::before,
.signin-orb::after {
  content: '';
  position: absolute;
  border-radius: 50%;
}
.signin-orb::before {
  inset: 0;
  background: conic-gradient(rgba(var(--accent-rgb), .5), transparent 25%);
  animation: signin-spin 2.8s linear infinite;
}
.signin-orb::after {
  inset: 28%;
  border: 1px solid rgba(var(--accent-rgb), .3);
}
.signin-brand {
  display: flex;
  align-items: center;
  gap: 12px;
  font-weight: 650;
}
.signin-brand small {
  display: block;
  font: 10.5px var(--mono);
  color: var(--muted);
  letter-spacing: .14em;
}
.signin h1 {
  margin: 6px 0 0;
  font-size: 22px;
}
.signin-field {
  display: grid;
  min-width: 0;
  gap: 6px;
  font-size: 13px;
  color: var(--muted);
}
.signin-field .input {
  height: 38px;
  padding: 0 12px;
  border-color: var(--line-2);
  border-radius: 10px;
}
.signin-field .input::placeholder {
  color: var(--muted);
  opacity: 1;
}
.signin-field .input:focus {
  border-color: transparent;
  background: linear-gradient(var(--panel-solid), var(--panel-solid)) padding-box, var(--grad) border-box;
  box-shadow: 0 0 0 4px var(--accent-soft);
}
.signin-password {
  position: relative;
}
.signin-password .input {
  padding-right: 60px;
}
.signin-password button {
  position: absolute;
  inset: 4px 4px 4px auto;
  min-width: 44px;
  font-size: 12px;
  color: var(--accent-text);
}
.signin-password button:hover:not(:disabled) {
  background: var(--accent-soft);
}
.signin-error,
.signin-submit {
  display: flex;
  align-items: center;
  gap: 6px;
}
.signin-error {
  color: var(--danger);
  font-size: 12.5px;
}
.signin-error svg {
  flex: none;
}
.signin-submit {
  position: relative;
  justify-content: center;
  height: 42px;
  overflow: hidden;
  box-shadow: var(--glow);
}
.signin-submit:not(:disabled)::after {
  content: '';
  position: absolute;
  inset: 0;
  pointer-events: none;
  background: linear-gradient(105deg, transparent 35%, rgba(255, 255, 255, .4) 50%, transparent 65%);
  transform: translateX(-120%);
  animation: signin-shine 2.8s 1s infinite;
}
.signin-spinner {
  width: 16px;
  height: 16px;
  border: 2px solid color-mix(in srgb, currentColor 25%, transparent);
  border-top-color: currentColor;
  border-radius: 50%;
  animation: signin-spin .8s linear infinite;
}
.signin-note {
  color: var(--muted);
  font-size: 12.5px;
  text-align: center;
}
@keyframes signin-enter {
  from { opacity: 0; transform: translateY(16px) scale(.98); }
}
@keyframes signin-spin {
  to { transform: rotate(360deg); }
}
@keyframes signin-shine {
  40%, 100% { transform: translateX(120%); }
}
@media (prefers-reduced-motion: reduce) {
  .signin,
  .signin-orb::before,
  .signin-submit:not(:disabled)::after,
  .signin-spinner { animation: none; }
}
</style>
