import { createCrawler } from 'playwright-tools/runtime';
import { douyinKeyword, douyinPeer, douyinLive } from './douyin.js';
export { createPrivateMessageHandler, type PrivateMessageHost } from './private-message.js';

export const crawler = createCrawler('douyin', {
  keyword: douyinKeyword,
  peer: douyinPeer,
  live: douyinLive,
});

export {
  DouyinChatPage,
  type DouyinChatReadiness,
  type DouyinChatDiagnostics,
} from './douyin-chat.js';
export type { DouyinPeer } from './douyin-message.js';
