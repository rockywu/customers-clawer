<script setup lang="ts">
import { watch } from 'vue';
import type { Draft } from './model';
const form = defineModel<Draft>({ required: true });
watch(
	() => [form.value.ai, form.value.mode, form.value.platform, form.value.channel],
	() => {
		if (!form.value.ai || form.value.mode === 'live') form.value.channel = 'manual';
		if (form.value.ai) form.value.ai.send = false;
	},
);
</script>
<template>
	<fieldset v-if="form.ai && form.mode !== 'live'">
		<legend>回复方式</legend>
		<select v-model="form.channel" class="input" aria-label="回复方式">
			<option value="manual">仅筛选客户</option>
			<option value="comment_reply">生成评论回复</option>
			<option value="private_message">生成私信</option>
		</select>
		<template v-if="form.channel !== 'manual'">
			<label class="f"
				>回复意图
				<textarea
					v-model="form.ai.goal"
					rows="2"
					class="input"
					maxlength="500"
					placeholder="例如：先了解学习基础，再询问想学的方向，不主动报价"
				></textarea>
			</label>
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
			<label
				><input v-model="form.ai.send" type="checkbox" /> 本次采集后自动发送{{
					form.channel === 'private_message' ? '私信' : '评论'
				}}，不勾选只生成草稿</label
			>
			<label v-if="form.platform === 'douyin' && form.mode === 'keyword'" class="f">
				每个作品最多自动发送人数
				<select v-model="form.perVideo" class="input">
					<option v-for="n in 50" :key="n" :value="n">{{ n }} 人</option>
				</select>
			</label>
			<small v-if="form.ai.send" class="muted">每个作品最多自动发送给 {{
				form.platform === 'douyin' && form.mode === 'keyword' ? form.perVideo : 1
			}} 人，其余回复保留为草稿。</small>
		</template>
	</fieldset>
</template>
<style scoped>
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
