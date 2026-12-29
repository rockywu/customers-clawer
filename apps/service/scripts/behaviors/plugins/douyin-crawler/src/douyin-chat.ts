import { randomUUID } from 'node:crypto';
import type { Frame, Locator, Page, Response } from 'playwright';
import { setTimeout as delay } from 'node:timers/promises';
import { ATTACH_DOUYIN_IM_SDK_SOURCE } from './douyin-im-sdk-page.js';
import { READ_DOUYIN_IM_HISTORY_SOURCE } from './douyin-im-history-page.js';
import {
  DOUYIN_INBOX_ENTRY_SOURCE,
  DOUYIN_INBOX_REENTRY_MIN_REMAINING_MS,
  DouyinInboxReentryNeeded,
  douyinConversationPropIds,
  isDouyinDirectConversation,
  type DouyinInboxArgs,
  type DouyinInboxResult,
} from './douyin-inbox-entry.js';
import {
  boundedOperation,
  showCollectionCountdown,
  type CollectionWaitPhase,
  type SendRejection,
} from 'playwright-tools/runtime';
import {
  douyinMessages,
  inboxMessages,
  douyinPeers,
  type DouyinMessage,
  type DouyinPeer,
} from './douyin-message.js';

type HistoryStatus = 'complete' | 'partial' | 'unavailable' | 'failed';

export function inboxHistoryResult(status: HistoryStatus, positions: Record<string,string>, messages: DouyinMessage[]) {
  const seen = new Set(messages.map(message => `${message.conversationId}/${message.serverId}`));
  const coverage = Object.fromEntries(Object.entries(positions).map(([id, point]) => [id, seen.has(`${id}/${point}`)]));
  return {status: status === 'complete' && Object.values(coverage).includes(false) ? 'partial' as const : status, coverage};
}

const openMessages =
  'div[data-e2e="something-button"] p:has-text("消息"), div[data-e2e="something-button"] p:has-text("私信")';
const inputSelector = 'div[data-e2e="msg-input"] [contenteditable="true"]';
const rosterPanelSelector = '[data-e2e="im-dialog"]';
const recipientComposerTimeout = 30000;
const inboxStallBeforeReentry = 20000;

function isRecipientProfile(url: string, secUid: string): boolean {
  const opened = new URL(url);
  return opened.origin === 'https://www.douyin.com' && opened.pathname === `/user/${secUid}`;
}

type ChatPhase =
  | 'binding'
  | 'chat_cleanup'
  | 'chat_send'
  | 'chat_start'
  | 'document_remember'
  | 'entry_click'
  | 'entry_lookup'
  | 'entry_probe'
  | 'entry_settle'
  | 'input_fill'
  | 'input_lookup'
  | 'input_settle'
  | 'peer_capture'
  | 'peer_verify'
  | 'profile_navigation'
  | 'profile_settle'
  | 'sdk_attach'
  | 'send_enter'
  | 'send_entry'
  | 'send_health'
  | 'send_navigation'
  | 'send_prepare'
  | 'send_receipt'
  | 'send_recipient'
  | 'send_sdk';
type ChatFields = Record<string, unknown>;
export interface DouyinChatDiagnostics {
  step<T>(phase: ChatPhase, operation: () => Promise<T>): Promise<T>;
  sync<T>(phase: ChatPhase, operation: () => T): T;
  record(phase: ChatPhase, state: 'failed' | 'observed', fields: ChatFields, error?: unknown): void;
}

export interface DouyinChatReadiness {
  signal: AbortSignal;
  remaining(): number;
  check(): Promise<void>;
}

