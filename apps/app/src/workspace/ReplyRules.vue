<script setup lang="ts">
import { computed, ref } from 'vue';
import type { Draft } from './model';
const props = defineProps<{ canSend: boolean }>();
const form = defineModel<Draft>({ required: true });
const expanded = ref(false);
const choices = [['save', '只保存客户'], ['draft', '生成草稿'], ['send', '自动发送']] as const;
const channels = [['private_message', '私信'], ['comment_reply', '回复原评论']] as const;
const onlySave = computed(() => !form.value.ai || form.value.mode === 'live');
const outcome = computed(() => onlySave.value || form.value.channel === 'manual' ? 'save' : form.value.ai?.send ? 'send' : 'draft');
const customLimit = computed(() => form.value.platform === 'douyin' && form.value.mode === 'keyword');
const channelName = computed(() => form.value.channel === 'private_message' ? '私信' : '评论');
const summary = computed(() => {
	if (outcome.value === 'save') return '只保存客户，不发送消息';
	if (outcome.value === 'draft') return `生成${channelName.value}草稿，不发送`;
	return `${channelName.value === '私信' ? '自动发私信' : '自动回复评论'} · 每作品最多 ${customLimit.value ? form.value.perVideo : 1} 人`;
});
function choose(choice: typeof choices[number][0]) {
	const ai = form.value.ai;
	if (!ai || onlySave.value || (choice === 'send' && !props.canSend)) return;
	if (choice === 'save') form.value.channel = 'manual';
	else if (form.value.channel === 'manual') form.value.channel = 'private_message';
	ai.send = choice === 'send';
}
</script>
<template>
	<section class="after" aria-labelledby="after-title" :class="{ sending: outcome === 'send' }">
		<div class="after-line">
			<span id="after-title">找到客户后</span>
			<span class="after-state">{{ summary }}</span>
			<button v-if="!onlySave" class="text-action" type="button" :aria-expanded="expanded" aria-controls="after-options" @click="expanded = !expanded">{{ expanded ? '收起' : '更改' }}</button>
		</div>
		<p v-if="form.mode === 'live'" class="small muted">直播找客只保存客户，不生成回复，也不会自动发送。</p>
		<div v-if="form.ai && !onlySave" v-show="expanded" id="after-options" class="after-options">
			<div class="seg" role="group" aria-label="找到客户后">
				<button v-for="[choice, label] in choices" :key="choice" type="button" :aria-pressed="outcome === choice"
					:disabled="choice === 'send' && !canSend" @click="choose(choice)">{{ label }}</button>
			</div>
			<div v-if="outcome !== 'save'" class="seg" role="group" aria-label="回复渠道">
				<button v-for="[channel, label] in channels" :key="channel" type="button" :aria-pressed="form.channel === channel"
					@click="form.channel = channel">{{ label }}</button>
			</div>
			<template v-if="outcome === 'send'">
				<label v-if="customLimit" class="f">每个作品最多自动发送人数
					<select v-model="form.perVideo" class="input">
						<option v-for="count in 50" :key="count" :value="count">{{ count }} 人</option>
					</select>
				</label>
				<small class="warn-text">{{ customLimit ? '超出每作品上限的回复会保留为草稿。' : '此入口每个作品最多发送给 1 人，其余回复保留为草稿。' }}</small>
			</template>
			<label v-if="outcome !== 'save'" class="f"
				>回复意图
				<textarea
					v-model="form.ai.goal"
					rows="2"
					class="input"
					maxlength="500"
					placeholder="例如：先了解学习基础，再询问想学的方向，不主动报价"
				></textarea>
			</label>
			<details v-if="outcome !== 'save'" class="reply-advanced">
			<summary>回复高级设置</summary>
			<div class="fr">
				<label class="f"
					>希望传达的关键词<input
						v-model="form.ai.keywords"
						class="input"
						placeholder="课程安排，学习方向"
						maxlength="300"
				/></label>
				<label class="f"
					>禁止出现的词<input
						v-model="form.ai.forbidden"
						class="input"
						placeholder="逗号分隔"
						maxlength="300"
				/></label>
			</div>
			<fieldset v-for="(rule, i) in form.ai.rules" :key="i" class="rule">
				<div class="toolbar">
					<b>语义场景 {{ i + 1 }}</b>
					<button
						class="text-action right"
						@click="
							form.ai.rules.splice(i, 1);
							if (!form.ai.rules.length) form.ai.strict = false;
						"
					>
						移除
					</button>
				</div>
				<label class="f"
					>当客户表达<input
						v-model="rule.condition"
						class="input"
						placeholder="例如：想报名或询问开课时间"
						maxlength="300"
						required
				/></label>
				<label v-if="!rule.fixed" class="f"
					>回复方向<input
						v-model="rule.goal"
						class="input"
						placeholder="例如：询问想学线上课还是线下课"
						maxlength="500"
				/></label>
				<label><input v-model="rule.fixed" type="checkbox" /> 使用固定话术，跳过 AI 改写</label>
				<label class="f"
					>{{ rule.fixed ? '固定话术（使用第一条非空短语）' : '参考短语（每行一条）' }}
					<textarea v-model="rule.examples" rows="2" class="input" maxlength="1000"></textarea>
				</label>
			</fieldset>
			<button
				v-if="form.ai.rules.length < 10"
				class="btn"
				@click="form.ai.rules.push({ condition: '', goal: '', examples: '', fixed: false })"
			>
				＋ 添加语义场景
			</button>
			<label v-if="form.ai.rules.length"
				><input v-model="form.ai.strict" type="checkbox" /> 仅回复命中场景的客户，其他目标客户仍保存</label
			>
			</details>
		</div>
	</section>
</template>
<style scoped>
.after { padding: 13px 15px; border: 1px solid var(--line); border-radius: 14px; background: var(--panel); }
.after.sending { border-color: var(--warn); }
.after-line, .after-options { display: flex; gap: 9px; }
.after-line { align-items: center; gap: 10px; }
#after-title { width: 70px; flex: none; color: var(--muted); font-size: 12.5px; }
.after-state { flex: 1; min-width: 0; font-size: 13.5px; }
.sending .after-state { color: var(--warn-text); }
.after-line button { flex: none; }
.after-options { flex-direction: column; margin-top: 12px; }
.after-options .seg { align-self: flex-start; flex-wrap: wrap; }
.after p { margin: 6px 0 0; }
.reply-advanced summary { cursor: pointer; color: var(--accent-text); font-size: 13px; }
.reply-advanced > :not(summary) { margin-top: 10px; }
.rule {
	padding: 14px;
	border: 1px solid var(--border);
	border-radius: 10px;
	background: var(--panel-2);
}
.rule .toolbar {
	margin: 0;
}
</style>
