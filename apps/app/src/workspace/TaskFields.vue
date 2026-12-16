<script setup lang="ts">
import { computed } from 'vue';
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

const props = defineProps<{ accounts: Account[]; hint: string }>();
const fields = defineModel<TaskFields>({ required: true });
defineEmits<{ add: [Platform] }>();

const available = computed(() =>
	props.accounts.filter((account) => account.platform === fields.value.platform),
);
const placeholder = computed(() => {
	const { platform, mode } = fields.value;
	if (mode === 'keyword') return '例如：小户型装修';
	if (platform === 'douyin')
		return mode === 'peer' ? 'https://www.douyin.com/user/…' : 'https://live.douyin.com/…';
	return mode === 'peer' ? 'https://www.kuaishou.com/profile/…' : 'https://live.kuaishou.com/u/…';
});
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
				>评论关键词 <small>选填，最多 10 个，命中任意一个即保存</small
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
