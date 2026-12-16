import type { ChainDefinition, ChainRuntime } from './types.js';

/** Platform selectors are scoped to the currently opened work, never search card text. */
export function hostedComments(options: {
  endpoint: string;
  cursor: 'cursor' | 'pcursor';
  first: string;
  title: string;
  description: string;
  topics: string;
  list: string;
  scope?: string;
  topicPrefix?: string;
  item(url: string): string | null;
  currentItem?: (runtime: ChainRuntime) => Promise<string | null>;
  canonicalItem?: (item: string) => string;
  scroll?: (runtime: ChainRuntime, item: string) => Promise<boolean>;
}): NonNullable<ChainDefinition['hostedComments']> {
  return {
    endpoint: options.endpoint,
    first: options.first,
    cursor: (url, post) =>
      String(url.searchParams.get(options.cursor) ?? post[options.cursor] ?? '__missing_cursor__'),
    next: (envelope, data) => {
      const raw = envelope[options.cursor] ?? data[options.cursor];
      if (options.cursor === 'pcursor') {
        if (typeof raw !== 'string') return null;
        return { cursor: raw, more: raw !== 'no_more' && raw !== '' };
      }
      const more = envelope.has_more ?? data.has_more;
      if (
        ![0, 1, false, true].includes(more as number | boolean) ||
        (typeof raw !== 'string' && typeof raw !== 'number')
      )
        return null;
      return { cursor: String(raw), more: Boolean(more) };
    },
    scroll:
      options.scroll ??
      (async (runtime) => {
        await runtime.check();
        const scope = options.scope
          ? runtime.page.locator(options.scope).filter({ visible: true })
          : runtime.page;
        const list = scope.locator(options.list).filter({ visible: true });
        if ((await list.count()) !== 1) throw new Error('PLATFORM_COMMENT_UNCONFIRMED');
        await list.hover({ timeout: 2000 });
        await runtime.page.mouse.wheel(0, 550);
        return true;
      }),
    context: async (runtime, item) => {
      const current = () =>
        options.currentItem?.(runtime) ?? Promise.resolve(options.item(runtime.page.url()));
      await runtime.check();
      if ((await current()) !== item) throw new Error('PLATFORM_SOURCE_INVALID');
      const scope = options.scope
        ? runtime.page.locator(options.scope).filter({ visible: true })
        : undefined;
      if (scope && (await scope.count()) !== 1) throw new Error('PLATFORM_SOURCE_INVALID');
      const root = scope ?? runtime.page;
      const read = async (selector: string) => {
        if (!selector) return '';
        const nodes = root.locator(selector).filter({ visible: true });
        return (await nodes.count()) === 1 ? (await nodes.innerText({ timeout: 1500 })).trim() : '';
      };
      const title = await read(options.title),
        description = await read(options.description);
      const topics = (
        await root.locator(options.topics).filter({ visible: true }).allTextContents()
      )
        .map((t) => t.trim())
        .filter((t) => t && (!options.topicPrefix || t.startsWith(options.topicPrefix)));
      if (
        title.length > 2000 ||
        description.length > 6000 ||
        topics.length > 50 ||
        topics.some((t) => t.length > 200)
      )
        throw new Error('AI_COMMENT_CONTEXT_CAPACITY_EXCEEDED');
      await runtime.check();
      if ((await current()) !== item || (scope && (await scope.count()) !== 1))
        throw new Error('PLATFORM_SOURCE_INVALID');
      return {
        id: item,
        url: options.canonicalItem?.(item) ?? runtime.page.url(),
        title,
        description,
        topics,
      };
    },
  };
}
