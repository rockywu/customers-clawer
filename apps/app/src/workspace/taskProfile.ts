import { invoke } from '@tauri-apps/api/core';
import type { Platform } from './model';
import type { CustomerProfile } from '../../runner/profile';

export const profileDimensions = { industry: '行业', need: '目标需求', scope: '业务范围', action: '有效行动', exclude: '排除条件' };
export const profileLevels = [[70, '精准'], [60, '均衡'], [30, '广泛']] as const;
type Preview = { searchTerms?: string[]; profile: CustomerProfile; missing: (keyof typeof profileDimensions)[]; advice: string };

let pending: Promise<unknown> = Promise.resolve();
export function requestProfile(sessionId: string, target: string, current: () => boolean, searchPlatform?: Platform) {
	const request = pending.then(() => current() ? invoke<Preview>('preview_profile', { sessionId, target, searchPlatform }) : undefined);
	pending = request.then(() => undefined, () => undefined);
	return request;
}

export function validProfile(profile: CustomerProfile) {
	return profile.industry.trim() && profile.description.trim() && Number.isInteger(profile.minimum) &&
		profile.minimum >= 1 && profile.minimum <= 100;
}
