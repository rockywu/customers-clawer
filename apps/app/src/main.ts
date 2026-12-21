import { createApp } from 'vue';
import { isTauri } from '@tauri-apps/api/core';
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import App from './Session.vue';
import TaskPreview from './workspace/TaskPreview.vue';
import './style.css';

const mini = isTauri() && getCurrentWebviewWindow().label === 'task-preview';
createApp(mini ? TaskPreview : App).mount('#app');
