import type { AcquisitionPlatform } from './types.js';

const domains: Record<AcquisitionPlatform, string[]> = {
  douyin: [
    'douyin.com',
    'douyinpic.com',
    'douyincdn.com',
    'douyinstatic.com',
    'byteimg.com',
    'bytedance.com',
    'snssdk.com',
    'pstatp.com',
    'ibytedtos.com',
    'bytescm.com',
    'bytetos.com',
  ],
  xhs: ['xiaohongshu.com', 'xhscdn.com', 'xhsimg.com'],
  kuaishou: ['kuaishou.com', 'gifshow.com', 'kwimgs.com', 'ksapisrv.com'],
};
export function permittedPlatformUrl(platform: AcquisitionPlatform, value: string): boolean {
  try {
    const url = new URL(value);
    return (
      url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      (!url.port || url.port === '443') &&
      domains[platform].some((host) => url.hostname === host || url.hostname.endsWith(`.${host}`))
    );
  } catch {
    return false;
  }
}
