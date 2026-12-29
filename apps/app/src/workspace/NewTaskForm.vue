<script setup lang="ts">
import { computed, onUnmounted, ref, toRaw, watch } from 'vue';
import { workspaceError } from './workspaceError';
import type { CustomerProfile } from '../../runner/profile';
import regions from '../../runner/comment-regions.json';
import Avatar from './Avatar.vue';
import Icon from './Icon.vue';
import { useWorkspace } from './useWorkspace';
import TargetPicker from './TargetPicker.vue';
import ReplyRules from './ReplyRules.vue';
import { ACCOUNT_STATES, MODES, PLATFORMS, modeOptions, SOURCE_LABELS, pickableAccount, taskSourceError, taskSourcePlaceholder, type Account,
	type Draft, type Mode, type Platform, type TaskFields } from './model';
import { profileDimensions, profileLevels, requestProfile, validProfile } from './taskProfile';
import { containsKeyword, normalizeKeyword, trimKeyword } from '../../runner/keyword-text';

const props = defineProps<{
	initial: Draft;
	accounts: Account[];
	cloneId?: number;
	cloneSend?: boolean;
	restoringDraft?: boolean;
	sessionId?: string;
	live: boolean;
	busy: boolean;
	validationError?: string;
	entryPlatform?: Platform;
	entryMode?: Mode;
	scheduleTitle?: string;
}>();
const emit = defineEmits<{ close: []; start: [Draft]; draft: [Draft]; schedule: [Draft]; saveSchedule: [TaskFields]; entry: [[Platform, Mode]] }>();
const { availablePlatforms, data } = useWorkspace();
const baseEntry = { platform: props.initial.platform, mode: props.initial.mode };
const form = ref<Draft>(props.initial);
const commentDays = ref(props.initial.commentDays ?? 7);
const commentRegions = ref(props.initial.commentRegions?.slice() ?? []);
const supportsRegions = computed(() => form.value.platform === 'douyin' && form.value.mode !== 'live');
const ranges = [{days: 1, label: '一天内'}, {days: 3, label: '三天内'}, {days: 7, label: '一周内'}];
const ai = computed(() => form.value.ai);
const chooseEntry = ref(false);
const entryButton = ref<HTMLButtonElement>();
const terms = ref(form.value.searchTerms?.length ? [...form.value.searchTerms] : [form.value.source]);
const manualTerms = ref(false);
const aiTerms = ref<string[]>([]);
const stopWords = computed(() => (data.keywordLibrary?.stop ?? [])
	.filter(word => !word.platform || word.platform === form.value.platform).map(word => normalizeKeyword(word.text)));
const suggestedTerms = computed(() => aiTerms.value.filter(word => !containsKeyword(word, stopWords.value)));
const libraryFilter = ref('');
const library = computed(() => {
	const seen = new Set<string>();
	return (data.keywordLibrary?.search ?? []).filter(({ text, platform }) => {
		if ((platform && platform !== form.value.platform) || containsKeyword(text, stopWords.value)) return false;
		const normalized = normalizeKeyword(text);
		if (seen.has(normalized)) return false;
		seen.add(normalized);
		return true;
	});
});
const filteredLibrary = computed(() => {
	const query = normalizeKeyword(libraryFilter.value);
	return library.value.filter(word => normalizeKeyword(word.text).includes(query));
});
const cleaned = computed(() => terms.value.map(trimKeyword));
const termCount = computed(() => cleaned.value.filter(Boolean).length);
const selectedWords = computed(() => new Set(cleaned.value.map(normalizeKeyword)));
const blockedTerm = computed(() => cleaned.value.find(word => containsKeyword(word, stopWords.value)));
const stopWarning = computed(() => {
	if (!blockedTerm.value) return '';
	const label = Array.from(blockedTerm.value);
	return `搜索词「${label.slice(0, 60).join('')}${label.length > 60 ? '…' : ''}」不能使用，请换一个。`;
});
const touchedSource = ref(false);
const error = ref('');
const link = computed(() => form.value.mode !== 'keyword');
const source = computed(() => link.value ? form.value.source.trim() : cleaned.value[0]);
const sourceLabel = computed(() => SOURCE_LABELS[form.value.mode]);
const sourcePlaceholder = computed(() => taskSourcePlaceholder(form.value.platform, form.value.mode));
const sourceError = computed(() => {
	const { platform, mode } = form.value;
	if (link.value) return taskSourceError(platform, mode, source.value);
	if (stopWarning.value) return stopWarning.value;
	if (cleaned.value.some(word => !word)) return '请填写搜索词或移除空行。';
	if (cleaned.value.some(word => taskSourceError(platform, mode, word) || /\p{Cc}/u.test(word))) return '每行只填写一个搜索词，最多 2048 字。';
	const keys = cleaned.value.map(normalizeKeyword);
	return new Set(keys).size === keys.length ? '' : '搜索词重复，请修改或移除。';
});
function changeTerms(next: string[], manual = true) {
	terms.value = next;
	manualTerms.value = manual;
	touchedSource.value = manual;
	error.value = '';
	if (ai.value.send) {
		ai.value.send = false;
		sendReset.value = true;
	}
}
function updateTerm(index: number, text: string) {
	const next = terms.value.slice();
	next[index] = text;
	changeTerms(next);
}
function pickLibraryWord(text: string) {
	if (termCount.value >= 5 || selectedWords.value.has(normalizeKeyword(text)) || containsKeyword(text, stopWords.value)) return;
	const next = terms.value.slice();
	const empty = cleaned.value.findIndex(word => !word);
	if (empty === -1) next.push(text);
	else next[empty] = text;
	changeTerms(next);
}
function searchFields() {
	return {
		commentDays: form.value.mode === 'live' ? undefined : commentDays.value,
		commentRegions: supportsRegions.value && commentRegions.value.length ? commentRegions.value.slice() : undefined,
		source: source.value,
		searchTerms: link.value ? [] : cleaned.value.slice(),
	};
}
const entryIcons = { keyword: 'search', peer: 'users', live: 'live' } as const;
const entryDescription = { keyword: '搜索作品读评论', peer: '读同行主页作品下的评论', live: '进入直播间读弹幕' };
const accounts = computed(() => props.accounts.filter(account => account.platform === form.value.platform));
const canPick = (account?: Account) => pickableAccount(account) && (!!props.scheduleTitle || account.state === 'ok' || account.state === 'running' || account.state === 'captcha');
const selected = computed(() => props.scheduleTitle ? form.value.accounts : form.value.accounts.filter(id => canPick(accounts.value.find(account => account.id === id))));
function accountDescription(account: Account) {
	if (account.policy?.paused) return '该账号已被管理员停用';
	if (account.state === 'running') return '运行中 · 请等当前任务结束后再手动启动';
	if (account.state !== 'ok') return ACCOUNT_STATES[account.state][0];
	const handle = account.handle?.trim();
	if (handle) return handle.startsWith('@') ? handle : `@${handle}`;
	return account.remark?.trim() || ACCOUNT_STATES[account.state][0];
}
function stepTarget(amount: number) {
	const value = Number(form.value.target);
	form.value.target = Math.min(10000, Math.max(1, Math.round(Number.isFinite(value) ? value + amount : 1)));
}

