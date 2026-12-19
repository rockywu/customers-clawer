<script setup lang="ts">
import { computed } from 'vue';
import ProfileEditor from './ProfileEditor.vue';
import Avatar from './Avatar.vue';
import {
	ACCOUNT_STATES,
	MODES,
	PLATFORMS,
	SOURCE_LABELS,
	type Account,
	type Platform,
	type TaskFields,
} from './model';

const props = defineProps<{ sessionId?: string; accounts: Account[]; hint: string }>();
const fields = defineModel<TaskFields>({ required: true });
defineEmits<{ add: [Platform] }>();

const available = computed(() =>
	props.accounts.filter((account) => account.platform === fields.value.platform),
);
const placeholder = computed(() => {
	const { platform, mode } = fields.value;
	if (mode === 'keyword')
		return fields.value.ai ? '选填，留空时 AI 根据目标客户生成搜索词' : '例如：小户型装修';
	if (platform === 'douyin')
		return mode === 'peer' ? 'https://www.douyin.com/user/…' : 'https://live.douyin.com/…';
	return mode === 'peer' ? 'https://www.kuaishou.com/profile/…' : 'https://live.kuaishou.com/u/…';
});
function toggleAI(enabled: boolean) {
	fields.value.ai = enabled
		? { target: '', goal: '', keywords: '', forbidden: '', strict: false, send: false, rules: [] }
		: null;
}
function setPlatform(platform: Platform) {
	if (fields.value.platform === platform) return;
	fields.value.platform = platform;
	fields.value.accounts = [];
	if (fields.value.mode !== 'keyword') fields.value.source = '';
}
function toggleAccount(id: string) {
	const selected = fields.value.accounts;
	fields.value.accounts = selected.includes(id) ? selected.filter((item) => item !== id) : [...selected, id];
}
</script>

<template>
	<fieldset>
		<legend>找客内容</legend>
		<div class="fr">
			<div class="form-group">
				平台
				<div class="seg" role="group" aria-label="平台">
					<button
						v-for="(label, key) in PLATFORMS"
						:key="key"
						type="button"
						:aria-pressed="fields.platform === key"
						@click="setPlatform(key)"
					>
						{{ label }}
					</button>
				</div>
			</div>
			<div class="form-group">
				找客方式
				<div class="seg" role="group" aria-label="找客方式">
					<button
						v-for="(label, key) in MODES"
						:key="key"
						type="button"
						:aria-pressed="fields.mode === key"
						@click="fields.mode = key"
					>
						{{ label.replace('找客', '') }}
					</button>
				</div>
			</div>
		</div>
		<label class="f"
			>{{ SOURCE_LABELS[fields.mode]
			}}<input v-model="fields.source" class="input" :placeholder="placeholder" maxlength="2048"
		/></label>
		<div class="fr">
			<label class="f"
				>评论关键词
				<small>{{ fields.ai ? '选填，辅助判断语义' : '选填，最多 10 个，命中任意一个即保存' }}</small
				><input v-model="fields.words" class="input" placeholder="用逗号分隔，例如：价格，怎么联系"
			/></label>
			<label class="f"
				>每个账号的目标线索数<input
					v-model.number="fields.target"
					class="input"
					type="number"
					min="1"
					max="10000"
					required
			/></label>
		</div>
		<label
			><input
				type="checkbox"
				:checked="!!fields.ai"
				@change="toggleAI(($event.target as HTMLInputElement).checked)"
			/>
			用 AI 筛选目标客户</label
		>
		<label v-if="fields.ai" class="f"
			>目标客户描述
			<textarea
				v-model="fields.ai.target"
				class="input"
				rows="3"
				maxlength="1000"
				required
				placeholder="例如：想报名短视频培训的初学者，排除同行招生"
			></textarea>
			<span class="small"
				>按作品分批分析，只有符合条件的不同客户计入目标。MiniMax
				将处理任务描述、作品文字和评论文本，按调用计费。</span
			>
		</label>
		<ProfileEditor v-if="fields.ai" v-model="fields.ai" :session-id="sessionId" />
		<span class="small muted">保存的客户资料、来源、评论与回复记录会归档到当前账号的服务端。</span>
	</fieldset>
	<fieldset>
		<legend>
			执行账号 <span class="muted small" style="font-weight: 400">已选 {{ fields.accounts.length }} 个</span>
		</legend>
		<div class="chips">
			<button
				v-for="a in available"
				:key="a.id"
				type="button"
				class="chip"
				:disabled="a.state === 'relogin' || !a.verified"
				:title="a.state === 'relogin' || !a.verified ? '请先核验平台账号' : undefined"
				:aria-pressed="fields.accounts.includes(a.id)"
				@click="toggleAccount(a.id)"
			>
				<Avatar v-bind="a" :size="24" />{{ a.name }}
				<span v-if="a.state !== 'ok'" class="tag" :class="ACCOUNT_STATES[a.state][1]">{{
					ACCOUNT_STATES[a.state][0]
				}}</span>
			</button>
			<button type="button" class="chip plain" @click="$emit('add', fields.platform)">＋ 添加账号</button>
		</div>
		<p class="muted small">{{ hint }}</p>
	</fieldset>
</template>
