import type { Page } from 'playwright';

/** Read decoded chat messages attached to their own visible row, never ancestor state. */
export async function readDouyinLiveMessages(page: Page, rows?: string, textSelector?: string) {
  return page.locator(rows ?? '.webcast-chatroom___item').evaluateAll((elements, textSelector) => {
    const messages: unknown[] = [];
    let visibleRows = 0;
    for (const element of elements.slice(-200)) {
      if (!element.getClientRects().length || getComputedStyle(element).visibility === 'hidden')
        continue;
      visibleRows++;
      const text = element
        .querySelector(textSelector)
        ?.textContent?.trim();
      if (!text || text.length > 2000) continue;
      const matches = new Map<string, unknown>();
      const seen = new WeakSet<object>();
      let nodes = 0;
      const walk = (value: unknown, depth: number) => {
        if (!value || typeof value !== 'object' || depth > 8 || nodes++ >= 128 || seen.has(value))
          return;
        seen.add(value);
        if (Array.isArray(value)) {
          for (const child of value.slice(0, 16)) walk(child, depth + 1);
          return;
        }
        const record = value as Record<string, unknown>;
        const object = (v: unknown): Record<string, unknown> =>
          v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
        if (record.method === 'WebcastChatMessage') {
          const payload = object(record.payload),
            user = object(payload.user),
            common = object(payload.common);
          const id = typeof record.msg_id === 'string' ? record.msg_id : common.msg_id;
          if (
            typeof id === 'string' &&
            /^[A-Za-z0-9_-]{1,256}$/.test(id) &&
            typeof user.sec_uid === 'string' &&
            /^[A-Za-z0-9_-]{1,256}$/.test(user.sec_uid) &&
            typeof user.nickname === 'string' &&
            user.nickname.trim() &&
            user.nickname.length <= 200 &&
            typeof payload.content === 'string' &&
            payload.content.trim() === text &&
            payload.content.length <= 2000
          ) {
            // Return only parser inputs. React graphs may contain cycles, unrelated
            // state and private values and must never cross the browser boundary.
            matches.set(`${id}:${user.sec_uid}`, {
              method: 'WebcastChatMessage',
              msg_id: id,
              payload: {
                content: payload.content,
                user: { sec_uid: user.sec_uid, nickname: user.nickname },
                common: {
                  msg_id: id,
                  create_time:
                    typeof common.create_time === 'number' &&
                    Number.isSafeInteger(common.create_time)
                      ? common.create_time
                      : null,
                },
              },
            });
          }
          return;
        }
        for (const field of ['children', 'props', 'message']) walk(record[field], depth + 1);
      };
      const own = element as unknown as Record<string, unknown>;
      for (const key of Object.keys(element)) {
        if (key.startsWith('__reactProps$')) walk(own[key], 0);
        if (key.startsWith('__reactFiber$')) {
          const fiber = own[key] as Record<string, unknown> | undefined;
          walk(fiber?.memoizedProps, 0);
        }
      }
      // Conflicting messages on one row cannot establish a single source.
      if (matches.size === 1) messages.push([...matches.values()][0]);
    }
    return { rows: visibleRows, messages };
  }, textSelector ?? '.webcast-chatroom___content-with-emoji-text');
}
