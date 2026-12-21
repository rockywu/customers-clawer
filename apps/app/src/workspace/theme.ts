import { readonly, ref } from 'vue';

export const themes = {
	neon: '深色霓虹',
	mono: '深色极简',
	light: '浅色科技',
} as const;

type Theme = keyof typeof themes;
const storageKey = 'cc-theme';

function readTheme(): Theme {
	try {
		const stored = localStorage.getItem(storageKey);
		if (stored && Object.hasOwn(themes, stored)) return stored as Theme;
	} catch {
		return 'neon';
	}
	return 'neon';
}

const selected = ref(readTheme());
document.documentElement.dataset.theme = selected.value;
export const theme = readonly(selected);

export function setTheme(value: Theme) {
	document.documentElement.dataset.theme = value;
	selected.value = value;
	try {
		localStorage.setItem(storageKey, value);
	} catch {
		return;
	}
}
