<script setup lang="ts">
import { setTheme, theme, themes } from '../theme';
import { useWorkspace } from '../useWorkspace';

const { autoPreview, toggleAutoPreview, live, busy, changeSettings, data, identity, ready } = useWorkspace();
const descriptions = {
	neon: '深蓝底色，青紫光效',
	mono: '黑灰底色，简洁低调',
	light: '浅色底面，蓝紫渐变',
};
</script>

<template>
	<div class="settings-grid">
		<div class="settings-stack">
			<section class="card settings-group" aria-labelledby="settings-background">
				<header><h2 id="settings-background">启动与后台运行</h2></header>
				<div class="setting-row">
					<div class="setting-copy">
						<b>自动执行定时任务</b>
						<p id="settings-autorun-help" class="small muted">关闭后，定时规则到点不自动执行。</p>
					</div>
					<button
						class="switch"
						type="button"
						role="switch"
						aria-label="自动执行定时任务"
						aria-describedby="settings-autorun-help"
						:aria-checked="data.settings.autorun"
						:disabled="!ready || busy"
						@click="changeSettings({ autorun: !data.settings.autorun })"
					></button>
				</div>
				<div v-if="live" class="setting-row">
					<div class="setting-copy">
						<b id="settings-preview">任务开始时自动弹出任务画面</b>
						<p id="settings-preview-help" class="small muted">在屏幕右下角置顶显示进度。关闭小窗不会停止任务。</p>
					</div>
					<button class="switch" type="button" role="switch" aria-labelledby="settings-preview"
						aria-describedby="settings-preview-help" :aria-checked="autoPreview" @click="toggleAutoPreview"></button>
				</div>
			</section>
			<section class="card settings-group" aria-labelledby="settings-limits">
				<header><h2 id="settings-limits">运行限制</h2></header>
				<div class="setting-row">
					<div class="setting-copy">
						<b id="settings-windows">同时运行的浏览器窗口</b>
						<p id="settings-windows-help" class="small muted">每个账号同时只跑一个任务。账号忙或窗口已满时，手动任务需稍后重试，定时任务按规则等待或跳过。</p>
					</div>
					<div class="stepper" role="group" aria-labelledby="settings-windows" aria-describedby="settings-windows-help">
						<button type="button" aria-label="减少" :disabled="!ready || busy || data.settings.windows <= 1"
							@click="changeSettings({ windows: data.settings.windows - 1 })">−</button>
						<output aria-label="窗口上限">{{ ready ? data.settings.windows : '—' }}</output>
						<button type="button" aria-label="增加" :disabled="!ready || busy || data.settings.windows >= 4"
							@click="changeSettings({ windows: data.settings.windows + 1 })">＋</button>
					</div>
				</div>
			</section>
		</div>

		<section class="card settings-group identity" aria-labelledby="settings-identity">
			<header><h2 id="settings-identity">软件账号与授权</h2><slot name="logout" /></header>
			<dl class="identity-list">
				<dt>软件账号</dt><dd>{{ identity.username }}</dd>
				<dt>登录状态</dt><dd><span class="tag ok">已登录</span></dd>
				<dt v-if="identity.scriptVersion != null">脚本版本</dt><dd v-if="identity.scriptVersion != null">v{{ identity.scriptVersion }}</dd>
			</dl>
		</section>

		<section class="card settings-group appearance" aria-labelledby="settings-appearance">
			<header><h2 id="settings-appearance">外观</h2><span class="sub">主题仅保存在本机</span></header>
			<div class="theme-grid" role="group" aria-label="选择主题">
				<button v-for="(label, key) in themes" :key="key" type="button" class="theme-card"
					:aria-pressed="theme === key" :aria-label="label" :aria-describedby="`theme-description-${key}`" @click="setTheme(key)">
					<span class="theme-preview" :class="key" aria-hidden="true"><i></i><i></i><i></i></span>
					<b>{{ label }}</b>
					<span :id="`theme-description-${key}`" class="small muted">{{ descriptions[key] }}</span>
				</button>
			</div>
		</section>
	</div>
</template>

<style scoped>
.settings-grid { display: grid; grid-template-columns: repeat(6, minmax(0, 1fr)); gap: 18px; }
.settings-stack { display: contents; }
.settings-stack > .settings-group { grid-column: span 3; }
.identity { grid-column: span 2; }
.settings-group { min-width: 0; }
.settings-group > header { padding-bottom: 14px; flex-wrap: wrap; }
.settings-group > header :slotted(button) { margin-left: auto; }
.setting-row { display: flex; align-items: center; gap: 14px; padding: 15px 20px; border-top: 1px solid var(--line); }
.setting-copy { min-width: 0; flex: 1; }
.setting-copy p { margin-top: 4px; }
.switch, .stepper { flex: none; }
.stepper output { min-width: 26px; text-align: center; font: 700 14px var(--mono); }
.identity-list { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 14px 24px; padding: 16px 20px; border-top: 1px solid var(--line); margin: 0; }
.identity-list dt { color: var(--muted); }
.identity-list dd { margin: 0; overflow-wrap: anywhere; }
.appearance { grid-column: span 4; }
.theme-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 14px; padding: 0 20px 20px; }
.theme-card { display: grid; gap: 4px; min-width: 0; padding: 10px 12px 12px; border: 1px solid var(--line-2); border-radius: 12px; background: var(--field); text-align: left; }
.theme-card:hover, .theme-card[aria-pressed='true'] { border-color: var(--accent); }
.theme-card[aria-pressed='true'] { box-shadow: var(--glow); }
.theme-preview { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); grid-template-rows: 9px 1fr; gap: 8px; min-height: 90px; margin-bottom: 5px; padding: 12px; border: 1px solid var(--preview-line); border-radius: 8px; background: var(--preview-bg); }
.theme-preview i { background: var(--preview-field); border: 1px solid var(--preview-line); border-radius: 5px; }
.theme-preview i:first-child { grid-column: 1 / -1; width: 62%; background: var(--preview-accent); border: 0; }
.theme-preview.neon { --preview-bg: linear-gradient(135deg, #04060d, #0b1530); --preview-field: #121f3b; --preview-line: #294766; --preview-accent: linear-gradient(90deg, #22e4ff, #c25cff); }
.theme-preview.mono { --preview-bg: #0e0e11; --preview-field: #202027; --preview-line: #383842; --preview-accent: #8b93ff; }
.theme-preview.light { --preview-bg: linear-gradient(135deg, #f6f9ff, #e3ebf8); --preview-field: #f6f9ff; --preview-line: #c0d0ed; --preview-accent: linear-gradient(90deg, #2563ff, #a23cf0); }
@media (max-width: 900px) {
	.settings-grid { grid-template-columns: minmax(0, 1fr); }
	.settings-stack > .settings-group, .identity, .appearance { grid-column: 1 / -1; }
}
@media (max-width: 660px) {
	.theme-grid { grid-template-columns: minmax(0, 1fr); }
}
</style>
