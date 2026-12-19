<script setup lang="ts">
import { defineAsyncComponent, onMounted, onUnmounted, ref } from 'vue';
import { invoke, isTauri } from '@tauri-apps/api/core';
import Workspace from './App.vue';
import logo from './logo.png';

interface Identity { username: string; sessionId: string; scriptVersion?: number | null }
const desktop = isTauri();
const workbenchLabel = import.meta.env.DEV ? '脚本开发' : '';
const showWorkbench = ref(import.meta.env.DEV && new URLSearchParams(location.search).has('workflow-dev'));
const Workbench = import.meta.env.DEV ? defineAsyncComponent(() => import('./dev/WorkflowWorkbench.vue')) : undefined;
const preview = !desktop || import.meta.env.MODE === 'layout';
const current = ref<Identity | null>(null);
const username = ref('');
const password = ref('');
const newPassword = ref('');
const change = ref(false);
const busy = ref(false);
const reason = ref('');
let revision = 0;
let timer: ReturnType<typeof setTimeout>;
function reset() {
  password.value = '';
  newPassword.value = '';
  change.value = false;
  current.value = null;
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
      reason.value = '暂时无法核验软件登录状态。';
    }
  }
}
async function poll() {
  await sync();
  timer = setTimeout(poll, 1000);
}
onMounted(() => { if (desktop) void poll(); });
onUnmounted(() => { ++revision; clearTimeout(timer); });
async function login() {
  if (busy.value) return;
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
  } catch (error) {
    reason.value = String(error);
    if (reason.value.includes('设置新密码')) change.value = true;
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
  catch (error) { reason.value = String(error); }
  finally { busy.value = false; }
}
</script>
<template>
  <component v-if="Workbench && showWorkbench" :is="Workbench" @close="showWorkbench = false" />
  <button v-else-if="Workbench && !current && !desktop" class="btn" @click="showWorkbench = true">{{ workbenchLabel }}</button>
  <Workspace v-if="!(Workbench && showWorkbench) && (!desktop || current)" :key="current?.sessionId ?? 'layout'" :username="current?.username ?? 'rocky'" :session-id="current?.sessionId" :script-version="current?.scriptVersion" :preview="preview" :can-logout="desktop" @logout="logout" />
  <div v-else-if="!showWorkbench" class="signin-screen">
    <form class="signin" @submit.prevent="login">
      <div class="brand"><img :src="logo" alt="" width="34" height="34" /> Customers Clawer</div>
      <h1>登录智能获客</h1>
      <label>软件账号<input class="input" v-model="username" required autocomplete="username" maxlength="80" placeholder="请输入软件账号" /></label>
      <label>{{ change ? '初始密码' : '密码' }}<input class="input" v-model="password" type="password" required autocomplete="current-password" maxlength="256" placeholder="请输入密码" /></label>
      <label v-if="change">新密码<input class="input" v-model="newPassword" type="password" required autocomplete="new-password" minlength="12" maxlength="256" placeholder="至少 12 个字符" /></label>
      <p v-if="reason" role="alert">{{ reason }}</p>
      <button class="btn primary" :disabled="busy">{{ change ? '修改密码并登录' : '登录' }}</button>
    </form>
  </div>
</template>
