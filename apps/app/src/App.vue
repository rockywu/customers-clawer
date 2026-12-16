<script setup lang="ts">
import { computed, onMounted, onUnmounted, watch, reactive, ref } from 'vue';
import { invoke } from '@tauri-apps/api/core';
import logo from './logo.png';

const props = defineProps<{ username: string; sessionId: string }>();
defineEmits<{ logout: [] }>();
function callDesktop<T>(command: string, args = {}) {
  return invoke<T>(command, { ...args, sessionId: props.sessionId });
}

const platforms = { douyin: '抖音', kuaishou: '快手' };
const modes = {
  keyword: { name: '关键词找客', label: '找客关键词' },
  peer: { name: '同行找客', label: '同行主页链接' },
  live: { name: '直播找客', label: '直播间链接' },
};
const channels = {
  manual: '仅采集，手动触达',
  comment_reply: '自动回复评论（仅草稿）',
  private_message: '自动私信（仅草稿）',
};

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
    const records = await callDesktop<Draft[]>('list_drafts');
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
  const keywords = form.value.words
    .split(/[,，\n]/)
    .map((word) => word.trim())
    .filter(Boolean);
  saving.value = true;
  try {
    const result = await callDesktop<Draft>('save_draft', { draft: { ...draft.value, keywords } });
    restore(result);
    message.value = '已保存到本机';
  } catch (reason) {
    error.value = typeof reason === 'string' ? reason : '无法保存草稿，请重试。';
  } finally {
    saving.value = false;
  }
}

interface Job {
  id: number;
  source: string | null;
  nickname: string | null;
  target: number | null;
  stage: string;
  state: string;
  reads: number;
  created: number;
}
interface Snapshot {
  active: number | null;
  nickname: string | null;
  jobs: Job[];
  selected: number | null;
  leads: { name: string; comment: string; profile: string; source: string }[];
  total: number;
}
const snapshot = ref<Snapshot>();
const selected = ref<number | null>(null);
const page = ref(0);
const busy = ref(false);
const statusError = ref('');
const job = computed(() => snapshot.value?.jobs.find((j) => j.id === snapshot.value?.selected));
let revision = 0;
let timer: ReturnType<typeof setTimeout>;
async function refresh() {
  const request = ++revision;
  clearTimeout(timer);
  try {
    const next = await callDesktop<Snapshot>('overview', {
      platform: current.value.platform,
      selected: selected.value,
      offset: page.value * 25,
    });
    if (request !== revision) return;
    snapshot.value = next;
    statusError.value = '';
    if (next.active) timer = setTimeout(refresh, 1000);
  } catch (e) {
    if (request === revision) statusError.value = String(e);
  }
}
function show(id: number | null, index = 0) {
  selected.value = id;
  page.value = index;
  void refresh();
}
watch(
  () => current.value.platform,
  () => {
    snapshot.value = undefined;
    show(null);
  },
  { immediate: true },
);
onUnmounted(() => {
  revision++;
  clearTimeout(timer);
});
async function execute(action: 'authorize' | 'collect' | 'stop') {
  if (busy.value) return;
  busy.value = true;
  clearMessage();
  const platform = current.value.platform;
  try {
    if (action === 'stop') {
      await callDesktop('stop', { platform, id: snapshot.value?.active });
    } else {
      const keywords = form.value.words
        .split(/[,，\n]/)
        .map((word) => word.trim())
        .filter(Boolean);
      selected.value = await callDesktop<number>('launch', {
        platform,
        draft: action === 'collect' ? { ...draft.value, keywords } : null,
      });
      page.value = 0;
    }
  } catch (e) {
    error.value = String(e);
  } finally {
    await refresh();
    busy.value = false;
  }
}
onMounted(load);
</script>