function switchEntry(platform: Platform, mode: Mode) {
	chooseEntry.value = false;
	if (platform === 'xhs') mode = 'peer';
	if (platform === form.value.platform && mode === form.value.mode) return;
	if (platform !== form.value.platform) {
		const first = !props.scheduleTitle && props.accounts.find(account => account.platform === platform && account.state === 'ok' && pickableAccount(account));
		form.value.accounts = first ? [first.id] : [];
	}
	form.value.perVideo = 1;
	form.value.platform = platform;
	form.value.mode = mode;
	form.value.source = '';
	libraryFilter.value = '';
	changeTerms([''], false);
	resetPreview();
	queuePreview();
}
function chooseTaskEntry(platform: Platform, mode: Mode) {
	switchEntry(platform, mode);
	entryButton.value?.focus();
	if (props.entryPlatform !== platform || props.entryMode !== mode) emit('entry', [platform, mode]);
}
watch([() => props.entryPlatform, () => props.entryMode], ([platform, mode]) => {
	switchEntry(platform ?? baseEntry.platform, mode ?? baseEntry.mode);
});
function toggleAccount(id: string) {
	if (selected.value.includes(id)) form.value.accounts = selected.value.filter(item => item !== id);
	else if (canPick(accounts.value.find(account => account.id === id))) form.value.accounts = [...selected.value, id];
}
const suggestion = ref<Awaited<ReturnType<typeof requestProfile>>>();
const standard = computed(() => suggestion.value?.profile ?? ai.value.profile);
const edit = ref<CustomerProfile>();
const custom = ref(false);
const raw = ref(!!ai.value.target.trim() && !ai.value.profile);
const previewError = ref('');
const scanning = ref(false);
const voided = ref(false);
const composing = ref(false);
const descriptionError = computed(() => !ai.value.target.trim() ? '请填写你想找的客户。' :
	ai.value.target.includes('\0') || [...ai.value.target].length > 1000 ? '客户描述最多 1000 字。' : '');
const level = computed(() => profileLevels.find(([score]) => score === standard.value?.minimum)?.[1] ?? '自定义');
let revision = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
function queuePreview() {
	clearTimeout(timer);
	if (!link.value && !descriptionError.value && !composing.value) timer = setTimeout(() => void analyze(), 1000);
}
function resetPreview() {
	clearTimeout(timer);
	aiTerms.value = [];
	voided.value ||= !!(standard.value || scanning.value || raw.value);
	delete ai.value.profile;
	suggestion.value = undefined;
	edit.value = undefined;
	raw.value = false;
	previewError.value = '';
	scanning.value = false;
	revision++;
}
watch(() => ai.value.target, () => {
	resetPreview();
	if (!link.value && !manualTerms.value) changeTerms([''], false);
	queuePreview();
}, { flush: 'sync' });
onUnmounted(() => { clearTimeout(timer); revision++; });

async function analyze(force = false) {
	clearTimeout(timer);
	if (composing.value || scanning.value || edit.value || (!force && (previewError.value ||
		((standard.value || raw.value) && (link.value || termCount.value))))) return;
	const sessionId = props.sessionId;
	if (descriptionError.value || !sessionId) {
		if (force) error.value = descriptionError.value || '请先登录桌面客户端，再整理筛选标准。';
		return;
	}
	const request = ++revision;
	const current = () => revision === request && sessionId === props.sessionId;
	if (force && ai.value.send) {
		ai.value.send = false;
		sendReset.value = true;
	}
	previewError.value = '';
	scanning.value = true;
	try {
		const result = await requestProfile(sessionId, ai.value.target.trim(), current, link.value ? undefined : form.value.platform);
		if (!result || !current()) return;
		if (!link.value && result.searchTerms?.length) {
			aiTerms.value = result.searchTerms;
			if (!manualTerms.value && suggestedTerms.value.length) changeTerms([...suggestedTerms.value], false);
		}
		if (force || (!standard.value && !raw.value)) {
			suggestion.value = result;
			raw.value = false;
		}
		voided.value = false;
	} catch (reason) {
		if (current()) previewError.value = workspaceError(reason, 'profile');
	} finally {
		if (current()) scanning.value = false;
	}
}
function startEdit() {
	if (!standard.value) return;
	edit.value = { ...standard.value };
	custom.value = !profileLevels.some(([score]) => score === edit.value?.minimum);
	ai.value.send = false;
}
function finishEdit() {
	if (!edit.value || !validProfile(edit.value)) return;
	suggestion.value = { ...suggestion.value, profile: { ...edit.value }, missing: suggestion.value?.missing ?? [], advice: suggestion.value?.advice ?? '' };
	edit.value = undefined;
}
function useRaw() {
	delete ai.value.profile;
	suggestion.value = undefined;
	previewError.value = '';
	raw.value = true;
	ai.value.send = false;
}

