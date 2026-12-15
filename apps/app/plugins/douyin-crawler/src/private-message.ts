import { sendRejection, type ChainRuntime, type SendRejection } from 'playwright-tools/runtime';
import {
  DOUYIN_INBOX_REENTRY_MIN_REMAINING_MS,
  DouyinInboxReentryNeeded,
} from './douyin-inbox-entry.js';

type PrivateMessage = NonNullable<ChainRuntime['profileMessage']>;
type Phase =
  | 'entry_probe'
  | 'recipient_validate'
  | 'ledger_reserve'
  | 'ledger_prepare'
  | 'ledger_client'
  | 'ledger_receipt';
type RecordFields = Record<string, unknown>;

export interface PrivateMessageHost<Peer extends { uid: string }> {
  signal: AbortSignal;
  expiresAt: string;
  check(): void;
  openChat(): {
    start(
      synchronizeRoster: false,
      recipient: { secUid: string; uid?: string },
      allowProfileReentry?: boolean,
    ): Promise<void>;
    peer(secUid: string): Peer | null;
    send(options: {
      peer: Peer;
      text: string;
      signal: AbortSignal;
      expiresAt: string;
      prepareEffect(): void | Promise<void>;
      verifyEffect(id: string): void | Promise<void>;
      observeClient(client: string, server: string | null): void;
      rejectEffect?(proof: SendRejection): void | Promise<void>;
    }): Promise<string>;
  };
  reserve(
    peerId: string,
    text: string,
  ): {
    saved: { state?: unknown; server_id?: unknown; rejection?: unknown };
    prepare(): void;
    observe(client: string, server: string | null): void;
    reject(proof: SendRejection): void;
  };
  diagnostics?: {
    sync<T>(phase: Phase, run: () => T, fields?: RecordFields): T;
    record(phase: Phase, state: 'observed', fields: RecordFields): void;
  };
}

/** Bind the finite acquisition send to the host's account, browser and durable send ledger. */
export function createPrivateMessageHandler<Peer extends { uid: string }>(
  host: PrivateMessageHost<Peer>,
): PrivateMessage {
  const { diagnostics } = host;
  const trace = <T>(phase: Phase, run: () => T, fields?: RecordFields): T =>
    diagnostics ? diagnostics.sync(phase, run, fields) : run();
  return async (source, text, effect) => {
    const { id: secUid, uid } = source.source_path.subject;
    const recipient = { secUid, uid };
    let chat = host.openChat();
    try {
      await chat.start(false, recipient, true);
    } catch (error) {
      // start() has stopped the failed chat. Re-enter the same profile on the
      // owned page before reserving either ledger or submitting any message.
      if (!(error instanceof DouyinInboxReentryNeeded)) throw error;
      host.signal.throwIfAborted();
      host.check();
      if (!(Date.parse(host.expiresAt) - Date.now() >= DOUYIN_INBOX_REENTRY_MIN_REMAINING_MS))
        throw error;
      diagnostics?.record('entry_probe', 'observed', { inbox_recovery: 'profile-reentry' });
      chat = host.openChat();
      await chat.start(false, recipient);
    }
    const peer = trace('recipient_validate', () => {
      const match = chat.peer(secUid);
      if (!match || (uid && match.uid !== uid)) throw new Error('PLATFORM_RECIPIENT_UNCONFIRMED');
      return match;
    });
    const ledger = trace('ledger_reserve', () => host.reserve(peer.uid, text));
    const { saved } = ledger;
    diagnostics?.record('ledger_reserve', 'observed', { ledger_state: saved.state });
    const priorRejection = saved.state === 'failed' ? sendRejection(saved.rejection) : null;
    if (priorRejection && effect.reject) {
      await effect.prepare();
      await effect.reject(priorRejection);
      throw new Error('PLATFORM_SEND_REJECTED');
    }
    if (saved.state === 'accepted_by_provider' && typeof saved.server_id === 'string') {
      await effect.prepare();
      await effect.verify(saved.server_id, 'profile_private_message');
      return saved.server_id;
    }
    if (saved.state !== 'requested') {
      if (saved.state === 'unknown') await effect.prepare();
      throw new Error('PLATFORM_SEND_RESULT_UNKNOWN');
    }
    return chat.send({
      peer,
      text,
      signal: host.signal,
      expiresAt: host.expiresAt,
      prepareEffect: async () => {
        host.check();
        await effect.prepare();
        trace('ledger_prepare', () => ledger.prepare());
      },
      observeClient: (client, server) =>
        trace(server ? 'ledger_receipt' : 'ledger_client', () => ledger.observe(client, server), {
          client_observed: true,
          receipt_present: server !== null,
        }),
      verifyEffect: (id) => effect.verify(id, 'profile_private_message'),
      ...(effect.reject
        ? {
            rejectEffect: async (proof: SendRejection) => {
              host.check();
              ledger.reject(proof);
              await effect.reject!(proof);
            },
          }
        : {}),
    });
  };
}
