<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { taskSourceError, type Account } from './model';
import { useWorkspace } from './useWorkspace';

const props = defineProps<{ mode: 'peer' | 'live'; account?: Account; source: string }>();
const emit = defineEmits<{ pick: [url: string] }>();
const { busy, browseAccount, pickTarget, stopBrowse } = useWorkspace();
const searchable = computed(() => props.account?.state === 'ok' || props.account?.state === 'captcha');
const keyword = ref('');
const job = ref<number>();
const label = computed(() => props.mode === 'peer' ? '同行' : '直播间');
const current = computed(() => props.account?.browse?.id === job.value ? props.account?.browse : undefined);
const candidate = computed(() => {
	const url = current.value?.url;
	return url && !taskSourceError('douyin', props.mode, url) ? url : '';
});
let disposed = false;
function search() {
	if (!props.account || !searchable.value || !keyword.value.trim() || busy.value) return;
	filled.value = false;
	void browseAccount(props.account.id, { kind: 'search', mode: props.mode, keyword: keyword.value.trim() }, id => {
		if (disposed) stopBrowse(id);
		else job.value = id;
	});
}
const filled = ref(false);
function cancel() {
	if (!job.value || busy.value) return;
	const id = job.value;
	job.value = undefined;
	void stopBrowse(id);
}
function confirm() {
	const offer = current.value;
	if (offer && props.account && candidate.value && !offer.selected && !busy.value)
		void pickTarget(props.account.id, offer.id, offer.token, false);
}
// Keep the picker alive until the form accepts the exact link approved by
// Playwright. An unmount or account switch instead cancels the original job.
watch([current, busy], async ([offer, pending]) => {
	if (pending || !offer?.selected || filled.value || !candidate.value || !props.account) return;
	const account = props.account.id;
	filled.value = true;
	emit('pick', candidate.value);
	await nextTick();
	if (!disposed && current.value?.token === offer.token && props.source === offer.url)
		await pickTarget(account, offer.id, offer.token, true);
});
onBeforeUnmount(() => {
	disposed = true;
	if (job.value) void stopBrowse(job.value);
});
</script>
<template>
	<div class="picker">
		<div v-if="!current" class="search-row">
			<input v-model="keyword" class="input" maxlength="50" :aria-label="'查找' + label + '的关键词'" placeholder="输入搜索词" @keydown.enter.prevent="!$event.isComposing && search()" />
			<button class="btn sm" type="button" :disabled="busy || !keyword.trim() || !searchable" @click="search">查找{{ label }}</button>
		</div>
		<p v-if="!account" class="small muted">查找时请只勾选一个抖音账号。填好链接后可再勾选其他账号。</p>
		<p v-else-if="!current && account.state === 'captcha'" role="status" class="small warn-text">请重新查找，在原账号窗口完成平台要求的本人验证。</p>
		<p v-else-if="!current && account.state === 'running'" role="status" class="small muted">此账号的浏览器正在使用中，请等窗口关闭后再查找。</p>
		<p v-else-if="!current && job && !filled" role="status" class="small muted">{{ account.loginStage || '查找已结束' }}</p>
		<template v-if="current">
			<p class="small muted" role="status">{{ filled ? '链接已回填，正在关闭查找窗口' : candidate ? '可在 Chrome 右上角确认，也可在此使用链接' : account?.loginStage || '正在打开 Chrome' }}</p>
			<p v-if="candidate && !filled" class="small">{{ candidate }}</p>
			<div v-if="!filled" class="search-row">
				<button class="btn sm" type="button" :disabled="busy" @click="cancel">取消查找</button>
				<button class="btn sm primary" type="button" :disabled="busy || !candidate" @click="confirm">使用这个{{ label }}链接</button>
			</div>
		</template>
	</div>
</template>
<style scoped>
.picker { display: grid; gap: 6px; margin-top: 12px; overflow-wrap: anywhere; }
.search-row { display: flex; gap: 8px; }
.search-row input { min-width: 0; flex: 1; }
.search-row button { flex: none; }
</style>