const sendReset = ref(false);
watch([() => form.value.platform, () => form.value.mode, () => form.value.channel, () => form.value.source, commentDays, commentRegions,
	() => selected.value.join(','), () => ai.value.target], () => {
	if (ai.value.send) {
		ai.value.send = false;
		sendReset.value = true;
	}
	if (form.value.mode === 'live') form.value.channel = 'manual';
}, { flush: 'sync' });
watch(() => ai.value.send, sending => { if (sending) sendReset.value = false; });
watch([() => form.value.source, () => form.value.target, () => selected.value.join(','), () => ai.value.target], () => { error.value = ''; });
switchEntry(props.entryPlatform ?? baseEntry.platform, props.entryMode ?? baseEntry.mode);
if (!termCount.value) queuePreview();

const sending = computed(() => !edit.value && form.value.mode !== 'live' && form.value.channel !== 'manual' && ai.value.send);
const replySummary = computed(() => form.value.mode === 'live' || form.value.channel === 'manual' ? '只保存客户' :
	ai.value.send ? '自动发送' : '生成草稿，不发送');
const sendLabel = computed(() => sending.value ? (form.value.channel === 'private_message' ? '，自动发私信' : '，自动回复评论') : '');
const needsPreview = computed(() => !standard.value && !raw.value);
const primaryLabel = computed(() => {
	if (scanning.value) return '正在整理筛选标准…';
	if (needsPreview.value) return '查看筛选标准';
	if (raw.value && !standard.value) return `按原描述开始获客${sendLabel.value}`;
	return sending.value ? `确认标准并开始获客${sendLabel.value}` : '确认筛选标准并开始获客';
});
const unconfirmed = computed(() => !!suggestion.value);
const scheduleLabel = computed(() => scanning.value ? '正在整理筛选标准…' : needsPreview.value || unconfirmed.value ? '确认筛选标准' : '保存定时任务');

async function confirmOrSaveSchedule() {
	if (props.busy || edit.value || scanning.value || composing.value) return;
	if (!link.value && stopWarning.value) return;
	if (needsPreview.value) {
		await analyze(true);
		return;
	}
	if (unconfirmed.value && suggestion.value) {
		const profile = suggestion.value.profile;
		if (!validProfile(profile)) { error.value = '请检查筛选标准。'; return; }
		ai.value.profile = { ...profile, industry: profile.industry.trim(), description: profile.description.trim() };
		suggestion.value = undefined;
		return;
	}
	touchedSource.value = true;
	if (sourceError.value) { error.value = sourceError.value; return; }
	if (descriptionError.value) { error.value = descriptionError.value; return; }
	if (!Number.isInteger(form.value.target) || form.value.target < 1 || form.value.target > 10000) {
		error.value = '每个账号的目标线索数应为 1 到 10000。';
		return;
	}
	const { platform, mode, target, accounts } = form.value;
	emit('saveSchedule', { platform, mode, target, accounts: [...accounts], ...searchFields(), ai: form.value.ai });
}

function submit(kind: 'start' | 'draft' | 'schedule') {
	if (props.busy || edit.value || scanning.value || composing.value) return;
	if (!link.value && stopWarning.value) return;
	if ((kind === 'start' || !link.value) && needsPreview.value) {
		void analyze(true);
		return;
	}
	if (kind === 'start' && !props.live) return;
	touchedSource.value = true;
	if (sourceError.value) return;
	if (descriptionError.value) { error.value = descriptionError.value; return; }
	if (!Number.isInteger(form.value.target) || form.value.target < 1 || form.value.target > 10000) {
		error.value = '每个账号的目标线索数应为 1 到 10000。';
		return;
	}
	if (kind === 'start' && (!selected.value.length || selected.value.length > 40)) {
		error.value = '请选择 1 到 40 个已核验的执行账号。';
		return;
	}
	const snapshot = structuredClone(toRaw(form.value));
	Object.assign(snapshot, searchFields());
	snapshot.accounts = [...selected.value];
	if (snapshot.mode === 'live' || kind === 'schedule') snapshot.channel = 'manual';
	if (snapshot.channel === 'manual') snapshot.perVideo = 1;
	if (standard.value) {
		if (!validProfile(standard.value)) { error.value = '请检查筛选标准。'; return; }
		snapshot.ai.profile = { ...standard.value, industry: standard.value.industry.trim(), description: standard.value.description.trim() };
	}
	snapshot.ai.send = kind === 'start' && sending.value;
	if (snapshot.channel === 'manual') Object.assign(snapshot.ai, { goal: '', keywords: '', forbidden: '', strict: false, rules: [] });
	if (kind === 'start') emit('start', snapshot);
	else if (kind === 'draft') emit('draft', snapshot);
	else emit('schedule', snapshot);
}
</script>

