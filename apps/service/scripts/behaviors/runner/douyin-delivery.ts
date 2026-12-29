import { DouyinChatPage, isDouyinDirectConversation } from 'douyin-crawler';
import { pauseCollectionInteraction, type ChainDefinition, type ChainRuntime } from 'playwright-tools/runtime';
import type { Host } from './account.js';
import type { Row } from './identify.js';
import { deliver } from './delivery.js';

export function deliverDouyin(host: Host, chain: ChainDefinition, self: string, row: Row, text: string) {
  return deliver(host, chain, self, row, text, (runtime, owner, candidate) =>
    profileMessage(runtime, owner, candidate, host.recordOutbound));
}

function profileMessage(
  runtime: ChainRuntime, self: string, candidate: Row['candidate'],
  record?: Host['recordOutbound'],
): NonNullable<ChainRuntime['profileMessage']> {
  const { page, signal, check, remaining } = runtime;
  return async (_, message, effect) => {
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
      await chat.start(false, { secUid: candidate.subject, uid: candidate.uid });
      const peer = chat.peer(candidate.subject);
      if (!peer || peer.uid === self || (candidate.uid && peer.uid !== candidate.uid))
        throw Error('PLATFORM_RECIPIENT_UNCONFIRMED');
      return await chat.send({
        peer,
        text: message,
        signal,
        expiresAt: new Date(Date.now() + remaining()).toISOString(),
        prepareEffect: () => effect.prepare(),
        verifyEffect: (id) => effect.verify(id, 'profile_private_message'),
        observeClient(clientId, serverId, conversationId, rejected) {
          if (isDouyinDirectConversation(conversationId, self, peer.uid))
            record?.({conversationId, peer:peer.uid, clientId, serverId,
              result: rejected ? 'rejected' : serverId ? 'confirmed' : 'unknown'});
        },
      });
    } finally {
      await chat.stop();
    }
  };
}
