<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import type { Lead } from './model';
import { customerKey } from './leadDisplay';
import { useWorkspace } from './useWorkspace';
import WorkspaceFeedback from './WorkspaceFeedback.vue';
import Popconfirm from './Popconfirm.vue';

const props = defineProps<{ leads: Lead[] }>();
const emit = defineEmits<{ close: [] }>();
const { busy, accounts, saveReplies } = useWorkspace();
const dialog = ref<HTMLDialogElement>();
onMounted(() => dialog.value?.showModal());
// Freeze source and revision while editing, even across snapshot refreshes.
const rows = ref(props.leads.map(lead => ({
	lead, channel: lead.mode === 'live' ? 'private_message' : lead.localReply?.channel ?? lead.detail?.channel ?? 'private_message',
	text: lead.localReply?.text ?? lead.detail?.draft ?? '',
})));
const error = computed(() => {
	if (rows.value.length > 100) return '一次最多编辑 100 条，请缩小选择范围。';
	if (rows.value.some(({ lead }) => !lead.canEditReply || !lead.subject)) return '请只选择任务已结束、未发送且未被拦截的记录。';
	if (new Set(rows.value.map(({ lead }) => customerKey(lead))).size !== rows.value.length) return '同一客户请只选择一条来源。';
	return '';
});
const valid = computed(() => !error.value && rows.value.every(row => row.text.trim() && Array.from(row.text).length <= 100));
const removable = computed(() => rows.value.every(({ lead }) => lead.localReply) && rows.value.length <= 100);
function save(clear = false) {
	if (busy.value || !(clear ? removable.value : valid.value)) return;
	saveReplies(rows.value.map(({ lead, text, channel }) => ({
		job: lead.task, subject: lead.subject!, revision: lead.localReply?.revision,
		reply: clear ? null : { channel, text: text.trim() },
	})), () => emit('close'));
}
</script>
<template>
	<dialog ref="dialog" aria-label="编辑本地草稿" @cancel.prevent="!busy && emit('close')">
		<header><h2>编辑本地草稿 · {{ rows.length }} 条</h2><button type="button" class="x" :disabled="busy" aria-label="关闭" @click="emit('close')">×</button></header>
		<p class="small muted">逐人核对回复，保存后可在触达记录中查看。只保存在本机，不发送消息，不改动任务原稿。</p>
		<WorkspaceFeedback />
		<p v-if="error" class="warn-text" role="alert">{{ error }}</p>
		<div v-if="!error || removable" class="entries">
			<section v-for="row in rows" :key="row.lead.id">
				<header><strong>{{ row.lead.name }}</strong><span class="small muted">#{{ row.lead.task }} · {{ accounts[row.lead.account]?.name }}</span></header>
				<p>{{ row.lead.comment }}</p>
				<div class="line">
					<select v-model="row.channel" class="input" :aria-label="row.lead.name + ' 的触达方式'" :disabled="busy || row.lead.mode === 'live'">
						<option value="private_message">私信</option>
						<option v-if="row.lead.mode !== 'live'" value="comment_reply">评论回复</option>
					</select>
					<input v-model="row.text" class="input" :aria-label="row.lead.name + ' 的回复'" :disabled="busy" placeholder="填写单行回复，最多 100 字" />
					<small :class="{ 'warn-text': Array.from(row.text).length > 100 }">{{ Array.from(row.text).length }}/100</small>
				</div>
			</section>
		</div>
		<footer>
			<Popconfirm v-if="removable" label="撤销本地草稿" placement="top-start" question="撤销所选记录的本地编辑？" confirm-label="撤销" :disabled="busy" @confirm="save(true)">保留采集任务的原始记录。</Popconfirm>
			<button type="button" class="btn sm" :disabled="busy" @click="emit('close')">取消</button>
			<button type="button" class="btn sm primary" :disabled="busy || !valid" @click="save()">保存草稿</button>
		</footer>
	</dialog>
</template>
<style scoped>
dialog { margin: auto; width: min(680px, 92vw); padding: 22px; background: var(--panel); color: inherit; border: 1px solid var(--border); border-radius: 14px; }
dialog[open] { display: grid; gap: 12px; }
dialog::backdrop { background: #10182855; }
header, footer, .line { display: flex; gap: 10px; align-items: center; justify-content: space-between; }
.entries { max-height: 54vh; overflow: auto; }
section { display: grid; gap: 9px; border-top: 1px solid var(--border); padding-block: 14px; overflow-wrap: anywhere; }
select.input { width: 110px; }
input { flex: 1; min-width: 0; }
footer { justify-content: flex-end; }
footer > :first-child:not(button) { margin-right: auto; }
</style>
