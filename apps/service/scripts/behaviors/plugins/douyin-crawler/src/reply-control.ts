import type { Locator } from 'playwright';
import type { ChainDefinition } from 'playwright-tools/runtime';

/** A parent comment contains nested comment rows, each with its own reply action. */
export async function douyinReplyControl(row: Locator, chain: ChainDefinition) {
  // Keep this as a live locator: a stale index or ElementHandle could select a
  // different reply after the comment list updates. Nested rows are not owners.
  const own = row.locator(`:scope :not(:scope :is(${chain.replyRow}) *)`);
  let candidates = row.locator(chain.replyControl);
  if ((await candidates.and(own).count()) === 0)
    candidates = row.getByText('回复', { exact: true });
  const owned = candidates.and(own);
  const locator = owned.filter({ visible: true });
  return {
    locator,
    reply_candidates: await candidates.count(),
    reply_owned_controls: await owned.count(),
    reply_controls: await locator.count(),
  };
}