/** One SDK subscription per account page, shared by inbound capture and send receipts. */
export class DouyinChatPage {
  private readonly bridge = `aaasIm_${randomUUID().replaceAll('-', '')}`;
  private readonly state = `${this.bridge}_state`;
  private closed = false;
  private started = false;
  private sending = false;
  private sendCheck: (() => void) | null = null;
  private failure: unknown = null;
  private pending = new Set<Promise<void>>();
  private peers = new Map<string, DouyinPeer>();
  private seen = new Set<string>();
  private receipts = new Set<(message: DouyinMessage) => void>();
  private mode: 'smart' | null = null;
  private bufferedPeers: DouyinPeer[] = [];
  private rosterStatus = 'not-read';
  private stopping: Promise<void> | null = null;
  private captureTail: Promise<void> = Promise.resolve();
  private receiveCounters: Record<string, number> = {};
  private sdkDiagnostics: Record<string, string | number | boolean> = {};
  private lastShape: Record<string, string> = {};
  private documentRevision = 0;
  private navigationRevision = 0;
  private documentReady = false;
  private readonly documentState = `${this.state}_document`;
  private historyFlight: Promise<void> | null = null;
  private historyReadAt = new Map<string, number>();
  private historyStatus = 'not-read';
  private sourceRecipient: { secUid: string; uid?: string } | null = null;
  private recipientDocument: string | null = null;
  private inboxSelection: { id: string; uid: string } | null = null;
  private recipientProfileLeft = false;
  private nextHealthCheck = 0;
  private invalidateDocument(): void {
    this.failure ??= new Error('DOUYIN_IM_DOCUMENT_REPLACED');
    this.mode = null;
    this.documentReady = false;
    this.sdkDiagnostics.subscribed = false;
  }
  private async rememberDocument(): Promise<void> {
    const navigation = this.navigationRevision;
    await this.page.evaluate((name) => {
      (globalThis as unknown as Record<string, unknown>)[name] = true;
    }, this.documentState);
    this.assert();
    if (navigation !== this.navigationRevision) {
      this.invalidateDocument();
      this.assert();
    }
    this.documentReady = true;
  }
  private observeNavigation = (frame: Frame): void => {
    if (this.closed || frame !== this.page.mainFrame()) return;
    if (
      this.recipientDocument &&
      this.sourceRecipient &&
      !isRecipientProfile(frame.url(), this.sourceRecipient.secUid)
    )
      this.recipientProfileLeft = true;
    this.countReceive('mainFrameNavigations');
    const revision = ++this.documentRevision;
    const navigation = ++this.navigationRevision;
    // Initialization and send navigation establish their own checked subscriptions.
    // Capture the phase now: an asynchronous check may finish after it has changed.
    const monitor = this.documentReady && !this.sending;
    this.sdkDiagnostics.document = 'checking';
    this.sdkDiagnostics.subscribed = false;
    const pending = frame
      .evaluate(
        ({ stateName, documentName }) => {
          const values = globalThis as unknown as Record<string, unknown>;
          const state = values[stateName] as { cleanup?: unknown } | undefined;
          return {
            subscribed: typeof state?.cleanup === 'function',
            sameDocument: values[documentName] === true,
          };
        },
        { stateName: this.state, documentName: this.documentState },
      )
      .then((result) => {
        if (this.closed || navigation !== this.navigationRevision) return;
        // The ready document marker survives hashes, but never a reload/replacement.
        if (monitor && !result.sameDocument) this.invalidateDocument();
        if (revision !== this.documentRevision) return;
        this.sdkDiagnostics.document = result.subscribed ? 'present' : 'missing';
        this.sdkDiagnostics.subscribed = !this.failure && result.subscribed;
      })
      .catch(() => {
        if (this.closed || navigation !== this.navigationRevision) return;
        if (monitor) this.invalidateDocument();
        if (revision === this.documentRevision) this.sdkDiagnostics.document = 'unavailable';
      })
      .finally(() => this.pending.delete(pending));
    this.pending.add(pending);
  };
  private countReceive(name: string, count = 1): void {
    this.receiveCounters[name] = (this.receiveCounters[name] ?? 0) + count;
  }
  receiveDiagnostics() {
    return {
      // A subscription is not proof of delivery; only committed inbound observations are.
      sdk: { ...this.sdkDiagnostics },
      counts: { ...this.receiveCounters },
      lastShape: { ...this.lastShape },
      history: { status: this.historyStatus },
      roster: { status: this.rosterStatus, count: this.peers.size },
    };
  }
  private observeShape(raw: unknown): void {
    const value = Array.isArray(raw) ? raw[0] : raw;
    const row = value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
    const type = (v: unknown) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v);
    this.lastShape = { root: type(raw) };
    // Fixed field names only; never copy arbitrary keys or values into snapshots.
    for (const key of [
      'body',
      'message',
      'messages',
      'data',
      'conversationId',
      'conversation_id',
      'sender',
      'serverId',
      'server_id',
      'message_id',
      'clientId',
      'client_id',
      'ext',
      'content',
      'type',
      'message_type',
      'createdAt',
      'created_at',
      'create_time',
    ]) {
      this.lastShape[key] = type(row[key]);
    }
    const created = row.createdAt ?? row.created_at ?? row.create_time;
    this.lastShape.timestampFormat =
      typeof created === 'string'
        ? /^[0-9]+$/.test(created)
          ? 'digits'
          : /^\d{4}-\d{2}-\d{2}T/.test(created)
            ? 'iso-like'
            : 'other-string'
        : typeof created === 'number'
          ? Number.isSafeInteger(created)
            ? 'safe-integer'
            : 'other-number'
          : created && typeof created === 'object' && 'low' in created && 'high' in created
            ? 'long-like'
            : type(created);
  }
  private observeSdk(raw: unknown): void {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
    const row = raw as Record<string, unknown>;
    const labels: Record<string, readonly string[]> = {
      source: ['fiber', 'webpack'],
      eventSource: ['pc-im-fallback', 'webpack-enum'],
      receiveEvent: ['numeric', 'receive-new-message', 'other-string'],
      upsertEvent: ['absent', 'numeric', 'message-upsert', 'other-string'],
    };
    for (const [key, allowed] of Object.entries(labels))
      if (typeof row[key] === 'string' && allowed.includes(row[key] as string))
        this.sdkDiagnostics[key] = row[key] as string;
    for (const key of ['fiberAvailable', 'sameInstance', 'subscribed'])
      if (typeof row[key] === 'boolean') this.sdkDiagnostics[key] = row[key] as boolean;
    for (const key of ['received', 'upserted', 'empty', 'duplicate', 'cloneFailed', 'bridgeFailed'])
      if (
        typeof row[key] === 'number' &&
        Number.isSafeInteger(row[key]) &&
        (row[key] as number) >= 0
      )
        this.sdkDiagnostics[key] = row[key] as number;
    if (row.subscribed === true) {
      ++this.documentRevision;
      this.sdkDiagnostics.document = 'present';
    }
  }
  listeningMode(): 'smart' | 'compat' | null {
    return this.mode;
  }
  constructor(
    private page: Page,
    private self: string,
    private check: () => void,
    private onMessage: (message: DouyinMessage) => Promise<void>,
    private onPeers: (peers: DouyinPeer[]) => Promise<void>,
    private pause: (
      minimum?: number,
      maximum?: number,
      phase?: CollectionWaitPhase,
    ) => Promise<void> = async () => {},
    private diagnostics?: DouyinChatDiagnostics,
    private readiness?: DouyinChatReadiness,
    private recordRoster?: (fields: Record<string, string | number | boolean | null>) => void,
    private readonly inboxCheck?: () => Promise<void>,
  ) {}
  private step<T>(phase: ChatPhase, operation: () => Promise<T>): Promise<T> {
    return this.diagnostics ? this.diagnostics.step(phase, operation) : operation();
  }
  private assert(): void {
    if (this.closed || this.page.isClosed()) throw new Error('DOUYIN_CHAT_CLOSED');
    if (this.failure) throw this.failure;
    this.check();
    this.sendCheck?.();
  }
  private assertRecipientPage(secUid: string, navigation?: number): void {
    this.assert();
    this.readiness?.signal.throwIfAborted();
    if (this.readiness && this.readiness.remaining() <= 0) throw new Error('SEND_EXPIRED');
    if (navigation !== undefined && navigation !== this.navigationRevision) {
      this.diagnostics?.record('entry_lookup', 'observed', { profile_document: 'navigation-race' });
      throw new Error('PLATFORM_RECIPIENT_UNCONFIRMED');
    }
    if (this.recipientProfileLeft || !isRecipientProfile(this.page.url(), secUid)) {
      this.diagnostics?.record('entry_lookup', 'observed', { profile_document: 'path-mismatch' });
      throw new Error('PLATFORM_RECIPIENT_UNCONFIRMED');
    }
  }
  private async establishRecipientDocument(secUid: string, navigation: number): Promise<void> {
    this.assertRecipientPage(secUid, navigation);
    const name = `${this.state}_profile_${randomUUID()}`;
    this.recipientDocument = name;
    const timeout = Math.min(2000, this.readiness?.remaining() ?? 2000);
    if (timeout <= 0) throw new Error('SEND_EXPIRED');
    const installed = this.page.evaluate((key) => {
      (globalThis as unknown as Record<string, unknown>)[key] = document;
    }, name);
    // A browser evaluation can finish after cancellation or timeout. Retired markers
    // are removed again on late completion; they never resume recipient entry.
    void installed
      .then(
        () => {
          if (this.recipientDocument !== name) return this.removeRecipientDocument(name);
        },
        () => {},
      )
      .catch(() => {});
    await boundedOperation(
      installed,
      timeout,
      'PLATFORM_RECIPIENT_UNCONFIRMED',
      this.readiness?.signal,
    );
    // A navigation while installing the marker must never establish a replacement document.
    this.assertRecipientPage(secUid, navigation);
  }
  private async verifyRecipientDocument(secUid: string, budget?: () => number): Promise<number> {
    const deadline = performance.now() + 2000;
    const remaining =
      budget ??
      (() => {
        const left = Math.min(
          deadline - performance.now(),
          this.readiness?.remaining() ?? Infinity,
        );
        if (left <= 0) throw new Error('PLATFORM_RECIPIENT_UNCONFIRMED');
        return left;
      });
    const name = this.recipientDocument;
    if (!name) throw new Error('PLATFORM_RECIPIENT_UNCONFIRMED');
    let rechecking = false;
    while (true) {
      this.assertRecipientPage(secUid);
      const navigation = this.navigationRevision;
      const timeout = remaining();
      const sameDocument = await boundedOperation(
        this.page.evaluate(
          (key) => (globalThis as unknown as Record<string, unknown>)[key] === document,
          name,
        ),
        timeout,
        'PLATFORM_RECIPIENT_UNCONFIRMED',
        this.readiness?.signal,
      );
      this.assertRecipientPage(secUid);
      remaining();
      if (!sameDocument || this.recipientDocument !== name) {
        this.diagnostics?.record('entry_lookup', 'observed', { profile_document: 'missing' });
        throw new Error('PLATFORM_RECIPIENT_UNCONFIRMED');
      }
      // A query/hash update on the same profile can race the read. Require the
      // original document marker again on the latest navigation before acting.
      if (navigation === this.navigationRevision) {
        if (rechecking)
          this.diagnostics?.record('entry_lookup', 'observed', {
            profile_document: 'same-document-rechecked',
          });
        return navigation;
      }
      rechecking = true;
    }
  }
  private async releaseRecipientDocument(): Promise<void> {
    const name = this.recipientDocument;
    this.recipientDocument = null;
    if (name) await this.removeRecipientDocument(name);
  }
  private async removeRecipientDocument(name: string): Promise<void> {
    const remaining = this.readiness?.remaining() ?? 250;
    if (this.page.isClosed() || this.readiness?.signal.aborted || remaining <= 0) return;
    await boundedOperation(
      this.page.evaluate((key) => {
        delete (globalThis as unknown as Record<string, unknown>)[key];
      }, name),
      Math.min(250, remaining),
      'DOUYIN_DOCUMENT_CLEANUP_TIMEOUT',
      this.readiness?.signal,
    ).catch(() => {});
  }
  private profileMessageButton(): Locator {
    return this.page
      .locator('#user_detail_element')
      .getByRole('button', { name: '私信', exact: true })
      .filter({ visible: true });
  }
  private async waitRecipientEntry(
    secUid: string,
    button: Locator,
    observe: (count: number) => void,
  ): Promise<number> {
    const started = performance.now();
    const deadline = started + Math.min(5000, this.readiness?.remaining() ?? 5000);
    const budget = () => {
      this.assertRecipientPage(secUid);
      const left = Math.min(deadline - performance.now(), this.readiness?.remaining() ?? Infinity);
      if (left <= 0) throw new Error('PLATFORM_RECIPIENT_UNCONFIRMED');
      return left;
    };
    const bounded = <T>(operation: () => Promise<T>) => {
      const left = budget();
      return boundedOperation(
        operation(),
        left,
        'PLATFORM_RECIPIENT_UNCONFIRMED',
        this.readiness?.signal,
      );
    };
    let lastObservation = '';
    let substep = 'readiness_check';
    try {
      while (true) {
        substep = 'readiness_check';
        if (this.readiness) await bounded(() => this.readiness!.check());
        substep = 'document_check';
        await this.verifyRecipientDocument(secUid, budget);
        substep = 'button_count';
        const count = await bounded(() => button.count());
        observe(count);
        substep = 'document_check';
        await this.verifyRecipientDocument(secUid, budget);
        substep = 'button_enabled';
        const enabled = count === 1 && (await bounded(() => button.isEnabled()));
        const observation = `${count}:${enabled}`;
        if (observation !== lastObservation) {
          lastObservation = observation;
          this.diagnostics?.record('entry_lookup', 'observed', {
            count,
            entry_enabled: enabled,
          });
        }
        if (count > 1) throw new Error('PLATFORM_RECIPIENT_UNCONFIRMED');
        if (enabled) {
          substep = 'document_check';
          return await this.verifyRecipientDocument(secUid, budget);
        }
        substep = 'entry_wait';
        await delay(Math.min(100, budget()), undefined, { signal: this.readiness?.signal });
      }
    } catch (error) {
      this.diagnostics?.record(
        'entry_lookup',
        'failed',
        {
          entry_wait_step: substep,
          elapsed_ms: Math.round(performance.now() - started),
          remaining_ms: Math.max(
            0,
            Math.round(
              Math.min(deadline - performance.now(), this.readiness?.remaining() ?? Infinity),
            ),
          ),
        },
        error,
      );
      throw error;
    }
  }
  private inbox(
    action: DouyinInboxArgs['action'],
    recipient: { secUid: string; uid: string; conversationId?: string },
    documentKey: string,
    remaining: number,
  ): Promise<DouyinInboxResult> {
    const expected = this.inboxSelection?.id ?? recipient.conversationId;
    const args: DouyinInboxArgs = {
      action,
      self: this.self,
      peer: recipient.uid,
      secUid: recipient.secUid,
      documentKey,
      deadline: Date.now() + Math.floor(remaining),
      editorSelector: inputSelector,
      ...(isDouyinDirectConversation(expected, this.self, recipient.uid) ? { expected } : {}),
    };
    return this.page.evaluate(
      `${DOUYIN_INBOX_ENTRY_SOURCE}(${JSON.stringify(args)}, ${isDouyinDirectConversation.toString()}, ${douyinConversationPropIds.toString()})`,
    );
  }
  private inboxPeer(recipient: { secUid: string; uid?: string }): DouyinPeer | null {
    const candidates = this.bufferedPeers.filter((peer) => peer.secUid === recipient.secUid);
    const peer = candidates[0];
    if (
      !peer ||
      (recipient.uid !== undefined && peer.uid !== recipient.uid) ||
      candidates.some((candidate) => candidate.uid !== peer.uid) ||
      this.bufferedPeers.some(
        (candidate) => candidate.uid === peer.uid && candidate.secUid !== peer.secUid,
      )
    )
      return null;
    const ids = new Set(
      candidates
        .map((candidate) => candidate.conversationId)
        .filter((id) => isDouyinDirectConversation(id, this.self, peer.uid)),
    );
    if (ids.size > 1) return null;
    const { conversationId: _conversation, ...identity } = peer;
    const [conversationId] = ids;
    return conversationId ? { ...identity, conversationId } : identity;
  }
  private async waitRecipientComposer(
    recipient: { secUid: string; uid?: string },
    deadline: number,
    allowProfileReentry: boolean,
  ): Promise<void> {
    const { secUid } = recipient;
    const started = performance.now();
    const budget = () => {
      this.assertRecipientPage(secUid);
      const left = Math.min(deadline - performance.now(), this.readiness?.remaining() ?? Infinity);
      if (left <= 0) throw new Error('PLATFORM_MESSAGE_INPUT_UNAVAILABLE');
      return left;
    };
    const bounded = <T>(operation: () => Promise<T>) => {
      const left = budget();
      return boundedOperation(
        operation(),
        left,
        'PLATFORM_MESSAGE_INPUT_UNAVAILABLE',
        this.readiness?.signal,
      );
    };
    const editor = this.page.locator(inputSelector).filter({ visible: true });
    const panel = this.page.locator(rosterPanelSelector).filter({ visible: true });
    let previous = '';
    let previousInbox = '';
    let stalledSince: number | null = null;
    try {
      while (true) {
        budget();
        if (this.readiness) await bounded(() => this.readiness!.check());
        await this.verifyRecipientDocument(secUid, budget);
        const count = await bounded(() => editor.count());
        if (count > 1) throw new Error('PLATFORM_MESSAGE_INPUT_UNAVAILABLE');
        const editable = count === 1 && (await bounded(() => editor.isEditable()));
        await this.verifyRecipientDocument(secUid, budget);
        const observation = `${count}:${editable}`;
        if (observation !== previous) {
          previous = observation;
          this.diagnostics?.record('input_lookup', 'observed', {
            input_observation: 'preparation',
            count,
            input_editable: editable,
            elapsed_ms: Math.round(performance.now() - started),
          });
        }
        // A visible inbox alone is not a prepared conversation. Do not reserve
        // the send intent until an editor in the checked document is ready.
        // sendInternal must still check it again at the send boundary.
        if (editable && !this.inboxSelection) return;
        const documentKey = this.recipientDocument;
        if (!documentKey) throw new Error('PLATFORM_RECIPIENT_UNCONFIRMED');
        const peer = this.inboxPeer(recipient);
        let inboxState: DouyinInboxResult['state'] | 'waiting-identity' = 'waiting-identity';
        let rowCounts = {};
        if (peer && (count === 0 || editable)) {
          const selected = this.inboxSelection;
          if (selected && selected.uid !== peer.uid)
            throw new Error('PLATFORM_RECIPIENT_UNCONFIRMED');
          if (!selected || editable) {
            const result = await bounded(() =>
              this.inbox(selected ? 'verify' : 'open', peer, documentKey, Math.min(750, budget())),
            );
            await this.verifyRecipientDocument(secUid, budget);
            inboxState = result.state;
            if ('visibleRows' in result)
              rowCounts = {
                inbox_visible_rows: result.visibleRows,
                inbox_identified_rows: result.identifiedRows,
              };
            if (result.state === 'opened') this.inboxSelection = { id: result.id, uid: peer.uid };
          }
        }
        if (inboxState !== previousInbox) {
          previousInbox = inboxState;
          this.diagnostics?.record('entry_probe', 'observed', {
            inbox_entry_state: inboxState,
            ...rowCounts,
          });
        }
        if (inboxState === 'confirmed') return;
        if (
          allowProfileReentry &&
          !this.inboxSelection &&
          count === 0 &&
          (inboxState === 'row-identity-unavailable' ||
            inboxState === 'waiting' ||
            (inboxState === 'waiting-identity' && (await bounded(() => panel.count())) === 1))
        ) {
          stalledSince ??= performance.now();
          if (
            performance.now() - stalledSince >= inboxStallBeforeReentry &&
            (this.readiness?.remaining() ?? Infinity) >= DOUYIN_INBOX_REENTRY_MIN_REMAINING_MS
          )
            throw new DouyinInboxReentryNeeded();
        } else stalledSince = null;
        await delay(Math.min(250, budget()), undefined, { signal: this.readiness?.signal });
      }
    } catch (error) {
      if (this.readiness)
        await this.observeInputStructure(
          'failed',
          this.readiness.signal,
          this.readiness.remaining(),
        );
      throw error;
    }
  }
  private async observeInputStructure(
    stage: 'start' | 'failed',
    signal: AbortSignal,
    remaining: number,
  ): Promise<void> {
    if (!this.diagnostics || signal.aborted || remaining <= 0) return;
    try {
      const fields = await boundedOperation(
        this.page.evaluate(() => {
          const visible = (element: Element) => {
            const style = getComputedStyle(element);
            const rect = element.getBoundingClientRect();
            return (
              style.visibility !== 'hidden' &&
              style.visibility !== 'collapse' &&
              rect.width > 0 &&
              rect.height > 0
            );
          };
          const count = (root: ParentNode, selector: string, onlyVisible = false) =>
            Math.min(
              10000,
              [...root.querySelectorAll(selector)].filter(
                (element) => !onlyVisible || visible(element),
              ).length,
            );
          const panels = [...document.querySelectorAll('[data-e2e="im-dialog"]')].filter(visible);
          const panel = panels.length === 1 ? panels[0] : undefined;
          const selector = 'div[data-e2e="msg-input"] [contenteditable="true"]';
          return {
            document_complete: document.readyState === 'complete',
            panels: count(document, '[data-e2e="im-dialog"]'),
            visible_panels: Math.min(10000, panels.length),
            input_roots: count(document, '[data-e2e="msg-input"]'),
            visible_input_roots: count(document, '[data-e2e="msg-input"]', true),
            input_self_editors: count(
              document,
              '[data-e2e="msg-input"][contenteditable="true"]',
              true,
            ),
            input_descendant_editors: count(
              document,
              '[data-e2e="msg-input"] [contenteditable="true"]',
              true,
            ),
            input_matches: count(document, selector),
            visible_input_matches: count(document, selector, true),
            panel_input_roots: panel ? count(panel, '[data-e2e="msg-input"]', true) : 0,
            panel_input_self_editors: panel
              ? count(panel, '[data-e2e="msg-input"][contenteditable="true"]', true)
              : 0,
            panel_input_descendant_editors: panel
              ? count(panel, '[data-e2e="msg-input"] [contenteditable="true"]', true)
              : 0,
            panel_input_matches: panel ? count(panel, selector, true) : 0,
            panel_editable_elements: panel
              ? count(panel, '[contenteditable]:not([contenteditable="false"])', true)
              : 0,
            panel_textareas: panel ? count(panel, 'textarea', true) : 0,
            panel_textboxes: panel ? count(panel, '[role="textbox"]', true) : 0,
            panel_iframes: panel ? count(panel, 'iframe', true) : 0,
          };
        }),
        Math.min(250, remaining),
        'DOUYIN_INPUT_OBSERVATION_UNAVAILABLE',
        signal,
      );
      if (!signal.aborted)
        this.diagnostics.record('input_lookup', 'observed', {
          input_observation: stage,
          observation_status: 'observed',
          ...fields,
        });
    } catch {
      if (!signal.aborted)
        this.diagnostics.record('input_lookup', 'observed', {
          input_observation: stage,
          observation_status: 'unavailable',
        });
    }
  }
  private captureUsers = (response: Response): void => {
    const url = new URL(response.url());
    if (
      url.origin !== 'https://www.douyin.com' ||
      !(
        url.pathname === '/aweme/v1/web/im/user/info/' ||
        (this.sourceRecipient &&
          url.pathname === '/aweme/v1/web/user/profile/other/' &&
          url.searchParams.get('sec_user_id') === this.sourceRecipient.secUid)
      ) ||
      response.status() !== 200
    )
      return;
    const navigation = this.navigationRevision;
    const pending = (async () => {
      this.assert();
      if (Number(response.headers()['content-length'] ?? 0) > 2_000_000)
        throw new Error('PLATFORM_RESPONSE_TOO_LARGE');
      let body: Buffer;
      try {
        body = await response.body();
      } catch (error) {
        // Chromium can discard an old document's response during navigation.
        // Only that specific body-read failure is disposable; the current
        // recipient still needs fresh, matching identity evidence below.
        if (
          navigation !== this.navigationRevision &&
          error instanceof Error &&
          /(?:No resource with given identifier found|No data found for resource with given identifier)/.test(
            error.message,
          )
        ) {
          this.assert();
          this.diagnostics?.record('peer_capture', 'observed', {
            profile_document: 'navigation-race',
          });
          return;
        }
        throw error;
      }
      if (body.length > 2_000_000) throw new Error('PLATFORM_RESPONSE_TOO_LARGE');
      this.assert();
      if (navigation !== this.navigationRevision) return;
      this.countReceive('peerResponses');
      const value = JSON.parse(body.toString('utf8')) as Record<string, unknown>;
      const peers = (
        url.pathname === '/aweme/v1/web/user/profile/other/'
          ? value.status_code === 0
            ? douyinPeers({ status_code: 0, data: [value.user] }).filter(
                (peer) =>
                  peer.secUid === this.sourceRecipient?.secUid &&
                  (!this.sourceRecipient.uid || peer.uid === this.sourceRecipient.uid),
              )
            : []
          : douyinPeers(value)
      ).map((peer) => {
        const parts = peer.conversationId?.split(':');
        if (
          !parts ||
          parts.length !== 4 ||
          !(
            (parts[2] === this.self && parts[3] === peer.uid) ||
            (parts[3] === this.self && parts[2] === peer.uid)
          )
        ) {
          const { conversationId: _conversation, ...identity } = peer;
          return identity;
        }
        return peer;
      });
      this.countReceive('parsedPeers', peers.length);
      this.recordRoster?.({ state: 'batch', count: peers.length });
      if (!this.mode) {
        if (this.bufferedPeers.length + peers.length > 10000)
          throw new Error('DOUYIN_IM_BUFFER_FULL');
        this.bufferedPeers.push(...peers);
        return;
      }
      for (const peer of peers) this.peers.set(peer.uid, peer);
      await this.onPeers(peers);
    })()
      .catch((error: unknown) => {
        this.diagnostics?.record('peer_capture', 'failed', {}, error);
        this.failure = error;
      })
      .finally(() => this.pending.delete(pending));
    this.pending.add(pending);
  };
  async start(
    synchronizeRoster = false,
    recipient?: { secUid: string; uid?: string },
    allowProfileReentry = false,
  ): Promise<void> {
    return this.step('chat_start', () =>
      this.startInternal(synchronizeRoster, recipient, allowProfileReentry),
    );
  }
  private async startInternal(
    synchronizeRoster: boolean,
    recipient: { secUid: string; uid?: string } | undefined,
    allowProfileReentry: boolean,
  ): Promise<void> {
    this.assert();
    if (this.started) return;
    this.started = true;
    if (recipient && !/^[A-Za-z0-9_-]{10,256}$/.test(recipient.secUid))
      throw new Error('PLATFORM_RECIPIENT_UNCONFIRMED');
    this.sourceRecipient = recipient ?? null;
    await this.step('binding', () =>
      this.page.exposeBinding(this.bridge, async (source, raw: unknown, diagnostics?: unknown) => {
        if (
          source.page !== this.page ||
          source.frame !== this.page.mainFrame() ||
          new URL(source.frame.url()).origin !== 'https://www.douyin.com'
        )
          return;
        this.assert();
        if (raw === undefined && diagnostics !== undefined) {
          this.observeSdk(diagnostics);
          return;
        }
        this.countReceive('bridge');
        this.observeShape(raw);
        const parse = this.inboxCheck ? inboxMessages : douyinMessages;
        const messages = parse(raw, this.self, (reason) => this.countReceive(reason));
        this.countReceive('parsed', messages.length);
        this.countReceive(
          'parsedInbound',
          messages.filter((message) => message.direction === 'in').length,
        );
        // SDK subscription can emit before evaluate() returns. Its ACK must
        // still wait for SQLite, rather than acknowledge an in-memory buffer.
        await this.capture(messages);
      }),
    );
    this.page.on('response', this.captureUsers);
    this.page.on('framenavigated', this.observeNavigation);
    let entryStage = recipient ? 'recipient-navigation' : 'inbox-entry';
    const entryStarted = performance.now();
    let recipientButtons: number | null = null;
    let composerDeadline = Infinity;
    let clearOpening: (() => void) | undefined;
    try {
      try {
        if (recipient) {
          await this.step('profile_navigation', () =>
            this.page.goto(
              `https://www.douyin.com/user/${encodeURIComponent(recipient.secUid)}?from_tab_name=main`,
              { waitUntil: 'domcontentloaded', timeout: 10000 },
            ),
          );
          const navigation = this.navigationRevision;
          await this.establishRecipientDocument(recipient.secUid, navigation);
          await this.step('profile_settle', () => this.pause(3000, 4000, '打开私信前'));
          const button = this.profileMessageButton();
          entryStage = 'recipient-entry';
          await this.step('entry_lookup', async () => {
            try {
              await this.waitRecipientEntry(recipient.secUid, button, (count) => {
                recipientButtons = count;
              });
            } finally {
              if (recipientButtons !== null)
                this.diagnostics?.record('entry_lookup', 'observed', { count: recipientButtons });
            }
          });
          await this.step('entry_settle', () => this.pause(500, 1500, '打开私信前'));
          await this.step('entry_click', async () => {
            await this.waitRecipientEntry(recipient.secUid, button, (count) => {
              recipientButtons = count;
            });
            this.assertRecipientPage(recipient.secUid);
            const editorCount = await boundedOperation(
              this.page.locator(inputSelector).filter({ visible: true }).count(),
              Math.min(2000, this.readiness?.remaining() ?? 2000),
              'PLATFORM_RECIPIENT_UNCONFIRMED',
              this.readiness?.signal,
            );
            // An editor already on screen could belong to a previous chat.
            if (editorCount !== 0) throw new Error('PLATFORM_RECIPIENT_UNCONFIRMED');
            const checkedNavigation = await this.verifyRecipientDocument(recipient.secUid);
            this.assertRecipientPage(recipient.secUid, checkedNavigation);
            const timeout = Math.min(5000, this.readiness?.remaining() ?? 5000);
            if (timeout <= 0) throw new Error('SEND_EXPIRED');
            await boundedOperation(
              button.click({ timeout }),
              timeout,
              'DOUYIN_IM_ENTRY_UNAVAILABLE',
              this.readiness?.signal,
            );
            this.diagnostics?.record('entry_click', 'observed', {
              entry_target: 'profile-private-message',
            });
          });
          composerDeadline =
            performance.now() +
            Math.min(recipientComposerTimeout, this.readiness?.remaining() ?? Infinity);
          clearOpening = showCollectionCountdown(this.page, null, '正在打开私信');
        } else
          await this.step('entry_click', async () => {
            await this.page
              .locator(openMessages)
              .filter({ visible: true })
              .first()
              .click({ timeout: 8000 });
            this.diagnostics?.record('entry_click', 'observed', { entry_target: 'header-inbox' });
          });
      } catch (error) {
        const opened = new URL(this.page.url());
        console.info(
          'DOUYIN_CHAT_ENTRY_FAILED',
          JSON.stringify({
            at: new Date().toISOString(),
            stage: entryStage,
            elapsed_ms: Math.round(performance.now() - entryStarted),
            timeout: error instanceof Error && error.name === 'TimeoutError',
            code:
              error instanceof Error && /^[A-Z_][A-Z0-9_]{0,100}$/.test(error.message)
                ? error.message
                : 'BROWSER_OPERATION_ERROR',
            expected_origin: opened.origin === 'https://www.douyin.com',
            expected_recipient_path:
              recipient !== undefined && opened.pathname === `/user/${recipient.secUid}`,
            recipient_buttons: recipientButtons,
          }),
        );
        this.assert();
        if (!(error instanceof Error) || error.name !== 'TimeoutError') throw error;
        throw new Error('DOUYIN_IM_ENTRY_UNAVAILABLE', { cause: error });
      }
      this.assert();
      const entryPanels = this.page.locator(rosterPanelSelector);
      await this.step('entry_probe', async () => {
        const panels = await entryPanels.count();
        const visible_panels = await entryPanels.filter({ visible: true }).count();
        this.diagnostics?.record('entry_probe', 'observed', { panels, visible_panels });
        this.recordRoster?.({
          state: 'entry',
          panels,
          visible_panels,
        });
      });
      try {
        const attachBudget = Math.min(
          15000,
          composerDeadline - performance.now(),
          this.readiness?.remaining() ?? Infinity,
        );
        if (attachBudget <= 0) throw new Error('PLATFORM_MESSAGE_INPUT_UNAVAILABLE');
        await this.step('sdk_attach', () =>
          boundedOperation(
            this.page.evaluate(
              `(${ATTACH_DOUYIN_IM_SDK_SOURCE})(${JSON.stringify({
                bridgeName: this.bridge,
                stateName: this.state,
                timeout: attachBudget,
              })})`,
            ),
            attachBudget,
            'DOUYIN_IM_SDK_UNAVAILABLE',
            this.readiness?.signal,
          ),
        );
      } catch (error) {
        const codes = [
          'DOUYIN_IM_SDK_UNAVAILABLE',
          'DOUYIN_IM_EVENT_UNAVAILABLE',
          'DOUYIN_IM_BUS_UNAVAILABLE',
        ];
        const code =
          error instanceof Error ? codes.find((value) => error.message.includes(value)) : undefined;
        if (code) throw new Error(code, { cause: error });
        throw error;
      }
      if (recipient)
        await this.step('input_lookup', () =>
          this.waitRecipientComposer(recipient, composerDeadline, allowProfileReentry),
        );
      clearOpening?.();
      clearOpening = undefined;
      this.assert();
      this.mode = 'smart';
      // A finite send needs the target's identity, not completion of every
      // background roster response. A response body can remain pending even
      // after the composer and SDK are ready, including past task cancellation.
      if (!recipient) await Promise.all(this.pending);
      const flushPeers = async () => {
        this.assert();
        const peers = this.bufferedPeers.splice(0);
        if (peers.length) {
          await this.onPeers(peers);
          this.assert();
          for (const peer of peers) this.peers.set(peer.uid, peer);
        }
      };
      // Reception is already durable while a large roster is being loaded.
      if (recipient) {
        await this.step('peer_verify', async () => {
          this.assertRecipientPage(recipient.secUid);
          const timeout = Math.min(5000, this.readiness?.remaining() ?? 5000);
          const until = performance.now() + timeout;
          this.diagnostics?.record('peer_verify', 'observed', {
            pending_captures: this.pending.size,
            buffered_peers: this.bufferedPeers.length,
          });
          await boundedOperation(
            (async () => {
              await flushPeers();
              this.assertRecipientPage(recipient.secUid);
              while (!this.peer(recipient.secUid) && performance.now() < until) {
                this.assertRecipientPage(recipient.secUid);
                if (this.readiness) await this.readiness.check();
                await delay(100, undefined, { signal: this.readiness?.signal });
              }
              this.assertRecipientPage(recipient.secUid);
              const resolved = performance.now() < until ? this.peer(recipient.secUid) : null;
              if (!resolved || (recipient.uid && resolved.uid !== recipient.uid))
                throw new Error('PLATFORM_RECIPIENT_UNCONFIRMED');
              // Only an exact uid/sec_uid mapping can authorize the send.
              this.sourceRecipient = { secUid: resolved.secUid, uid: resolved.uid };
            })(),
            timeout,
            'PLATFORM_RECIPIENT_UNCONFIRMED',
            this.readiness?.signal,
          );
        });
      } else {
        await flushPeers();
        if (synchronizeRoster) await this.loadRoster();
      }
      if (synchronizeRoster && !this.inboxCheck) await this.syncHistory();
      await this.step('document_remember', async () => {
        await this.rememberDocument();
        if (recipient) await this.verifyRecipientDocument(recipient.secUid);
      });
    } catch (error) {
      this.diagnostics?.record('chat_start', 'failed', {}, error);
      await this.stop();
      throw error;
    } finally {
      clearOpening?.();
      if (!this.inboxSelection) await this.releaseRecipientDocument();
    }
  }
  /** Load the site's list without selecting a conversation or marking it read. */
  private async loadRoster(): Promise<void> {
    this.rosterStatus = 'loading';
    this.recordRoster?.({ state: 'loading' });
    const until = performance.now() + 90000;
    let previousDiagnostic = '';
    while (performance.now() < until) {
      this.assert();
      // The dialog may be portalled outside im-entry. Stay inside the checked
      // Douyin document and require one visible dialog before reading or scrolling.
      const panels = this.page.locator(rosterPanelSelector);
      const visiblePanels = panels.filter({ visible: true });
      const panel = visiblePanels.first();
      const diagnostic = {
        panels: await panels.count(),
        visible_panels: await visiblePanels.count(),
        end_markers: 0,
        visible_end_markers: 0,
        scrollable: 0,
        scroll_moved: 0,
      };
      if (diagnostic.visible_panels === 1) {
        const end = panel.getByText(/暂时没有更多了|暂无私信|没有更多了/);
        diagnostic.end_markers = await end.count();
        diagnostic.visible_end_markers = await end.filter({ visible: true }).count();
        const done = diagnostic.visible_end_markers > 0;
        if (done) {
          await Promise.all(this.pending);
          this.assert();
          this.rosterStatus = 'complete';
          this.recordRoster?.({ state: 'complete', count: this.peers.size });
          return;
        }
        const scroll = await panel.evaluate((root) => {
          const candidates = [root, ...root.querySelectorAll<HTMLElement>('*')];
          const scrollable = candidates.filter((element) => {
            const style = getComputedStyle(element);
            return (
              element.getClientRects().length > 0 &&
              element.scrollHeight > element.clientHeight &&
              // Custom scrollbars use hidden overflow but remain programmatically
              // scrollable, as in the reference's scrollTo(list.scrollHeight).
              /auto|scroll|hidden/.test(style.overflowY)
            );
          });
          let moved = 0;
          for (const element of scrollable) {
            const before = element.scrollTop;
            element.scrollTop = element.scrollHeight;
            if (element.scrollTop !== before) moved++;
          }
          return { scrollable: scrollable.length, moved };
        });
        diagnostic.scrollable = scroll.scrollable;
        diagnostic.scroll_moved = scroll.moved;
      }
      // Fixed DOM counts only: no contacts, message text, attributes or credentials.
      const signature = JSON.stringify(diagnostic);
      if (signature !== previousDiagnostic) {
        this.recordRoster?.({ state: 'dom', ...diagnostic });
        previousDiagnostic = signature;
      }
      await delay(1000);
    }
    this.rosterStatus = 'incomplete';
    this.recordRoster?.({
      state: 'incomplete',
      count: this.peers.size,
      code: 'DOUYIN_IM_ROSTER_INCOMPLETE',
    });
    // Roster completeness is distinct from subscription health. Keep reception.
  }
  /** Import loaded SDK history through the same durable capture boundary as live messages. */
  async syncHistory(conversation = '', current: () => boolean = () => true): Promise<void> {
    this.assert();
    if (!current()) throw new Error('CHAT_AUTHORIZATION_LOST');
    if (this.mode !== 'smart' || this.sending) return;
    if (this.historyFlight) {
      await this.historyFlight;
      this.assert();
      if (!current()) throw new Error('CHAT_AUTHORIZATION_LOST');
    }
    if (performance.now() - (this.historyReadAt.get(conversation) ?? -Infinity) < 30000) return;
    const pending = (async () => {
      for (let offset = 0; offset < 10000; offset += 5) {
        this.assert();
        if (!current()) throw new Error('CHAT_AUTHORIZATION_LOST');
        const result = (await this.page.evaluate(
          `(${READ_DOUYIN_IM_HISTORY_SOURCE})(${JSON.stringify({ stateName: this.state, conversation, offset })})`,
        )) as { status: string; messages: unknown[]; conversations?: string[]; more: boolean };
        this.assert();
        if (!current()) throw new Error('CHAT_AUTHORIZATION_LOST');
        if (
          !['supported', 'unavailable', 'read-failed'].includes(result.status) ||
          !Array.isArray(result.messages) ||
          result.messages.length > 2000
        )
          throw new Error('DOUYIN_HISTORY_INVALID');
        this.historyStatus = result.status;
        const peers: DouyinPeer[] = [];
        for (const conversationId of result.conversations ?? []) {
          const parts = conversationId.split(':');
          if (parts.length !== 4) continue;
          const uid = parts[2] === this.self ? parts[3] : parts[3] === this.self ? parts[2] : '';
          const peer = uid ? this.peers.get(uid) : undefined;
          if (!peer) continue;
          const updated = { ...peer, conversationId };
          this.peers.set(peer.uid, updated);
          peers.push(updated);
        }
        if (peers.length) await this.onPeers(peers);
        if (result.status !== 'supported' && !result.conversations?.length) break;
        const messages = douyinMessages(result.messages, this.self)
          .filter((message) => !conversation || message.conversationId === conversation)
          .map((message) => ({ ...message, historical: true }));
        this.countReceive('historyParsed', messages.length);
        await this.capture(messages);
        if (!result.more) break;
      }
      this.historyReadAt.set(conversation, performance.now());
      if (this.historyReadAt.size > 101)
        this.historyReadAt.delete(this.historyReadAt.keys().next().value!);
    })();
    this.historyFlight = pending;
    this.pending.add(pending);
    try {
      await pending;
    } finally {
      this.pending.delete(pending);
      if (this.historyFlight === pending) this.historyFlight = null;
    }
  }
  async syncInboxHistory(positions: Record<string, string>) {
    if (!this.inboxCheck || this.mode !== 'smart') throw new Error('DOUYIN_HISTORY_INVALID');
    const seen: DouyinMessage[] = [];
    let status: HistoryStatus = this.rosterStatus === 'complete' ? 'complete' : 'partial';
    let read = false;
    const until = performance.now() + 30_000;
    for (let offset = 0; offset < 10000; offset += 5) {
      this.assert();
      if (performance.now() >= until) { status = 'partial'; break; }
      let result: {status: string; messages: unknown[]; more: boolean; partial?: boolean};
      try {
        result = await boundedOperation(this.page.evaluate(
          `(${READ_DOUYIN_IM_HISTORY_SOURCE})(${JSON.stringify({stateName:this.state, offset, inbox:true})})`,
        ), Math.max(1, until-performance.now()), 'DOUYIN_HISTORY_TIMEOUT', this.readiness?.signal) as typeof result;
      } catch {
        this.assert();
        status = read ? 'partial' : 'failed';
        break;
      }
      this.assert();
      if (result.status !== 'supported' || !Array.isArray(result.messages) || result.messages.length > 500) {
        status = read || result.status === 'limit' ? 'partial' : result.status === 'unavailable' ? 'unavailable' : 'failed';
        break;
      }
      read = true;
      if (result.partial) status = 'partial';
      const messages = inboxMessages(result.messages, this.self, reason => {
        if (!['not_direct','self_membership','conversation_shape'].includes(reason)) status = 'partial';
      }).sort((left, right) => (left.timestamp ?? '').localeCompare(right.timestamp ?? ''));
      for (const message of messages) {
        message.historical = true;
        if (Object.hasOwn(positions, message.conversationId) && positions[message.conversationId] === message.serverId)
          seen.push({...message, text:''});
      }
      await this.capture(messages);
      if (!result.more) break;
    }
    return inboxHistoryResult(status, positions, seen);
  }

  private capture(messages: DouyinMessage[]): Promise<void> {
    const pending = this.captureTail.then(async () => {
      this.assert();
      if (this.inboxCheck && messages.length) await this.inboxCheck();
      for (const message of messages) {
        for (const receipt of this.receipts) receipt(message);
        // Only server-issued IDs can prove acceptance. An unacknowledged SDK echo
        // with a client ID is not a successful send or a new inbound business fact.
        if (!message.serverId) {
          this.countReceive('pendingWithoutServerId');
          continue;
        }
        const key = `${message.conversationId}:${message.serverId}`;
        if (!this.inboxCheck && this.seen.has(key)) {
          this.countReceive('duplicate');
          continue;
        }
        try {
          await this.onMessage(message);
          this.countReceive('captureReturned');
        } catch (error) {
          this.countReceive('captureFailed');
          throw error;
        }
        this.assert();
        if (!this.inboxCheck) {
          this.seen.add(key);
          if (this.seen.size > 2000) this.seen.delete(this.seen.values().next().value!);
        }
      }
    });
    this.pending.add(pending);
    this.captureTail = pending.catch((error: unknown) => {
      this.failure = error;
    });
    void pending.finally(() => this.pending.delete(pending)).catch(() => {});
    return pending;
  }
  private async cleanupSdk(): Promise<void> {
    if (!this.page.isClosed())
      await this.page.evaluate((name) => {
        const state = (globalThis as unknown as Record<string, { cleanup?: () => void }>)[name];
        state?.cleanup?.();
        delete (globalThis as unknown as Record<string, unknown>)[name];
      }, this.state);
  }
  peer(external: string): DouyinPeer | null {
    const matches = [...this.peers.values()].filter(
      (peer) => peer.uid === external || peer.secUid === external,
    );
    return matches.length === 1 ? matches[0]! : null;
  }
  checkStatus(): void {
    this.assert();
  }
  async verifyHealth(): Promise<void> {
    this.assert();
    if (performance.now() < this.nextHealthCheck) return;
    this.nextHealthCheck = performance.now() + 10000;
    const healthy = await this.page.evaluate((name) => {
      const state = (
        globalThis as unknown as Record<
          string,
          {
            active?: boolean;
            failed?: boolean;
            cleanup?: unknown;
          }
        >
      )[name];
      return state?.active === true && state.failed !== true && typeof state.cleanup === 'function';
    }, this.state);
    this.assert();
    if (!healthy) {
      this.failure = new Error('DOUYIN_IM_SUBSCRIPTION_LOST');
      this.assert();
    }
  }
  async send(options: {
    peer: DouyinPeer;
    text: string;
    signal: AbortSignal;
    expiresAt: string;
    prepareEffect(): void | Promise<void>;
    verifyEffect(messageId: string): void | Promise<void>;
    observeClient?(clientId: string, serverId: string | null, conversationId?: string, rejected?: boolean): void;
    rejectEffect?(proof: SendRejection): void | Promise<void>;
    check?(): void;
  }): Promise<string> {
    if (this.inboxCheck) throw new Error('DOUYIN_INBOX_READ_ONLY');
    return this.step('chat_send', () => this.sendInternal(options));
  }
  private async verifyInboxSelection(
    options: Parameters<DouyinChatPage['send']>[0],
  ): Promise<string | null> {
    if (!this.inboxSelection) return null;
    const key = this.recipientDocument;
    const remaining = () =>
      Math.min(
        2000,
        Date.parse(options.expiresAt) - Date.now(),
        this.readiness?.remaining() ?? Infinity,
      );
    if (!key || options.peer.uid !== this.inboxSelection.uid || remaining() <= 0)
      throw new Error('PLATFORM_RECIPIENT_UNCONFIRMED');
    this.assertRecipientPage(options.peer.secUid);
    if (this.readiness)
      await boundedOperation(
        this.readiness.check(),
        remaining(),
        'PLATFORM_RECIPIENT_UNCONFIRMED',
        options.signal,
      );
    const navigation = await this.verifyRecipientDocument(options.peer.secUid, remaining);
    const timeout = remaining();
    if (timeout <= 0) throw new Error('SEND_EXPIRED');
    const result = await boundedOperation(
      this.inbox('verify', options.peer, key, timeout),
      timeout,
      'PLATFORM_RECIPIENT_UNCONFIRMED',
      options.signal,
    );
    this.assertRecipientPage(options.peer.secUid, navigation);
    if (result.state !== 'confirmed') throw new Error('PLATFORM_RECIPIENT_UNCONFIRMED');
    return key;
  }
  private async sendInternal(options: Parameters<DouyinChatPage['send']>[0]): Promise<string> {
    this.assert();
    if (!this.started || this.sending) throw new Error('DOUYIN_CHAT_BUSY');
    if (
      !options.text ||
      options.text.length > 2000 ||
      options.text.includes('\r') ||
      options.text.includes('\n')
    )
      throw new Error('PLATFORM_MESSAGE_INVALID');
    this.sending = true;
    this.sendCheck = () => {
      options.signal.throwIfAborted();
      if (Date.parse(options.expiresAt) <= Date.now()) throw new Error('SEND_EXPIRED');
      options.check?.();
    };
    let unregister = () => {};
    try {
      this.assert();
      // Never select a recipient by nickname. A separately observed uid/sec_uid
      // mapping is required before opening the exact profile in this headed page.
      const selected =
        this.sourceRecipient?.uid === options.peer.uid &&
        this.sourceRecipient.secUid === options.peer.secUid &&
        this.documentReady;
      if (!selected && this.inboxSelection) throw new Error('PLATFORM_RECIPIENT_UNCONFIRMED');
      if (!selected) {
        this.sourceRecipient = { uid: options.peer.uid, secUid: options.peer.secUid };
        this.documentReady = false;
        await this.step('send_navigation', () =>
          this.page.goto(`https://www.douyin.com/user/${encodeURIComponent(options.peer.secUid)}`, {
            waitUntil: 'domcontentloaded',
            timeout: 10000,
          }),
        );
        this.assert();
        const button = this.profileMessageButton();
        await this.step('send_entry', () => button.waitFor({ state: 'visible', timeout: 5000 }));
        if ((await button.count()) !== 1) throw new Error('PLATFORM_RECIPIENT_UNCONFIRMED');
        await this.step('entry_click', async () => {
          await button.click({ timeout: 5000 });
          this.diagnostics?.record('entry_click', 'observed', {
            entry_target: 'profile-private-message',
          });
        });
        await this.step('send_sdk', () =>
          this.page.evaluate(
            `(${ATTACH_DOUYIN_IM_SDK_SOURCE})(${JSON.stringify({
              bridgeName: this.bridge,
              stateName: this.state,
              timeout: 10000,
            })})`,
          ),
        );
        await this.rememberDocument();
      }
      const peer = await this.step('send_recipient', async () => {
        const opened = new URL(this.page.url());
        if (
          opened.origin !== 'https://www.douyin.com' ||
          opened.pathname !== `/user/${options.peer.secUid}`
        )
          throw new Error('PLATFORM_RECIPIENT_UNCONFIRMED');
        const until = performance.now() + 5000;
        while (!this.peer(options.peer.secUid) && performance.now() < until) {
          this.assert();
          await delay(100, undefined, { signal: options.signal });
        }
        const peer = this.peer(options.peer.secUid);
        if (!peer || peer.uid !== options.peer.uid)
          throw new Error('PLATFORM_RECIPIENT_UNCONFIRMED');
        return peer;
      });
      await this.step('send_health', () => this.verifyHealth());
      const editor = this.page.locator(inputSelector).filter({ visible: true });
      await this.step('input_lookup', async () => {
        const remaining = Date.parse(options.expiresAt) - Date.now();
        const until = performance.now() + Math.min(10000, Math.max(0, remaining));
        await this.observeInputStructure(
          'start',
          options.signal,
          Math.min(until - performance.now(), this.readiness?.remaining() ?? Infinity),
        );
        let count = 0;
        while (performance.now() < until) {
          this.sendCheck?.();
          count = await editor.count();
          if (count === 1) break;
          await delay(100, undefined, { signal: options.signal });
        }
        this.diagnostics?.record('input_lookup', 'observed', { count });
        if (count !== 1) {
          await this.observeInputStructure(
            'failed',
            options.signal,
            Math.min(
              Date.parse(options.expiresAt) - Date.now(),
              this.readiness?.remaining() ?? Infinity,
            ),
          );
          this.sendCheck?.();
          throw new Error('PLATFORM_MESSAGE_INPUT_UNAVAILABLE');
        }
      });
      await this.step('input_settle', () => this.pause(1000, 2000, '填写私信前'));
      await this.verifyInboxSelection(options);
      await this.step('input_fill', () => editor.fill(options.text, { timeout: 3000 }));
      await this.step('input_settle', () => this.pause(2000, 6000, '发送前'));
      const inboxDocument = await this.verifyInboxSelection(options);
      this.assert();
      options.signal.throwIfAborted();
      const waitMs = Math.min(10000, Date.parse(options.expiresAt) - Date.now());
      if (!Number.isFinite(waitMs) || waitMs <= 0) throw new Error('SEND_EXPIRED');
      let resolveReceipt!: (id: string) => void;
      const received = new Promise<string>((resolve) => {
        resolveReceipt = resolve;
      });
      const earliest = Date.now() - 2000;
      let prepared = false;
      let pendingClient = '';
      let rejection: SendRejection | null = null;
      let settled = false;
      const observer = (message: DouyinMessage) => {
        if (
          settled ||
          !prepared ||
          message.direction !== 'out' ||
          message.peer !== peer.uid ||
          (this.inboxSelection && message.conversationId !== this.inboxSelection.id) ||
          message.text !== options.text ||
          !message.timestamp ||
          Date.parse(message.timestamp) < earliest
        )
          return;
        if (!message.serverId && message.clientId) {
          if (pendingClient && pendingClient !== message.clientId) {
            this.failure = new Error('PLATFORM_SEND_RESULT_UNKNOWN');
            resolveReceipt('');
            return;
          }
          pendingClient = message.clientId;
          rejection = message.rejection ?? null;
          try {
            options.observeClient?.(pendingClient, null, message.conversationId, !!rejection);
          } catch (error) {
            this.failure = error;
            resolveReceipt('');
            return;
          }
        }
        if (message.serverId && pendingClient && message.clientId === pendingClient) {
          if (message.rejection) {
            this.failure = new Error('PLATFORM_SEND_RESULT_UNKNOWN');
            resolveReceipt('');
            return;
          }
          try {
            options.observeClient?.(pendingClient, message.serverId, message.conversationId);
            resolveReceipt(message.serverId);
          } catch (error) {
            this.failure = error;
            resolveReceipt('');
          }
        }
      };
      this.receipts.add(observer);
      const timeout = setTimeout(() => resolveReceipt(''), waitMs);
      const abort = () => resolveReceipt('');
      options.signal.addEventListener('abort', abort, { once: true });
      unregister = () => {
        this.receipts.delete(observer);
        clearTimeout(timeout);
        options.signal.removeEventListener('abort', abort);
      };
      // Persist unknown before the external action. Errors after this boundary
      // deliberately propagate; callers must reconcile rather than send again.
      await this.step('send_prepare', async () => options.prepareEffect());
      this.sendCheck?.();
      options.signal.throwIfAborted();
      prepared = true;
      await this.step('send_enter', async () => {
        if (!inboxDocument) {
          await editor.press('Enter', { timeout: 2000 });
          return;
        }
        const remaining = Math.min(
          2000,
          Date.parse(options.expiresAt) - Date.now(),
          this.readiness?.remaining() ?? Infinity,
        );
        if (remaining <= 0) throw new Error('SEND_EXPIRED');
        const arm = this.inbox('arm', options.peer, inboxDocument, remaining);
        const disarm = () => this.inbox('disarm', options.peer, inboxDocument, 0).catch(() => {});
        try {
          const result = await boundedOperation(
            arm,
            remaining,
            'PLATFORM_RECIPIENT_UNCONFIRMED',
            options.signal,
          );
          this.assertRecipientPage(options.peer.secUid);
          options.signal.throwIfAborted();
          if (result.state !== 'confirmed') throw new Error('PLATFORM_RECIPIENT_UNCONFIRMED');
          await editor.press('Enter', { timeout: remaining });
        } finally {
          // If evaluation completes late, remove the guard after it has actually armed.
          await boundedOperation(
            arm.then(disarm, () => {}),
            250,
            'DOUYIN_SDK_CLEANUP_TIMEOUT',
          ).catch(() => {});
        }
      });
      const messageId = await this.step('send_receipt', async () => {
        const id = await received;
        settled = true;
        if (!id && !this.failure && !options.signal.aborted && rejection && options.rejectEffect) {
          // Wait through the original receipt window: the platform can replace
          // a provisional refusal with a new inflight or successful event.
          await options.rejectEffect(rejection);
          throw new Error('PLATFORM_SEND_REJECTED');
        }
        if (!id) throw new Error('PLATFORM_SEND_RESULT_UNKNOWN');
        await options.verifyEffect(id);
        return id;
      });
      return messageId;
    } finally {
      unregister();
      this.sendCheck = null;
      this.sending = false;
    }
  }
  stop(): Promise<void> {
    if (this.stopping) return this.stopping;
    this.closed = true;
    this.documentReady = false;
    this.mode = null;
    this.bufferedPeers = [];
    this.page.off('response', this.captureUsers);
    this.page.off('framenavigated', this.observeNavigation);
    this.sdkDiagnostics.document = 'closed';
    this.sdkDiagnostics.subscribed = false;
    this.receipts.clear();
    this.stopping = (async () => {
      await this.releaseRecipientDocument();
      // A stalled renderer cannot prevent the owner from closing its browser.
      // Local callbacks were revoked above; late results still fail assert().
      await this.step('chat_cleanup', () =>
        boundedOperation(this.cleanupSdk(), 5000, 'DOUYIN_SDK_CLEANUP_TIMEOUT'),
      ).catch(() => {});
      await this.step('chat_cleanup', () =>
        boundedOperation(Promise.allSettled(this.pending), 5000, 'DOUYIN_CAPTURE_DRAIN_TIMEOUT'),
      );
    })().catch((error: unknown) => {
      // A later owned-browser close can settle the same pending operations.
      // Let recovery recheck them instead of caching a rejected stop forever.
      this.stopping = null;
      throw error;
    });
    return this.stopping;
  }
}