<template>
	<header class="nt-head" :class="{ 'schedule-head': scheduleTitle }">
		<div class="nt-title">
			<div class="nt-eyebrow">{{ scheduleTitle ? 'SCHEDULE' : `NEW MISSION · ${form.platform.toUpperCase()} · ${form.mode.toUpperCase()}` }}</div>
			<h2 id="dialog-title">{{ scheduleTitle || (cloneId ? `克隆任务 #${cloneId}` : restoringDraft ? '继续编辑任务草稿' : '新建获客任务') }}</h2>
			<p class="small muted" v-if="!scheduleTitle && cloneId">按原配置新建独立任务，进度从零开始。{{ cloneSend ? '自动发送需重新开启。' : '' }}</p>
			<p class="small muted" v-else-if="!scheduleTitle">{{ entryDescription[form.mode] }}。先说清楚想找谁，确认筛选标准后开始。默认只保存客户，不发送消息。</p>
		</div>
		<div v-if="!scheduleTitle" class="nt-entry">
			<Icon :name="entryIcons[form.mode]" :size="15" />
			<span>{{ PLATFORMS[form.platform] }} · {{ MODES[form.mode] }}</span>
			<button ref="entryButton" class="text-action" type="button" :aria-expanded="chooseEntry" aria-controls="nt-entries" @click="chooseEntry = !chooseEntry">切换</button>
		</div>
		<slot name="header" />
		<button class="x" aria-label="关闭" @mousedown.prevent @click="$emit('close')"><Icon name="x" :size="18" /></button>
	</header>
	<div v-show="chooseEntry" id="nt-entries" class="nt-entries" role="group" aria-label="选择找客入口">
		<template v-for="(platformName, platform) in availablePlatforms" :key="platform">
			<button v-for="(modeName, mode) in modeOptions(platform)" :key="mode" class="btn sm" type="button"
				:aria-pressed="form.platform === platform && form.mode === mode" @click="chooseTaskEntry(platform, mode)">{{ platformName }} · {{ modeName }}</button>
		</template>
	</div>
	<div class="nt-body" :class="{ 'schedule-body': scheduleTitle }">
		<slot name="name" />
		<div class="nt-left">
			<div v-if="scheduleTitle" class="nt-section schedule-entry">
				<div class="nt-field-head"><strong class="icon-label"><Icon name="radar" :size="15" />找客内容</strong></div>
				<div class="schedule-entry-groups">
					<div class="form-group">平台
						<div class="seg" role="group" aria-label="平台">
							<button v-for="(name, platform) in availablePlatforms" :key="platform" :aria-pressed="form.platform === platform" @click="switchEntry(platform, form.mode)">{{ name }}</button>
						</div>
					</div>
					<div class="form-group">找客方式
						<div class="seg" role="group" aria-label="找客方式">
							<button v-for="(name, mode) in modeOptions(form.platform)" :key="mode" :aria-pressed="form.mode === mode" @click="switchEntry(form.platform, mode)"><Icon :name="entryIcons[mode]" :size="13" /> {{ name }}</button>
						</div>
					</div>
				</div>
			</div>
			<section v-if="link" class="nt-section nt-source">
				<label class="f" for="nt-source">{{ sourceLabel }} <span class="tag warn" aria-hidden="true">必填</span></label>
				<input id="nt-source" v-model="form.source" class="input" :placeholder="sourcePlaceholder" maxlength="2048" required
					:aria-invalid="!!sourceError && (touchedSource || !!source)" aria-describedby="nt-source-hint" @blur="touchedSource = true" />
				<p id="nt-source-hint" class="small" :class="sourceError ? 'warn-text' : 'muted'" :role="sourceError && touchedSource ? 'alert' : undefined">
					{{ sourceError || `已填写${PLATFORMS[form.platform]}${sourceLabel}。` }}
				</p>
				<TargetPicker v-if="live && form.platform === 'douyin' && form.mode !== 'keyword'"
					:key="form.mode + selected.join(',')" :mode="form.mode" :source="form.source"
					:account="selected.length === 1 ? accounts.find(a => a.id === selected[0]) : undefined"
					@pick="form.source = $event; touchedSource = true" />
			</section>
			<div class="nt-field-head">
				<label for="nt-target">你想找什么样的客户？</label>
			</div>
			<div class="nt-ask">
				<textarea id="nt-target" required v-model="ai.target" maxlength="1000" aria-describedby="nt-ai-hint" :rows="scheduleTitle ? 3 : 4"
					placeholder="例如：想找准备装修、在问设计师或整装报价的人，排除同行。"
					@compositionstart="composing = true" @compositionend="composing = false; queuePreview()" @blur="analyze()"></textarea>
				<span class="small muted" aria-hidden="true">{{ ai.target.length }} / 1000</span>
			</div>
			<p id="nt-ai-hint" class="nt-ai-hint small muted"><Icon name="spark" :size="13" /><span>输入完成后自动整理{{ link ? '' : '搜索词和' }}筛选标准。MiniMax 按次计费，{{ link ? '' : '旧版服务可能分多次提取搜索词，' }}会处理任务描述、作品文字和评论文本。</span></p>
			<div v-if="scanning" class="nt-scanner" role="status">
				<strong>正在整理筛选标准…</strong>
				<p class="small muted">整理完成后请核对行业、门槛和筛选描述，不会自动开始获客。</p>
			</div>
			<div v-else-if="previewError" class="nt-message nt-failed" role="status">
				<strong>未能整理筛选标准，原话已保留</strong>
				<p class="small">{{ previewError }}</p>
				<button class="btn sm" type="button" @click="analyze(true)">重试</button>
				<button class="btn sm" type="button" @click="useRaw">按原描述筛选</button>
			</div>
			<section v-if="!scanning && standard" class="nt-standard" aria-label="筛选标准">
				<div class="nt-field-head">
					<strong>{{ edit ? '修改筛选标准' : '请核对筛选标准' }}</strong>
					<span v-if="suggestion && !edit" class="tag accent">待确认</span>
					<span v-else-if="scheduleTitle && !edit" class="tag ok">已确认</span>
					<button v-if="!edit" class="text-action" type="button" @click="startEdit">修改</button>
				</div>
				<template v-if="edit">
					<label class="nt-row"><span>行业</span><input v-model="edit.industry" class="input" maxlength="60" /></label>
					<div class="nt-row"><span>门槛</span><div class="nt-threshold">
						<div class="seg" role="group" aria-label="筛选门槛">
							<button v-for="[score, name] of profileLevels" :key="score" type="button" :aria-pressed="!custom && edit.minimum === score"
								@click="custom = false; edit.minimum = score">{{ name }} {{ score }}</button>
							<button type="button" :aria-pressed="custom" @click="custom = true">自定义</button>
						</div>
						<input v-if="custom" v-model.number="edit.minimum" class="input nt-minimum" aria-label="自定义最低匹配分" type="number" min="1" max="100" />
					</div></div>
					<label class="nt-row"><span>想找 / 排除</span><textarea v-model="edit.description" class="input" rows="4" maxlength="1000" /></label>
					<div class="nt-row nt-edit-actions">
						<span class="small muted">修改不会重新调用模型。</span>
						<button class="btn sm" type="button" @click="edit = undefined">取消</button>
						<button class="btn primary sm" type="button" :disabled="!validProfile(edit)" @click="finishEdit">完成</button>
					</div>
				</template>
				<template v-else>
					<div class="nt-row"><span>行业</span><b>{{ standard.industry }}</b></div>
					<div class="nt-row"><span>门槛</span><div class="nt-threshold">
						<b>{{ level }} · 最低 {{ standard.minimum }} 分</b><meter min="0" max="100" :value="standard.minimum" aria-label="最低匹配分" />
					</div></div>
					<div class="nt-row"><span>想找 / 排除</span><p>{{ standard.description }}</p></div>
					<details>
						<summary>查看建议和评分说明</summary>
						<p class="small muted">原描述清晰度 {{ standard.clarity }} / 100。业务对象 30 分 · 本人项目 30 分 · 行动 40 分。</p>
						<p v-if="suggestion?.missing.length" class="small muted">待补充：{{ suggestion.missing.map(key => profileDimensions[key]).join('、') }}</p>
						<p v-if="suggestion?.advice" class="small muted">{{ suggestion.advice }}</p>
						<div class="nt-standard-actions">
							<button class="text-action" type="button" :disabled="!sessionId" @click="analyze(true)">重新整理</button>
							<button class="text-action" type="button" @click="useRaw">按原描述筛选</button>
						</div>
					</details>
				</template>
			</section>
			<div v-else-if="!scanning && !previewError && raw" class="nt-message">
				<p>按原描述筛选，不使用整理后的画像或最低分。</p>
				<button class="text-action" type="button" :disabled="!sessionId" @click="analyze(true)">整理筛选标准</button>
			</div>
			<div v-else-if="!scanning && !previewError" class="nt-message" :class="{ 'nt-voided': voided }" role="status">
				{{ voided ? '原话已修改，旧的筛选标准已作废。输入完成后会重新整理。' : '写下你想找的客户，这里会整理出筛选标准，供你核对。' }}
			</div>
			<label v-if="scheduleTitle" class="f schedule-count" for="schedule-target-count">每个账号的目标线索数
				<input id="schedule-target-count" v-model.number="form.target" class="input" type="number" min="1" max="10000" required />
			</label>
			<p class="small muted nt-archive">{{ scheduleTitle ? '定时任务只保存客户，不会自动发送消息。' : '保存的客户资料、来源、评论与回复记录会归档到当前账号的服务端。' }}</p>
		</div>
		<div class="nt-right">
			<section class="nt-section" aria-labelledby="nt-accounts">
				<div class="nt-field-head nt-account-head">
					<strong id="nt-accounts">执行账号</strong><span class="small muted">{{ scheduleTitle ? `已选 ${selected.length} 个` : `${PLATFORMS[form.platform]} · 只能选已核验的账号` }}</span>
					<a class="text-action" :href="`#/accounts?add=1&pf=${form.platform}`">＋ 添加账号</a>
				</div>
				<div class="nt-account-grid">
					<button v-for="account in accounts" :key="account.id" type="button" class="nt-account-card" role="checkbox"
						:disabled="!canPick(account) && !selected.includes(account.id)" :aria-checked="selected.includes(account.id)" @click="toggleAccount(account.id)">
						<Avatar v-bind="account" :size="32" />
						<span class="nt-account-info"><span :title="account.name">{{ account.name }}</span><small :title="accountDescription(account)">{{ accountDescription(account) }}</small></span>
						<span class="nt-account-check" aria-hidden="true"><Icon v-if="selected.includes(account.id)" name="check" :size="13" /></span>
					</button>
					<p v-if="!accounts.length" class="small muted">还没有{{ PLATFORMS[form.platform] }}账号</p>
				</div>
				<div v-if="!scheduleTitle" class="nt-count">
					<label for="nt-target-count">每个账号找</label>
					<div class="nt-stepper">
						<button type="button" aria-label="减少人数" :disabled="form.target <= 1" @click="stepTarget(-10)">−</button>
						<input id="nt-target-count" v-model.number="form.target" aria-label="每个账号的目标线索数" type="number" min="1" max="10000" required />
						<button type="button" aria-label="增加人数" :disabled="form.target >= 10000" @click="stepTarget(10)">+</button>
					</div>
					<span>人</span>
				</div>
				<p v-if="scheduleTitle" class="small muted">到点后每个账号各启动一条任务。账号忙、登录失效或达到每日上限时，按下方规则处理。</p>
				<p v-else class="nt-count-summary small" :class="selected.length ? '' : 'warn-text'">
					<Icon name="users" :size="13" />
					<span>{{ selected.length > 1 ? `${selected.length} 个账号，各找 ${form.target} 人，分别执行` : selected.length ? `1 个账号，找 ${form.target} 人` : '请选择已核验的执行账号。' }}</span>
				</p>
			</section>
			<section v-if="form.mode !== 'live'" class="nt-section" aria-labelledby="nt-range">
				<div class="nt-field-head">
					<strong id="nt-range">评论时间</strong>
					<span class="muted small">最近 {{ commentDays * 24 }} 小时</span>
				</div>
				<div class="seg nt-range" role="group" aria-labelledby="nt-range">
					<button v-for="{ days, label } in ranges" :key="days" type="button" :aria-pressed="commentDays === days"
						@click="commentDays = days">{{ label }}</button>
				</div>
				<details v-if="supportsRegions" class="nt-regions">
					<summary>
						<strong>所在区域</strong>
						<span :class="commentRegions.length ? 'nt-picked' : 'muted'">{{ commentRegions.join('、') || '不限地区' }}</span>
					</summary>
					<p class="small muted" id="nt-region-hint">按抖音评论显示的省份或地区筛选，可多选。选定后会跳过区域不明的评论。</p>
					<div class="nt-region-grid" role="group" aria-label="选择所在区域" aria-describedby="nt-region-hint">
						<button type="button" :aria-pressed="!commentRegions.length" @click="commentRegions = []">不限</button>
						<button v-for="region in regions" :key="region" type="button" :aria-pressed="commentRegions.includes(region)"
							@click="commentRegions = commentRegions.includes(region) ? commentRegions.filter(r => r !== region) : [...commentRegions, region]">{{ region }}</button>
					</div>
				</details>
			</section>
			<section v-if="!link" class="nt-section nt-search" aria-label="搜索词">
				<div class="nt-field-head">
					<strong class="icon-label"><Icon name="search" :size="15" />搜索词</strong>
					<span v-if="termCount" class="tag accent">{{ termCount }} 个</span>
					<button type="button" class="text-action" :disabled="terms.length >= 5 || !termCount" @click="changeTerms([...terms, ''])">＋ 添加</button>
				</div>
				<div v-for="(word, index) in terms" :key="index" class="nt-term">
					<span class="small muted">{{ index + 1 }}</span>
					<input class="input" :value="word" :aria-label="'搜索词 ' + (index + 1)" maxlength="2048"
						:placeholder="scanning ? 'AI 正在提取搜索词…' : '根据客户描述自动填入，也可手填'"
						@input="updateTerm(index, ($event.target as HTMLInputElement).value)" />
					<button v-if="terms.length > 1" type="button" class="text-action" :aria-label="'移除搜索词 ' + (index + 1)"
						@click="changeTerms(terms.filter((_, i) => i !== index))">移除</button>
				</div>
				<p v-if="sourceError && (touchedSource || stopWarning)" class="small warn-text" role="alert">{{ sourceError }}</p>
				<details v-if="library.length" class="nt-keyword-library">
					<summary class="small">从搜索词库选择 <span class="muted">· {{ library.length }} 个</span></summary>
					<input v-model="libraryFilter" class="input" aria-label="筛选词库" placeholder="筛选词库" />
					<div class="nt-library-words">
						<button v-for="word in filteredLibrary.slice(0, 30)" :key="word.text" class="btn sm" type="button"
							:disabled="termCount >= 5 || selectedWords.has(normalizeKeyword(word.text))" @click="pickLibraryWord(word.text)">{{ word.text }}</button>
					</div>
					<p v-if="!filteredLibrary.length" class="small muted">没有匹配的搜索词。</p>
					<p v-else-if="filteredLibrary.length > 30" class="small muted">仅显示前 30 个，可继续筛选。</p>
				</details>
				<p v-if="scanning" class="small muted" role="status">正在分析{{ PLATFORMS[form.platform] }}搜索词…</p>
				<p v-else-if="aiTerms.length && !suggestedTerms.length" class="small warn-text" role="status">AI 建议的搜索词都不能使用，请手动填写其他搜索词。</p>
				<p v-else-if="suggestedTerms.length && manualTerms" class="small muted">AI 建议 · {{ suggestedTerms.join('、') }}
					<button class="text-action" type="button" @click="changeTerms([...suggestedTerms], false)">采用建议</button>
				</p>
				<p v-else-if="!termCount && (previewError || raw || standard)" class="small muted">
					请手动填写搜索词，或<button type="button" class="text-action" :disabled="!!edit" @click="analyze(true)">重新分析</button>
				</p>
				<p v-else-if="termCount && !manualTerms && suggestedTerms.length" class="small muted" role="status">AI 已填入，可直接修改。</p>
				<p v-if="termCount > 1" class="small muted">首轮按填写顺序搜索，后续按获客和筛选结果调整顺序，保留全部搜索词。每个账号共找 {{ form.target }} 人。同一任务跳过已处理的视频，跨词按客户去重，达标即停。</p>
			</section>
			<ReplyRules v-if="!scheduleTitle" v-model="form" :can-send="!!selected.length && form.platform !== 'xhs'" />
			<p v-if="!scheduleTitle && sendReset && form.mode !== 'live'" class="small warn-text" role="status">自动发送已取消，需要时请重新开启。</p>
		</div>
		<slot name="rules" :selected="selected" />
	</div>
	<div v-if="error || validationError" class="nt-submit-error bad-text small" role="status">{{ error || validationError }}</div>
	<slot name="feedback" />
	<footer v-if="scheduleTitle" class="nt-footer schedule-footer">
		<slot name="actions" />
		<button class="btn sm" @mousedown.prevent @click="$emit('close')">取消</button>
		<button class="btn sm primary" :disabled="busy || !!edit || scanning || composing" @mousedown.prevent @click="confirmOrSaveSchedule">{{ scheduleLabel }}</button>
	</footer>
	<footer v-else class="nt-footer">
		<ul class="nt-footer-summary" role="list" aria-label="任务摘要">
			<li class="tag">{{ PLATFORMS[form.platform] }} · {{ MODES[form.mode] }}</li>
			<li class="tag">{{ scanning ? '正在整理筛选标准' : needsPreview ? 'AI 筛选 · 待确认标准' : raw ? '按原描述筛选' : `AI 筛选 · ${level} ${standard?.minimum} 分` }}</li>
			<li class="tag">{{ selected.length }} 个账号 × {{ form.target }} 人</li>
			<li class="tag" :class="{ warn: replySummary === '自动发送' }">{{ replySummary }}</li>
		</ul>
		<button class="btn" :disabled="busy || !!edit || scanning" @mousedown.prevent @click="submit('draft')">{{ unconfirmed ? '确认并保存草稿' : '保存草稿' }}</button>
		<button class="btn" :disabled="busy || !!edit || scanning" @mousedown.prevent @click="submit('schedule')">{{ unconfirmed ? '确认并转为定时' : '改为定时执行' }}</button>
		<button class="btn primary" :class="{ 'nt-send': sending && !needsPreview }"
			:disabled="busy || !!edit || scanning || composing || (!needsPreview && (!live || !selected.length))"
			@mousedown.prevent @click="submit('start')"><Icon name="spark" :size="16" />{{ primaryLabel }}</button>
	</footer>
