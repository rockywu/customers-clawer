import type { ChainRuntime, SearchWork } from 'playwright-tools/runtime';
import { platformExecutionDiagnostic } from 'playwright-tools/runtime';
import { douyinGuideWork } from './douyin-guide.js';
import { readDouyinHostedDetail } from './hosted-detail.js';

type ContextFailure = {
  ok: false;
  counts: { active: number; details: number; descriptions: number; lists: number };
  reason: 'url' | 'roots' | 'relationship' | 'comments' | 'metadata' | 'capacity' | 'snapshot';
  code:
    | 'PLATFORM_SOURCE_INVALID'
    | 'PLATFORM_SELECTOR_AMBIGUOUS'
    | 'AI_COMMENT_CONTEXT_CAPACITY_EXCEEDED';
};
type ContextSnapshot =
  | ContextFailure
  | {
      ok: true;
      counts: ContextFailure['counts'];
      root: Element;
      descriptionNode: Element | null;
      description: string;
      topics: string[];
    };

/** Runs atomically in the current document; never reads page-wide work text. */
function observeContext(input: {
  href: string;
  standalone: boolean;
  readText: boolean;
  previous: ContextSnapshot | null;
}): ContextSnapshot {
  const counts = { active: 0, details: 0, descriptions: 0, lists: 0 };
  const fail = (
    code: ContextFailure['code'],
    reason: ContextFailure['reason'],
  ): ContextFailure => ({ ok: false, code, counts, reason });
  if (location.href !== input.href) return fail('PLATFORM_SOURCE_INVALID', 'url');
  const visible = (node: Element) => {
    const rect = node.getBoundingClientRect();
    const style = getComputedStyle(node);
    return (
      rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none'
    );
  };
  const active = Array.from(document.querySelectorAll('[data-e2e="feed-active-video"]')).filter(
    visible,
  );
  const details = Array.from(
    document.querySelectorAll('[data-e2e="video-detail"], [data-e2e="note-detail"]'),
  ).filter(visible);
  counts.active = active.length;
  counts.details = details.length;
  if (active.length > 1 || details.length > 1) return fail('PLATFORM_SELECTOR_AMBIGUOUS', 'roots');
  if (active[0] && details[0] && !active[0].contains(details[0]) && !details[0].contains(active[0]))
    return fail('PLATFORM_SOURCE_INVALID', 'relationship');
  // Existing feed layouts use the active player. Only a strict standalone work
  // route may authorize the detail region when that player does not exist.
  const root = input.standalone ? (details[0] ?? active[0]) : active[0];
  if (!root) return fail('PLATFORM_SOURCE_INVALID', 'roots');
  if (!active[0]) {
    const lists = Array.from(document.querySelectorAll('[data-e2e="comment-list"]')).filter(
      visible,
    );
    counts.lists = lists.length;
    if (lists.length !== 1 || !root.contains(lists[0]!))
      return fail('PLATFORM_SOURCE_INVALID', 'comments');
  }
  const descriptions = input.readText
    ? Array.from(root.querySelectorAll('[data-e2e="video-desc"]')).filter(visible)
    : [];
  counts.descriptions = descriptions.length;
  if (descriptions.length > 1) return fail('PLATFORM_SELECTOR_AMBIGUOUS', 'metadata');
  const descriptionNode = descriptions[0] ?? null;
  const description =
    descriptionNode instanceof HTMLElement ? descriptionNode.innerText.trim() : '';
  const topics = descriptionNode
    ? Array.from(descriptionNode.querySelectorAll('a[href*="/search/"]'))
        .filter(visible)
        .map((node) => node.textContent?.trim() ?? '')
        .filter((text) => text.startsWith('#'))
    : [];
  if (description.length > 6000 || topics.length > 50 || topics.some((topic) => topic.length > 200))
    return fail('AI_COMMENT_CONTEXT_CAPACITY_EXCEEDED', 'capacity');
  if (
    input.previous &&
    (!input.previous.ok ||
      !input.previous.root.isConnected ||
      input.previous.root.ownerDocument !== document ||
      root !== input.previous.root ||
      descriptionNode !== input.previous.descriptionNode ||
      description !== input.previous.description ||
      JSON.stringify(topics) !== JSON.stringify(input.previous.topics))
  )
    return fail('PLATFORM_SOURCE_INVALID', 'snapshot');
  return { ok: true, counts, root, descriptionNode, description, topics };
}

/** Bound to the selected work before and after risk/ownership checks can pause. */
export async function readDouyinHostedContext(
  runtime: ChainRuntime,
  item: string,
  searchWork?: SearchWork,
) {
  let stage: 'identity' | 'read' | 'detail' | 'recheck' = 'identity';
  let layout: 'standalone' | 'modal' | 'unknown' = 'unknown';
  let observation:
    { counts: ContextFailure['counts']; reason?: ContextFailure['reason'] } | undefined;
  let snapshot;
  try {
    await runtime.check();
    runtime.signal.throwIfAborted();
    const href = runtime.page.url();
    if (!douyinGuideWork(href, item)) throw new Error('PLATFORM_SOURCE_INVALID');
    const standalone = /^\/(?:video|note)\/\d+\/?$/.test(new URL(href).pathname);
    const readText = !searchWork?.title && !searchWork?.description;
    layout = standalone ? 'standalone' : 'modal';
    stage = 'read';
    snapshot = await runtime.page.evaluateHandle(observeContext, {
      href,
      standalone,
      readText,
      previous: null,
    });
    const initial = await snapshot.evaluate((value) =>
      value.ok
        ? {
            counts: value.counts,
            code: null,
            description: value.description,
            topics: value.topics,
          }
        : { counts: value.counts, reason: value.reason, code: value.code },
    );
    observation =
      initial.code === null
        ? { counts: initial.counts }
        : { counts: initial.counts, reason: initial.reason };
    if (initial.code !== null) throw new Error(initial.code);
    stage = 'detail';
    const detail = await readDouyinHostedDetail(runtime, href, item, {
      searchWork,
      description: initial.description,
      topics: initial.topics,
    });
    stage = 'recheck';
    await runtime.check();
    runtime.signal.throwIfAborted();
    if (runtime.page.url() !== href || !douyinGuideWork(runtime.page.url(), item))
      throw new Error('PLATFORM_SOURCE_INVALID');
    const current = await runtime.page.evaluate(observeContext, {
      href,
      standalone,
      readText,
      previous: snapshot,
    });
    observation = current.ok
      ? { counts: current.counts }
      : { counts: current.counts, reason: current.reason };
    if (!current.ok) throw new Error(current.code);
    console.info(
      'PLATFORM_AI_CONTEXT_DIAGNOSTIC',
      JSON.stringify({
        at: new Date().toISOString(),
        platform: 'douyin',
        stage: detail === null ? 'detail-unavailable' : 'confirmed',
        layout,
        source: detail === null ? 'empty-detail-body' : detail.source,
        ...observation,
      }),
    );
    if (detail === null) return { id: item, url: href, skipReason: 'EMPTY_DETAIL_BODY' as const };
    return {
      id: item,
      url: href,
      title: detail.title,
      description: detail.description,
      topics: detail.topics,
      publishedAt: detail.publishedAt,
    };
  } catch (error) {
    console.warn(
      'PLATFORM_AI_CONTEXT_DIAGNOSTIC',
      JSON.stringify({
        at: new Date().toISOString(),
        platform: 'douyin',
        stage,
        layout,
        ...observation,
        error: platformExecutionDiagnostic(error),
      }),
    );
    throw error;
  } finally {
    await snapshot?.dispose().catch(() => {});
  }
}
