import {
  outreachChain,
  pauseCollectionInteraction,
  type ChainDefinition,
  type ChainRuntime,
  type SourceOccurrence,
} from 'playwright-tools/runtime';
import { DouyinChatPage } from 'douyin-crawler';
import type { Host } from './account.js';
import type { Row } from './identify.js';

// Keep all drafts, including those that exceed this task's contact limit.
export function deliveryQueue(perVideo: number) {
  if (!Number.isInteger(perVideo) || perVideo < 1 || perVideo > 50) throw Error('INVALID_JOB');
  const counts = new Map<string, number>();
  const pending: { row: Row; text: string }[] = [];
  return {
    pending,
    add(row: Row, text: string) {
      const id = row.source.content.id;
      if (!id || id !== row.candidate.item) throw Error('PLATFORM_SOURCE_MISMATCH');
      const count = counts.get(id) ?? 0;
      if (count >= perVideo) return;
      pending.push({ row, text });
      counts.set(id, count + 1);
    },
  };
}

// All channels use the same durable intent/receipt boundary. No automatic
// fallback to another channel, even if the original comment is unavailable.
export async function deliver(host: Host, chain: ChainDefinition, self: string, row: Row, text: string) {
  const task = host.task!;
  if (!task.ai?.send || task.channel === 'manual' || chain.mode === 'live') throw Error('INVALID_JOB');
  const { candidate: c, source } = row;
  const occurrence: SourceOccurrence = {
    kind: 'comment',
    external_item_id: c.item,
    external_comment_id: c.id,
    external_parent_comment_id: c.parent,
    external_interaction_id: null,
    source_url: source.content.url,
    text: c.text,
    source_path: source,
    observed_at: new Date().toISOString(),
  };
  const { signal, check, page, remaining } = host;
  const runtime: ChainRuntime = { page, signal, check, remaining };
  if (host.platform === 'douyin' && task.channel === 'private_message') {
    runtime.profileMessage = async (_, message, effect) => {
      const chat = new DouyinChatPage(
        page,
        self,
        () => signal.throwIfAborted(),
        async () => {},
        async () => {},
        (min = 500, max = 1500, phase) =>
          phase ? pauseCollectionInteraction(runtime, min, max, phase) : check(),
        undefined,
        { signal, remaining, check },
      );
      try {
        await chat.start(false, { secUid: c.subject, uid: c.uid });
        const peer = chat.peer(c.subject);
        if (!peer || peer.uid === self || (c.uid && peer.uid !== c.uid))
          throw Error('PLATFORM_RECIPIENT_UNCONFIRMED');
        return await chat.send({
          peer,
          text: message,
          signal,
          expiresAt: new Date(Date.now() + remaining()).toISOString(),
          prepareEffect: () => effect.prepare(),
          verifyEffect: (id) => effect.verify(id, 'profile_private_message'),
        });
      } finally {
        await chat.stop();
      }
    };
  }
  await check();
  host.report(task.channel === 'comment_reply' ? '正在回复评论' : '正在发送私信');
  let verified = '';
  const result = await outreachChain(
    chain,
    runtime,
    occurrence,
    task.channel,
    text,
    { enabled: false, text: '' },
    {
      prepare: () => host.reserve(c, text),
      verify: (id, path) => {
        if (path !== (task.channel === 'comment_reply' ? 'original_comment' : 'profile_private_message'))
          throw Error('PLATFORM_SEND_RESULT_UNKNOWN');
        host.verify(c, id);
        verified = id;
      },
    },
    (value) => {
      if (
        value.external_comment_id !== c.id ||
        value.source_path.subject.id !== c.subject ||
        value.text !== c.text
      )
        throw Error('PLATFORM_SOURCE_MISMATCH');
    },
  );
  if (!verified || verified !== result.id) throw Error('PLATFORM_SEND_RESULT_UNKNOWN');
}