<template>
  <header>
    <img :src="logo" width="32" height="32" alt="" />
    <strong>Customers Clawer</strong>
    <span>智能获客</span>
    <div class="software-user">{{ username }} · 已登录</div>
    <button class="logout" @click="$emit('logout')">退出软件账号</button>
  </header>

  <div class="workspace">
    <aside aria-label="平台与找客方式">
      <section v-for="(label, platform) in platforms" :key="platform">
        <h2>{{ label }}</h2>
        <button
          v-for="route in routes.filter((item) => item.platform === platform)"
          :key="route.id"
          type="button"
          :disabled="saving || busy"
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
      <div class="account">
        <span>{{ snapshot?.nickname ? '最近核验 · ' + snapshot.nickname : '尚未核验账号' }}</span>
        <button type="button" :disabled="busy || !!snapshot?.active" @click="execute('authorize')">
          {{ snapshot?.nickname ? '重新核验' : '授权' + platforms[current.platform] + '账号' }}
        </button>
      </div>
      <p class="caption">开始后将在 Chrome 中核验账号。线索只存本机，不会自动发送消息。</p>
      <p v-if="statusError" role="alert">
        {{ statusError }} <button @click="refresh">重试</button>
      </p>
      <section v-if="snapshot?.jobs.length" class="activity">
        <div class="account">
          <select
            aria-label="最近任务"
            :value="snapshot.selected"
            @change="show(Number(($event.target as HTMLSelectElement).value))"
          >
            <option v-for="j in snapshot.jobs" :key="j.id" :value="j.id">
              #{{ j.id }} · {{ j.source || '账号授权' }} ·
              {{ new Date(j.created * 1000).toLocaleString() }}
            </option>
          </select>
          <button
            v-if="snapshot.active"
            :disabled="busy || snapshot.jobs[0].state === 'stopping'"
            @click="execute('stop')"
          >
            停止 #{{ snapshot.active }}
          </button>
        </div>
        <p v-if="job" :role="job.state === 'failed' ? 'alert' : 'status'">
          {{ job.nickname }} {{ job.stage }}
          <span v-if="job.target">
            · 已读 {{ job.reads }} 条 · 已保存 {{ snapshot.total }} / {{ job.target }} 人</span
          >
        </p>
        <details v-if="snapshot.total" :key="job?.id" open>
          <summary>本地线索（{{ snapshot.total }}）</summary>
          <article v-for="lead in snapshot.leads" :key="lead.profile">
            <strong>{{ lead.name }}</strong
            >　{{ lead.comment }}
            <p>主页　{{ lead.profile }}</p>
            <p>来源　{{ lead.source }}</p>
          </article>
          <div class="account" v-if="snapshot.total > 25">
            <button :disabled="!page" @click="show(snapshot.selected, page - 1)">上一页</button>
            <span>{{ page + 1 }} / {{ Math.ceil(snapshot.total / 25) }}</span>
            <button
              :disabled="(page + 1) * 25 >= snapshot.total"
              @click="show(snapshot.selected, page + 1)"
            >
              下一页
            </button>
          </div>
        </details>
      </section>
      <p v-if="error" role="alert">{{ error }}</p>
      <p v-if="loading" role="status">正在读取草稿…</p>
      <div v-else-if="loadError" role="alert">
        {{ loadError }} <button type="button" @click="load">重试</button>
      </div>
      <form v-else :key="current.id" @submit.prevent="execute('collect')" @input="clearMessage">
        <fieldset :disabled="saving || busy">
          <label>
            {{ modes[current.mode].label }}
            <input
              v-model="draft.source"
              :placeholder="sourceHint"
              required
              maxlength="2048"
              :type="current.mode === 'keyword' ? 'text' : 'url'"
            />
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
                <option v-for="(label, value) in channels" :key="value" :value="value">
                  {{ label }}
                </option>
              </select>
            </label>
          </div>
          <label v-if="draft.channel !== 'manual'">
            每个视频最多触达人数
            <input type="number" min="1" max="50" required v-model.number="draft.perVideo" />
          </label>
          <div class="footer">
            <p role="status">{{ message }}</p>
            <button type="button" @click="save">{{ saving ? '保存中…' : '保存草稿' }}</button>
            <button
              class="primary"
              type="submit"
              :disabled="!!snapshot?.active || draft.channel !== 'manual'"
            >
              开始获客
            </button>
          </div>
        </fieldset>
      </form>
    </main>
  </div>
</template>
