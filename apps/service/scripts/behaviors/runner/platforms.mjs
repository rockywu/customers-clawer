import { crawler as douyin } from 'douyin-crawler';
import { crawler as kuaishou } from 'kuaishou-crawler';

// Keep browser transports in Node. Only the route names enter the webview.
export const crawlers = { douyin, kuaishou };
export const routes = Object.values(crawlers).flatMap((crawler) =>
  Object.keys(crawler.chains).map((mode) => {
    const chain = crawler.chain(mode);
    return { platform: chain.platform, mode: chain.mode, id: chain.id };
  }),
);
