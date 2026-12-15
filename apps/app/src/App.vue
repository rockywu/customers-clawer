<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import { invoke } from '@tauri-apps/api/core';
import logo from './logo.png';

const platforms = { douyin: '抖音', kuaishou: '快手' };
const modes = {
  keyword: { name: '关键词找客', label: '找客关键词' },
  peer: { name: '同行找客', label: '同行主页链接' },
  live: { name: '直播找客', label: '直播间链接' },
};
const channels = { manual: '手动触达', comment_reply: '自动回复评论', private_message: '自动私信' };

interface Route {
  platform: keyof typeof platforms;
  mode: keyof typeof modes;
  id: string;
}
interface Draft {
  platform: Route['platform'];
  mode: Route['mode'];
  source: string;
  target: number;
  keywords: string[];
  channel: keyof typeof channels;
  perVideo: number;
}

declare const __CRAWLER_ROUTES__: Route[];
const routes = __CRAWLER_ROUTES__;
const current = ref(routes[0]);
const forms = reactive<Record<string, { draft: Draft; words: string }>>({});
const saved = reactive<Record<string, Draft>>({});
const loading = ref(true);
const saving = ref(false);
const loadError = ref('');
const message = ref('');
const error = ref('');

for (const { platform, mode, id } of routes) {
  forms[id] = {
    draft: { platform, mode, source: '', keywords: [], target: 20, channel: 'manual', perVideo: 1 },
    words: '',
  };
}

const form = computed(() => forms[current.value.id]);
const draft = computed(() => form.value.draft);
const sourceHint = computed(() => {
  if (draft.value.mode === 'keyword') return '例如，小户型装修';
  const douyin = draft.value.platform === 'douyin';
  if (draft.value.mode === 'peer') {
    return douyin ? 'https://www.douyin.com/user/…' : 'https://www.kuaishou.com/profile/…';
  }
  return douyin ? 'https://live.douyin.com/…' : 'https://live.kuaishou.com/u/…';
});

function clearMessage() {
  error.value = '';
  message.value = '';
}

function select(route: Route) {
  current.value = route;
  clearMessage();
}

function restore(record: Draft) {
  const key = record.platform + '.' + record.mode;
  saved[key] = record;
  forms[key] = { draft: { ...record }, words: record.keywords.join('，') };
}

async function load() {
  loading.value = true;
  loadError.value = '';
  try {
    const records = await invoke<Draft[]>('list_drafts');
    records.forEach(restore);
  } catch (reason) {
    loadError.value = typeof reason === 'string' ? reason : '请从桌面应用打开本地草稿。';
  } finally {
    loading.value = false;
  }
}

async function save() {
  if (saving.value) return;
  clearMessage();
  const keywords = form.value.words.split(/[,，\n]/).map(word => word.trim()).filter(Boolean);
  saving.value = true;
  try {
    const result = await invoke<Draft>('save_draft', { draft: { ...draft.value, keywords } });
    restore(result);
    message.value = '已保存到本机';
  } catch (reason) {
    error.value = typeof reason === 'string' ? reason : '无法保存草稿，请重试。';
  } finally {
    saving.value = false;
  }
}

onMounted(load);
</script>

<template>
  <header>
    <img :src="logo" width="32" height="32" alt="" />
    <strong>Customers Clawer</strong>
    <span>智能获客</span>
  </header>

  <div class="workspace">
    <aside aria-label="平台与找客方式">
      <section v-for="(label, platform) in platforms" :key="platform">
        <h2>{{ label }}</h2>
        <button
          v-for="route in routes.filter(item => item.platform === platform)"
          :key="route.id"
          type="button"
          :disabled="saving"
          :aria-pressed="current.id === route.id"
          @click="select(route)"
        >
          {{ modes[route.mode].name }}
          <span v-if="saved[route.id]">已存</span>
        </button>
      </section>
    </aside>

    <main>
      <h1>{{ platforms[current.platform] }} · {{ modes[current.mode].name }}</h1>
      <p class="caption">每种找客方式可保存一份本地草稿。当前版本仅保存配置。</p>
      <p v-if="loading" role="status">正在读取草稿…</p>
      <div v-else-if="loadError" role="alert">
        {{ loadError }} <button type="button" @click="load">重试</button>
      </div>
      <form v-else :key="current.id" @submit.prevent="save" @input="clearMessage">
        <fieldset :disabled="saving">
          <label>
            {{ modes[current.mode].label }}
            <input v-model="draft.source" :placeholder="sourceHint" required maxlength="2048"
              :type="current.mode === 'keyword' ? 'text' : 'url'" />
          </label>
          <label>
            评论关键词 <small>选填，最多 10 个</small>
            <input v-model="form.words" placeholder="用逗号分隔，例如价格，怎么联系" />
          </label>
          <div class="row">
            <label>
              目标线索数
              <input type="number" required min="1" max="10000" v-model.number="draft.target" />
            </label>
            <label v-if="current.mode !== 'live'">
              触达方式
              <select v-model="draft.channel">
                <option v-for="(label, value) in channels" :key="value" :value="value">{{ label }}</option>
              </select>
            </label>
          </div>
          <label v-if="draft.channel !== 'manual'">
            每个视频最多触达人数
            <input type="number" min="1" max="50" required v-model.number="draft.perVideo" />
          </label>
          <div class="footer">
            <p v-if="error" role="alert">{{ error }}</p>
            <p v-else role="status">{{ message }}</p>
            <button class="primary" type="submit">{{ saving ? '保存中…' : '保存草稿' }}</button>
          </div>
        </fieldset>
      </form>
    </main>
  </div>
</template>
