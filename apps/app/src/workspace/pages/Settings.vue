<script setup lang="ts">
import { useWorkspace } from '../useWorkspace';

const { busy, changeSettings, data, live } = useWorkspace();
const settings = [
	{ key: 'autostart', label: '开机自动启动', help: '开机后在后台启动并显示在托盘，不弹出窗口' },
	{
		key: 'tray',
		label: '关闭窗口时保留在托盘',
		help: '关掉窗口后定时任务继续运行；从托盘菜单选择“退出”才会真正关闭',
	},
	{ key: 'autorun', label: '自动执行定时任务', help: '关闭后所有定时规则暂停，到点只记录“已暂停”' },
	{
		key: 'sleepGuard',
		label: '运行任务时防止电脑休眠',
		help: '只在有任务运行时生效，任务结束后恢复系统设置',
	},
] as const;
</script>

<template>
	<section class="card settings">
		<header style="padding-bottom: 6px"><h2>启动与后台运行</h2></header>
		<div>
			<div v-for="{ key, label, help } in settings" :key="key" class="item">
				<div>
					<b>{{ label }}</b
					><small>{{ help }}</small>
				</div>
				<button
					class="switch"
					role="switch"
					:aria-label="label"
					:aria-checked="data.settings[key]"
					:disabled="live && (busy || key !== 'autorun')"
					@click="changeSettings({ [key]: !data.settings[key] })"
				></button>
			</div>
		</div>
	</section>
	<section class="card settings">
		<header style="padding-bottom: 6px"><h2>运行限制</h2></header>
		<div>
			<div class="item">
				<div>
					<b>同时运行的浏览器窗口</b
					><small>每个平台账号同时只跑一个任务；超过上限的任务排队等待</small>
				</div>
				<div class="stepper">
					<button
						aria-label="减少"
						:disabled="data.settings.windows <= 1"
						@click="changeSettings({ windows: data.settings.windows - 1 })"
					>
						−</button
					><span>{{ data.settings.windows }}</span
					><button
						aria-label="增加"
						:disabled="data.settings.windows >= 4"
						@click="changeSettings({ windows: data.settings.windows + 1 })"
					>
						＋
					</button>
				</div>
			</div>
			<div class="item">
				<div>
					<b>到点或出问题时发系统通知</b
					><small>例如：平台要求验证、平台登录失效、定时任务被跳过</small>
				</div>
				<button
					class="switch"
					role="switch"
					aria-label="系统通知"
					:aria-checked="data.settings.notify"
					:disabled="live"
					@click="changeSettings({ notify: !data.settings.notify })"
				></button>
			</div>
		</div>
	</section>
</template>