</template>

<style scoped>
.nt-head, .nt-footer { display: flex; align-items: center; gap: 12px; padding: 18px 26px; }
.nt-head { gap: 16px; padding-top: 22px; border-bottom: 1px solid var(--line); }
.nt-title { flex: 1; }
.nt-eyebrow { color: var(--muted); font: 10.5px var(--mono); letter-spacing: .18em; margin-bottom: 4px; }
.nt-title h2 { font-size: 20px; }
.nt-title p, .nt-section p { margin: 4px 0 0; }
.nt-entry { display: flex; align-items: center; gap: 8px; padding: 7px 11px; border: 1px solid var(--line-2); border-radius: 10px; background: var(--field); font-size: 13px; font-weight: 600; }
.nt-entry svg { flex: none; }
.nt-entry button { border-left: 1px solid var(--line-2); padding-left: 10px; }
.nt-entries { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; padding: 12px 26px; border-bottom: 1px solid var(--line); }
.nt-entries button[aria-pressed="true"] { color: var(--accent-text); background: var(--accent-soft); }
.nt-body { min-height: 0; overflow: auto; display: grid; grid-template-columns: minmax(0, 1.35fr) minmax(0, 1fr); }
.nt-left, .nt-right { min-width: 0; padding: 22px 26px; }
.nt-right { display: flex; flex-direction: column; gap: 16px; border-left: 1px solid var(--line); background: linear-gradient(180deg, rgba(var(--accent-rgb), .025), transparent); }
.nt-section { padding: 13px 15px; border: 1px solid var(--line); border-radius: 14px; background: var(--panel); }
.nt-source { margin-bottom: 18px; }
.nt-source label { display: flex; flex-direction: row; align-items: center; }
.nt-field-head { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-bottom: 8px; }
.nt-field-head > button { margin-left: auto; }
.nt-left > .nt-field-head > :first-child { font-weight: 650; font-size: 16px; }
.nt-ask { position: relative; padding: 1px; margin-top: 8px; border-radius: 16px; background: var(--line-2); }
.nt-ask:focus-within { background: var(--grad); box-shadow: 0 0 24px rgba(var(--accent-rgb), .14); }
.nt-ask textarea { display: block; width: 100%; min-height: 112px; padding: 14px 16px 27px; border: 0; outline: none; border-radius: 15px; color: var(--text); background: var(--panel-solid); resize: vertical; font: inherit; font-size: 15px; line-height: 1.65; }
.nt-ask > span { position: absolute; right: 20px; bottom: 7px; pointer-events: none; }
.nt-ai-hint { display: flex; align-items: start; gap: 6px; margin: 8px 0 18px; }
.nt-ai-hint svg { color: var(--accent-text); flex: none; margin-top: 2px; }
.nt-message, .nt-scanner { border: 1px dashed var(--line-2); border-radius: 16px; padding: 20px; min-height: 88px; color: var(--muted); }
.nt-message p { margin-top: 0; }
.nt-message button + button { margin-left: 8px; }
.nt-voided { color: var(--warn-text); border-color: var(--warn); }
.nt-failed { color: var(--bad); border-color: var(--bad); background: var(--bad-soft); }
.nt-failed + .nt-standard { margin-top: 10px; }
.nt-scanner, .nt-standard { border: 1px solid rgba(var(--accent-rgb), .35); border-radius: 16px; background: linear-gradient(160deg, var(--accent-soft), transparent 55%), var(--field); }
.nt-scanner { position: relative; overflow: hidden; min-height: 155px; color: var(--accent-text); }
.nt-scanner::before { content: ''; position: absolute; left: 0; right: 0; top: -52px; height: 52px; background: linear-gradient(transparent, var(--accent-soft), transparent); animation: nt-scan 1.6s linear infinite; }
@keyframes nt-scan { to { top: 100%; } }
@media (prefers-reduced-motion: reduce) { .nt-scanner::before { animation: none; } }
.nt-standard > .nt-field-head { padding: 12px 16px 0; }
.nt-row { display: grid; grid-template-columns: 74px minmax(0, 1fr); gap: 10px; align-items: start; border-top: 1px solid var(--line); padding: 10px 16px; }
.nt-row > span { color: var(--muted); font-size: 12px; }
.nt-row p, details p { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
.nt-threshold, .nt-edit-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
.nt-threshold .seg { flex-wrap: wrap; }
.nt-threshold meter { flex: 1; min-width: 80px; height: 12px; accent-color: var(--accent); }
.nt-threshold meter::-webkit-meter-optimum-value { background: var(--grad); }
.nt-threshold .nt-minimum { width: 76px; }
.nt-edit-actions span { margin-right: auto; }
.nt-standard details { padding: 10px 16px; border-top: 1px solid var(--line); }
.nt-standard details p { padding-top: 6px; }
.nt-standard summary { cursor: pointer; color: var(--accent-text); font-size: 13px; }
.nt-standard-actions { display: flex; gap: 12px; margin-top: 8px; }
.nt-archive { margin: 12px 0 0; }
.nt-account-head { column-gap: 8px; }
.nt-account-head strong, .nt-account-head a { white-space: nowrap; }
.nt-account-head a { margin-left: auto; font-size: 12px; text-decoration: none; }
.nt-account-head a:hover { text-decoration: underline; }
.nt-account-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
.nt-account-card { display: flex; align-items: center; gap: 8px; min-width: 0; padding: 8px 9px; border: 1px solid var(--line); border-radius: 11px; text-align: left; color: var(--text); background: var(--field); }
.nt-account-card > .avatar { flex: none; }
.nt-account-card:disabled { opacity: .55; cursor: not-allowed; }
.nt-account-card:not(:disabled):hover, .nt-account-card[aria-checked='true'] { border-color: rgba(var(--accent-rgb), .6); }
.nt-account-card[aria-checked='true'] { box-shadow: 0 0 0 3px var(--accent-soft); }
.nt-account-info { flex: 1; min-width: 0; font-size: 13px; }
.nt-account-info > * { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.nt-account-info small { color: var(--muted); font-size: 11.5px; }
.nt-account-check { display: grid; place-items: center; width: 18px; height: 18px; flex: none; border: 1px solid var(--line-2); border-radius: 6px; color: var(--on-accent); }
.nt-account-card[aria-checked='true'] .nt-account-check { background: var(--accent); border-color: var(--accent); }
.nt-range { display: flex; }
.nt-range button { flex: 1; }
.nt-regions { margin-top: 12px; padding-top: 10px; border-top: 1px solid var(--line); }
.nt-regions summary { display: flex; align-items: center; gap: 8px; cursor: pointer; list-style: none; }
.nt-regions summary::-webkit-details-marker { display: none; }
.nt-regions summary strong { white-space: nowrap; }
.nt-regions summary span { margin-left: auto; text-align: right; font-size: 13px; overflow-wrap: anywhere; }
.nt-regions summary::after { content: ''; width: 6px; height: 6px; flex: none; border: solid var(--muted); border-width: 0 1.5px 1.5px 0; transform: rotate(45deg); margin: 0 4px 3px 2px; }
.nt-regions[open] summary::after { transform: rotate(225deg); margin-bottom: -3px; }
.nt-picked { color: var(--accent-text); }
.nt-region-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(50px, 1fr)); gap: 5px; margin-top: 10px; }
.nt-region-grid button { min-height: 30px; padding: 3px; border-radius: 7px; border: 1px solid var(--line); background: var(--field); color: var(--text); font-size: 13px; }
.nt-region-grid button:hover { border-color: var(--accent); }
.nt-region-grid button[aria-pressed="true"] { border-color: var(--accent); background: var(--accent-soft); color: var(--accent-text); font-weight: 650; }
.nt-count { display: flex; align-items: center; gap: 10px; margin-top: 12px; font-size: 13px; }
.nt-stepper { display: inline-flex; align-items: center; border: 1px solid var(--line-2); border-radius: 10px; background: var(--field); }
.nt-stepper button { width: 32px; height: 34px; border: 0; border-radius: 9px; background: none; color: var(--muted); font-size: 16px; }
.nt-stepper button:not(:disabled):hover { color: var(--accent-text); }
.nt-stepper input { width: 64px; height: 34px; padding: 0 3px; border: 0; text-align: center; color: var(--text); background: none; font: 600 14px var(--mono); appearance: textfield; }
.nt-stepper input::-webkit-inner-spin-button { appearance: none; }
.nt-section .nt-count-summary { display: flex; gap: 6px; align-items: center; margin-top: 10px; color: var(--accent-text); }
.nt-section .nt-count-summary.warn-text { color: var(--warn-text); }
.nt-count-summary svg { flex: none; }
.nt-term { display: flex; align-items: center; gap: 9px; margin-block: 7px; }
.nt-term input { flex: 1; min-width: 0; }
.nt-search p { overflow-wrap: anywhere; line-height: 1.6; }
.nt-submit-error { padding: 8px 26px; background: var(--bad-soft); }
:slotted(.workspace-feedback) { padding: 8px 26px; }
.nt-keyword-library { border: 1px solid var(--border); border-radius: 8px; padding: 8px 10px; min-width: 0; }
.nt-keyword-library summary { cursor: pointer; }
.nt-keyword-library .input { width: 100%; margin-top: 8px; }
.nt-library-words { display: flex; flex-wrap: wrap; gap: 6px; max-height: 112px; overflow: auto; margin-top: 8px; }
.nt-library-words button { max-width: 100%; white-space: normal; overflow-wrap: anywhere; text-align: left; }
.nt-footer { flex-wrap: wrap; justify-content: flex-end; padding-block: 16px; border-top: 1px solid var(--line); }
.nt-footer-summary { display: flex; flex: 1 1 270px; align-items: center; flex-wrap: wrap; gap: 6px; margin: 0 auto 0 0; padding: 0; list-style: none; }
.nt-send { border-color: var(--warn); background: var(--warn-soft); color: var(--warn-text); }
.schedule-head, .schedule-footer { flex: none; }
.schedule-body { display: block; flex: 1; padding: 20px 24px; }
.schedule-body .nt-left, .schedule-body .nt-right { border: 1px solid var(--line); border-radius: 14px; padding: 16px; margin: 16px 0; }
.schedule-body .nt-section { padding: 0; border: 0; background: transparent; }
.schedule-entry { margin-bottom: 14px; }
.schedule-entry-groups { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px; }
.schedule-entry-groups .form-group { display: grid; gap: 6px; }
.schedule-entry-groups .seg { flex-wrap: wrap; }
.schedule-body .nt-source, .schedule-count { margin-block: 12px; }
.schedule-body .nt-ask textarea { min-height: 92px; padding: 12px 14px 22px; font-size: 13.5px; }
.schedule-count { max-width: 260px; }
.schedule-footer { gap: 8px; justify-content: flex-start; }
@media (max-width: 850px) {
	.nt-body { grid-template-columns: minmax(0, 1fr); }
	.nt-right { border-left: 0; border-top: 1px solid var(--line); }
}
@media (max-width: 580px) {
	.nt-head, .nt-footer, .nt-entries { padding: 12px; }
	.nt-head { flex-wrap: wrap; }
	.nt-left, .nt-right { padding: 14px; }
	.nt-entries { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
</style>
