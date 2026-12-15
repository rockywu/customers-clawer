import { createCrawler } from 'playwright-tools/runtime';
import { kuaishouKeyword, kuaishouPeer, kuaishouLive } from './kuaishou.js';

export const crawler = createCrawler('kuaishou', {
  keyword: kuaishouKeyword,
  peer: kuaishouPeer,
  live: kuaishouLive,
});
