import { randomUUID } from 'node:crypto';
import type { BrowserContext, CDPSession, Dialog, Frame, Page } from 'playwright';
import { boundedOperation } from './bounded-operation.js';
import {
  captureVerificationSnapshot,
  inspectVerificationSnapshot,
} from './verification-snapshot.js';
import {
  deviceVerificationTitle,
  isVerificationDialog,
  smsVerificationAction,
  smsVerificationTitle,
} from './verification-text.js';

type RiskEvidence = {
  rule: string;
  element: string;
  visibility: string;
  opacity_zero?: boolean;
  in_viewport?: boolean;
  empty_container?: boolean;
  shadow_check?: 'clear' | 'present' | 'changed' | 'unavailable';
  shadow_source?: 'shadow-root' | 'frame-document' | 'pseudo-element';
  shadow_node?: string;
  inspection_error?: 'timeout' | 'detached' | 'context-changed' | 'page-closed' | 'other';
  structure?: {
    sampled_nodes: number;
    truncated: boolean;
    child_elements: number;
    text_present: boolean;
    layout_descendants: number;
    layout_controls: boolean;
    layout_media: boolean;
    layout_frames: boolean;
    background_image: boolean;
    painted_box: boolean;
    pseudo_content: boolean;
    transparent_ancestor: boolean;
    ancestor_scan_truncated: boolean;
    interactive_container: boolean;
    opaque_content: boolean;
  };
};

type RiskOptions = {
  beforeObserve?: () => Promise<number>;
  mode?: 'manual-recheck' | 'task-pause';
  loginPlatform?: 'douyin' | 'kuaishou' | 'xhs';
  onEvidence?: (source: string, rule: string, inspection?: string) => void;
  onChange?: (value: {
    present: boolean;
    source: 'document' | 'frame' | 'dialog' | 'element' | 'text' | 'timeout' | 'clear';
  }) => void;
};
const observationTimeout = 'PLATFORM_RISK_OBSERVATION_TIMEOUT';
const detachedFrameError = (error: unknown) =>
  error instanceof Error &&
  /(?:^|: )(?:Frame has been detached\.?|Element is not attached to the DOM\.?)$/.test(
    error.message,
  );

/** Detect only visible challenges; never solve or dismiss a platform's verification. */
export class PlatformRiskGuard {
  private stopped = false;
  private disposing = false;
  private checking: Promise<void> | null = null;
  private risk: Error | null = null;
  private revision = 0;
  private terminalDialogs = new Set<Page>();
  private unattributedDialog = false;
  private loggedEmptyContainer = false;
  private closing: Promise<void> | null = null;
  private pages = new Set<Page>();
  private dialogSessions = new Map<Page, Promise<CDPSession | undefined>>();
  private riskPages = new Set<Page>();
  private scanRevision = 0;
  private scanGeneration = 0;
  private clearRevision = -1;
  private clearUntil = 0;
  private probing: Promise<boolean> | undefined;
  private readonly documentDiagnostics = new WeakMap<Frame, string>();
  private readonly shadowDiagnostics = new WeakMap<Page, string>();
  private readonly riskWaiters = new Set<() => void>();
  private checkpoint: (() => Promise<void>) | undefined;
  private readonly changed = () => {
    this.scanRevision++;
    this.inspect();
  };
  private readonly attach = (page: Page) => {
    this.pages.add(page);
    // Attach before a newly opened page navigates, including temporary IM/live pages.
    // Listening only after detection can miss a quickly dismissed native dialog.
    const session = this.context
      .newCDPSession(page)
      .then(async (session) => {
        session.on('Page.javascriptDialogClosed', () => this.nativeDialogClosed(page));
        await session.send('Page.enable');
        if (this.disposing) {
          await session.detach().catch(() => {});
          return undefined;
        }
        return session;
      })
      .catch(() => undefined);
    this.dialogSessions.set(page, session);
    this.scanRevision++;
    page.on('frameattached', this.changed);
    page.on('framedetached', this.changed);
    page.on('framenavigated', this.changed);
    page.on('domcontentloaded', this.changed);
    page.on('dialog', this.dialog);
    page.once('close', () => {
      this.terminalDialogs.delete(page);
      this.riskPages.delete(page);
      this.scanRevision++;
      void this.dialogSessions.get(page)?.then((session) => session?.detach().catch(() => {}));
      this.dialogSessions.delete(page);
    });
    this.inspect();
  };
  private readonly dialog = (dialog: Dialog) => {
    if (isVerificationDialog(dialog.message()))
      this.detect(
        'dialog',
        { rule: 'verification-dialog-message', element: 'dialog', visibility: 'native-dialog' },
        true,
        dialog.page() ?? undefined,
      );
    else void dialog.dismiss().catch(() => {});
  };
  private readonly inspect = () => {
    // The pause is latched. Leave the document alone until the operator requests
    // a fresh observation. Explicit observe() still scans before resuming.
    if (this.disposing || this.stopped || (this.checkpoint && this.risk)) return;
    void this.inspectChanges().catch(() => {
      // A failed background read must never leave a reusable clear result.
      this.invalidate();
    });
  };
  private timer: ReturnType<typeof setInterval>;
  constructor(
    private context: BrowserContext,
    private close: (reason: Error) => Promise<void>,
    private options: RiskOptions = {},
  ) {
    for (const page of context.pages()) this.attach(page);
    context.on('page', this.attach);
    this.timer = setInterval(this.inspect, 500);
  }
  private requestClose(reason: Error): void {
    if (this.closing) return;
    this.closing = Promise.resolve().then(() => this.close(reason));
    void this.closing.catch(() => {});
  }

  private async inspectLogin(frame: Frame, platform: 'douyin' | 'kuaishou' | 'xhs'): Promise<'document' | 'overlay' | null> {
    const url = URL.canParse(frame.url()) ? new URL(frame.url()) : null;
    if (
      url?.protocol !== 'https:' ||
      !['www', 'live', 'passport'].some(prefix => url.host === prefix + '.' + (platform === 'xhs' ? 'xiaohongshu' : platform) + '.com')
    )
      return null;
    if (/^\/(?:passport\/)?login\/?$/.test(url.pathname)) return 'document';
    const overlay = await frame
      .getByText(
        /^\s*(?:登录(?:快手|抖音|小红书)?|(?:快手|抖音|小红书)登录|(?:二维码|扫码)登录|手机(?:号)?登录|验证码登录|使用(?:快手|抖音|小红书)\s*(?:APP|App|客户端)\s*扫码登录)\s*$/,
      )
      .filter({ visible: true })
      .evaluateAll((nodes) => {
        const loginControl =
          'input[type="tel"], input[type="password"], input[autocomplete="one-time-code"], input[placeholder*="手机号"], img[src*="qrcode"], img[class*="qrcode"], [class*="qr-code"], [class*="qrcode"], canvas';
        return nodes.some((node) => {
          if (node.closest('.comment-list, [contenteditable], textarea')) return false;
          let overlay = false;
          for (let parent: Element | null = node; parent; parent = parent.parentElement) {
            const style = getComputedStyle(parent);
            if (style.visibility !== 'visible' || Number(style.opacity) === 0) return false;
            const rect = parent.getBoundingClientRect();
            if (
              rect.width >= 180 &&
              rect.height >= 100 &&
              rect.bottom > 0 &&
              rect.right > 0 &&
              rect.top < innerHeight &&
              rect.left < innerWidth &&
              (parent.matches('dialog, [role="dialog"], [aria-modal="true"]') ||
                style.position === 'fixed' ||
                (style.position === 'absolute' &&
                  /login/i.test(parent.getAttribute('class') ?? ''))) &&
              parent.querySelector(loginControl)
            )
              overlay = true;
          }
          return overlay;
        });
      });
    return overlay ? 'overlay' : null;
  }

  private detectLogin(source: 'document' | 'overlay'): void {
    if (this.stopped || this.risk) return;
    const reason = new Error('PLATFORM_LOGIN_REQUIRED');
    this.risk = reason;
    this.revision++;
    for (const wake of this.riskWaiters) wake();
    console.warn(
      'PLATFORM_TASK_LOGIN_REQUIRED',
      JSON.stringify({ at: new Date().toISOString(), platform: this.options.loginPlatform, source }),
    );
    this.requestClose(reason);
  }
  private detect(kind: string, evidence: RiskEvidence, terminal = false, page?: Page): void {
    if (terminal && page) this.terminalDialogs.add(page);
    if (terminal && !page) this.unattributedDialog = true;
    if (this.stopped) return;
    if (page) this.riskPages.add(page);
    // A real challenge takes precedence over a previous inconclusive scan.
    if (this.risk && !this.observationTimedOut) {
      if (
        terminal &&
        !['task-pause', 'manual-recheck'].includes(this.options.mode ?? '') &&
        !this.closing
      ) {
        this.requestClose(this.risk);
      }
      return;
    }
    const source = kind === 'verification-document' ? 'document'
      : kind === 'visible-verification-frame' ? 'frame'
      : kind === 'dialog' ? 'dialog'
      : kind === 'visible-verification-text' ? 'text' : 'element';
    const inspection = evidence.inspection_error ??
      (evidence.visibility === 'detached-or-unavailable' ? 'detached' : evidence.shadow_check);
    this.options.onEvidence?.(source, evidence.rule, inspection);
    // Inconclusive observations still stop collection, but aren't confirmed challenges.
    const uncertain = inspection && !['clear', 'present'].includes(inspection);
    this.risk = new Error(uncertain ? 'RISK_UNCONFIRMED' : 'PLATFORM_VERIFICATION_REQUIRED');
    this.revision++;
    for (const wake of this.riskWaiters) wake();
    this.options.onChange?.({present: true, source});
    // Keep the detection source without account data, page text or URL tokens.
    console.warn(
      'PLATFORM_RISK_DETECTED',
      kind,
      JSON.stringify({ at: new Date().toISOString(), ...evidence }),
    );
    // Only explicit recheck or the original task's pause may retain a challenge.
    // Native dialogs need a matching page's CDP close event, never absent DOM.
    if (['task-pause', 'manual-recheck'].includes(this.options.mode ?? '')) return;
    this.requestClose(this.risk);
  }
  private async inspectCandidateShadow(
    page: Page,
    referenceKey: string,
    evidence: RiskEvidence,
  ): Promise<NonNullable<RiskEvidence['shadow_check']>> {
    // This is a reference to the exact inspected node, never a second lookup
    // by selector/index. CDP exposes closed shadow roots that page JS cannot.
    let session: CDPSession | undefined;
    let objectId: string | undefined;
    let expired = false;
    const inspect = async (): Promise<NonNullable<RiskEvidence['shadow_check']>> => {
      try {
        session = await this.context.newCDPSession(page);
        if (expired) return 'unavailable';
        const reference = await session.send('Runtime.evaluate', {
          expression: `globalThis[${JSON.stringify(referenceKey)}]?.element`,
        });
        objectId = reference.result.objectId;
        if (!objectId || reference.exceptionDetails) return 'unavailable';
        const root = await session.send('DOM.describeNode', { objectId, depth: 1 });
        const pending = [root.node];
        let inspected = 0;
        while (pending.length > 0) {
          const candidate = pending.pop()!;
          if (++inspected > 64) return 'unavailable';
          const node =
            inspected === 1
              ? candidate
              : (
                  await session.send('DOM.describeNode', {
                    backendNodeId: candidate.backendNodeId,
                    depth: 1,
                  })
                ).node;
          if (node.shadowRoots?.length || node.contentDocument || node.pseudoElements?.length) {
            evidence.shadow_source = node.shadowRoots?.length
              ? 'shadow-root'
              : node.contentDocument
                ? 'frame-document'
                : 'pseudo-element';
            evidence.shadow_node = ['DIV', 'SPAN', 'IFRAME'].includes(node.nodeName)
              ? node.nodeName.toLowerCase()
              : 'other';
            return 'present';
          }
          if ((node.childNodeCount ?? 0) > 0) {
            if (!node.children || node.children.length !== node.childNodeCount)
              return 'unavailable';
            if (inspected + pending.length + node.children.length > 64) return 'unavailable';
            pending.push(...node.children);
          }
        }
        const connected = await session.send('Runtime.callFunctionOn', {
          objectId,
          functionDeclaration: `function (key) {
            const candidate = globalThis[key];
            return this.isConnected === true && this === candidate?.element &&
              candidate.inspect().empty_container === true;
          }`,
          arguments: [{ value: referenceKey }],
          returnByValue: true,
        });
        if (connected.exceptionDetails) return 'unavailable';
        return connected.result.value === true ? 'clear' : 'changed';
      } finally {
        // Never retain the temporary page reference or remote object. A failed
        // cleanup fails closed; closing the page also destroys its JS context.
        try {
          if (session) {
            const cleanup = await session.send('Runtime.evaluate', {
              expression: `Reflect.deleteProperty(globalThis, ${JSON.stringify(referenceKey)})`,
            });
            if (cleanup.exceptionDetails || cleanup.result.value !== true)
              // oxlint-disable-next-line no-unsafe-finally -- Failed reference cleanup must reject the pending risk result.
              throw new Error('RISK_REFERENCE_CLEANUP_FAILED');
          } else {
            if (
              !(await page.evaluate((key) => Reflect.deleteProperty(globalThis, key), referenceKey))
            )
              // oxlint-disable-next-line no-unsafe-finally -- Failed reference cleanup must reject the pending risk result.
              throw new Error('RISK_REFERENCE_CLEANUP_FAILED');
          }
        } finally {
          try {
            if (session && objectId) await session.send('Runtime.releaseObject', { objectId });
          } finally {
            await session?.detach();
          }
        }
      }
    };
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        inspect().catch(() => 'unavailable' as const),
        new Promise<'unavailable'>((resolve) => {
          timeout = setTimeout(() => {
            expired = true;
            // Do not wait for a stalled CDP command to reach its finally block.
            // This cleanup uses the page channel; detaching interrupts CDP.
            void page
              .evaluate((key) => Reflect.deleteProperty(globalThis, key), referenceKey)
              .catch(() => {});
            if (session && objectId)
              void session.send('Runtime.releaseObject', { objectId }).catch(() => {});
            void session?.detach().catch(() => {});
            resolve('unavailable');
          }, 250);
        }),
      ]);
    } finally {
      clearTimeout(timeout);
    }
  }
  invalidate(): void {
    this.scanRevision++;
  }

  // This is only a hint to run the original checks. Never use page JS to
  // clear a latched risk or authorize identity, storage or delivery.
  private async hasCandidate(): Promise<boolean> {
    const frames = [...this.pages].filter(page => !page.isClosed()).flatMap(page => page.frames());
    if (!frames.length) return true;
    const hints = await Promise.all(frames.map(frame => {
      if (/captcha|verifycenter|verify-center|security-verification/i.test(frame.url())) return true;
      return frame.evaluate(() => {
        if (!document.body) return true;
        const nodes = document.querySelectorAll(
          '[id*="captcha"], [class*="captcha"], [id*="verify-bar"], [class*="verify-dialog"], ' +
          'input[type="tel"], input[type="password"], input[autocomplete="one-time-code"], ' +
          'input[placeholder*="手机号"], img[src*="qrcode"], [class*="qr-code"], [class*="qrcode"]',
        );
        for (const node of nodes) {
          if (node.getClientRects().length) return true;
        }
        return /设备验证|安全验证|扫码验证|短信验证码|拖动滑块|操作过于频繁|访问异常|请完成下方验证|扫码登录|二维码登录|验证码登录/.test(document.body.innerText);
      });
    }));
    return hints.some(Boolean);
  }

  private async inspectChanges(): Promise<void> {
    if (this.checkpoint && this.risk && !this.checking) return;
    if (!this.options.mode || this.checking || this.risk || this.clearRevision !== this.scanRevision ||
        performance.now() >= this.clearUntil) return this.poll();
    // A slow probe falls back to a bounded full read, never to a clear result.
    this.probing ??= boundedOperation(this.hasCandidate(), 500, observationTimeout)
      .catch(() => true).finally(() => { this.probing = undefined; });
    const candidate = await this.probing;
    if (this.disposing || this.stopped) return;
    if (this.checking) return this.checking;
    if (this.checkpoint && this.risk) return;
    if (candidate || this.clearRevision !== this.scanRevision ||
        performance.now() >= this.clearUntil) await this.poll();
  }

  private poll(): Promise<void> {
    if (this.checking) return this.checking;
    if (
      this.stopped ||
      this.disposing ||
      (this.risk && !['manual-recheck', 'task-pause'].includes(this.options.mode ?? '')) ||
      this.terminalDialogs.size > 0 ||
      this.unattributedDialog
    )
      return Promise.resolve();
    // Publish the in-flight operation before callbacks can request cleanup.
    this.clearUntil = 0;
    const pending = Promise.resolve().then(() => this.scan());
    this.checking = pending;
    return pending.finally(() => {
      if (this.checking === pending) this.checking = null;
    });
  }
  get observationTimedOut(): boolean {
    return this.risk?.message === observationTimeout;
  }
  private async scan(): Promise<void> {
    // A busy renderer can miss the first snapshot deadline during navigation.
    // Retry only the read, never a search, click, submission or delivery.
    for (const retry of [false, true]) {
      const generation = ++this.scanGeneration;
      try {
        await boundedOperation(this.inspectPages(generation, retry), retry ? 5000 : 2500, observationTimeout);
        return;
      } catch (error) {
        // Late CDP replies from the expired attempt cannot clear a newer risk.
        this.scanGeneration++;
        if (!(error instanceof Error) || !this.options.mode ||
            (error.message !== observationTimeout && !detachedFrameError(error) &&
             !/Execution context was destroyed|Cannot find context with specified id/.test(error.message))) throw error;
        if (!this.risk) {
          // Keep the page blocked until a complete, stable scan proves it clear.
          // In particular, reset v5's two-second search-result stability check.
          this.risk = error.message === observationTimeout ? error : new Error(observationTimeout, {cause:error});
          this.revision++;
        }
        if (!this.observationTimedOut || this.disposing) return;
      }
    }
    // No positive captcha evidence. Keep the original five-minute wait and
    // require the normal ownership checks when the operator resumes.
    this.options.onChange?.({ present: true, source: 'timeout' });
    console.warn(observationTimeout);
  }
  /** Inspect every displayed document, including SDK frames with opaque URLs. */
  private async inspectDocumentText(frame: Frame): Promise<RiskEvidence | null> {
    const embedded = frame.parentFrame() !== null;
    // Playwright composes text split across spans and pierces open shadow roots.
    const result = await frame
      .getByText(
        new RegExp(
          `${deviceVerificationTitle.source}|${smsVerificationTitle.source}|^(请完成安全验证|安全验证|请拖动滑块|拖动滑块完成拼图|操作过于频繁|访问异常|请完成下方验证)`,
        ),
      )
      .filter({ visible: true })
      .evaluateAll(
        (nodes, { embedded, smsTitle, smsAction }) => {
          const device = /^\s*(?:请完成)?(?:设备(?:安全)?验证|扫码验证)\s*[。！!：:]?\s*$/;
          const sms = new RegExp(smsTitle);
          const action = new RegExp(smsAction);
          const proseSelector =
            '[data-e2e="comment-item"], [data-e2e="comment-reply-item"], [contenteditable], textarea, [id^="aaas-outreach-pause-"]';
          const dialogSelector = 'dialog, [role="dialog"], [aria-modal="true"]';
          const ancestor = (node: Element): Element | null =>
            node.parentElement ??
            (node.getRootNode() instanceof ShadowRoot
              ? (node.getRootNode() as ShadowRoot).host
              : null);
          const dialogOwner = (node: Element): Element | null => {
            for (let parent: Element | null = node; parent; parent = ancestor(parent))
              if (parent.matches(dialogSelector)) return parent;
            return null;
          };
          const displayed = (element: Element) => {
            const rect = element.getBoundingClientRect();
            if (rect.width <= 0 || rect.height <= 0) return false;
            for (let parent: Element | null = element; parent;) {
              const style = getComputedStyle(parent);
              if (
                style.display === 'none' ||
                style.visibility !== 'visible' ||
                Number(style.opacity) === 0
              )
                return false;
              if (parent.matches(proseSelector)) return false;
              parent =
                parent.parentElement ??
                (parent.getRootNode() instanceof ShadowRoot
                  ? (parent.getRootNode() as ShadowRoot).host
                  : null);
            }
            return true;
          };
          const summary = {
            embedded,
            candidates: nodes.length,
            sampled: 0,
            truncated: nodes.length > 50,
            exact_title: 0,
            visible_title: 0,
            overlay_title: 0,
            excluded_prose: 0,
          };
          let rule: string | null = null;
          for (const element of nodes.slice(0, 50)) {
            summary.sampled++;
            const exact = device.test(element.textContent ?? '');
            const smsExact = sms.test(element.textContent ?? '');
            if (smsExact) {
              if (!displayed(element)) continue;
              const owner = dialogOwner(element);
              for (
                let container: Element | null = element;
                container && !container.matches('html, body');
              ) {
                const style = getComputedStyle(container);
                const rect = container.getBoundingClientRect();
                const overlay =
                  container.matches(dialogSelector) ||
                  ((style.position === 'fixed' || style.position === 'absolute') &&
                    rect.width > 100 &&
                    rect.height > 80) ||
                  (embedded && rect.width > 100 && rect.height > 80);
                if (
                  overlay &&
                  (container.textContent?.length ?? 0) <= 800 &&
                  displayed(container)
                ) {
                  const input = Array.from(
                    container.querySelectorAll('input:not([type="hidden"])'),
                  ).some((node) => dialogOwner(node) === owner && displayed(node));
                  const control = Array.from(
                    container.querySelectorAll('button, [role="button"], a, span, div'),
                  ).some(
                    (node) =>
                      action.test(node.textContent ?? '') &&
                      dialogOwner(node) === owner &&
                      displayed(node),
                  );
                  if (input && control) {
                    rule = 'document-sms-verification-overlay';
                    break;
                  }
                }
                if (container === owner) break;
                container =
                  container.parentElement ??
                  (container.getRootNode() instanceof ShadowRoot
                    ? (container.getRootNode() as ShadowRoot).host
                    : null);
              }
              if (rule) break;
              continue;
            }
            if (exact) summary.exact_title++;
            let shown = true;
            let overlay = false;
            let prose = false;
            for (
              let parent: Element | null = element;
              parent;
              parent =
                parent.parentElement ??
                (parent.getRootNode() instanceof ShadowRoot
                  ? (parent.getRootNode() as ShadowRoot).host
                  : null)
            ) {
              const style = getComputedStyle(parent);
              shown &&=
                style.display !== 'none' &&
                style.visibility === 'visible' &&
                Number(style.opacity) !== 0;
              prose ||= parent.matches(proseSelector);
              const rect = parent.getBoundingClientRect();
              overlay ||=
                parent.matches('dialog, [role="dialog"], [aria-modal="true"]') ||
                ((style.position === 'fixed' || style.position === 'absolute') &&
                  rect.width > 100 &&
                  rect.height > 80 &&
                  !!parent.querySelector('img, canvas, iframe, input, button, [role="button"]'));
            }
            if (!shown) continue;
            summary.visible_title++;
            if (prose) summary.excluded_prose++;
            if (overlay) summary.overlay_title++;
            if (!prose && (!exact || embedded || overlay)) {
              rule = exact
                ? 'document-device-verification-title'
                : 'document-verification-text-prefix';
              break;
            }
          }
          return { rule, summary };
        },
        {
          embedded,
          smsTitle: smsVerificationTitle.source,
          smsAction: smsVerificationAction.source,
        },
      );
    // Only counters and rule names leave the renderer: no page text or URLs.
    const diagnostic = JSON.stringify(result.summary);
    if (diagnostic !== this.documentDiagnostics.get(frame) && this.options.mode === 'task-pause') {
      this.documentDiagnostics.set(frame, diagnostic);
      console.info(
        'PLATFORM_RISK_DOCUMENT_SCAN',
        JSON.stringify({
          at: new Date().toISOString(),
          ...result.summary,
        }),
      );
    }
    if (result.rule)
      return {
        rule: result.rule,
        element: embedded ? 'frame-text' : 'document-text',
        visibility: 'visible-document-and-ancestors',
      };
    if (result.summary.truncated) throw new Error('PLATFORM_RISK_OBSERVATION_TIMEOUT');
    return null;
  }
  private async frameDisplayed(frame: Frame): Promise<boolean> {
    for (let child = frame; child.parentFrame(); child = child.parentFrame()!) {
      const element = await child.frameElement();
      try {
        if (
          !(await element.evaluate((node) => {
            if (!(node instanceof Element)) return false;
            const rect = node.getBoundingClientRect();
            if (rect.width <= 0 || rect.height <= 0) return false;
            for (
              let parent: Element | null = node;
              parent;
              parent =
                parent.parentElement ??
                (parent.getRootNode() instanceof ShadowRoot
                  ? (parent.getRootNode() as ShadowRoot).host
                  : null)
            ) {
              const style = getComputedStyle(parent);
              if (
                style.display === 'none' ||
                style.visibility !== 'visible' ||
                Number(style.opacity) === 0
              )
                return false;
            }
            return true;
          }))
        )
          return false;
      } finally {
        await element.dispose();
      }
    }
    return true;
  }
  /** Compose visible overlay instructions, including the SDK's closed shadow tree. */
  private async inspectSnapshotText(page: Page, retry: boolean): Promise<RiskEvidence | null> {
    const session = await this.context.newCDPSession(page);
    let expired = false;
    const timeout = setTimeout(() => {
      expired = true;
      void session.detach().catch(() => {});
    }, retry ? 3500 : 1000);
    try {
      const snapshot = await captureVerificationSnapshot(session);
      if (expired) throw new Error('PLATFORM_RISK_OBSERVATION_TIMEOUT');
      const { rule: found, summary } = inspectVerificationSnapshot(snapshot);
      const diagnostic = JSON.stringify(summary);
      if (this.shadowDiagnostics.get(page) !== diagnostic) {
        this.shadowDiagnostics.set(page, diagnostic);
        console.info(
          'PLATFORM_RISK_SHADOW_SCAN',
          JSON.stringify({ at: new Date().toISOString(), ...summary }),
        );
      }
      return found
        ? {
            rule: found,
            element: 'snapshot-text',
            visibility: 'layout-and-ancestors',
          }
        : null;
    } catch (error) {
      if (expired) throw new Error('PLATFORM_RISK_OBSERVATION_TIMEOUT', { cause: error });
      throw error;
    } finally {
      clearTimeout(timeout);
      await session.detach().catch(() => {});
    }
  }
  private async inspectPages(generation: number, retry: boolean): Promise<void> {
    const scanRevision = this.scanRevision;
    const detect: typeof this.detect = (...args) => {
      if (generation === this.scanGeneration) this.detect(...args);
    };
    let complete = true;
    const verificationUrl = (url: string) =>
      /(?:captcha|verifycenter|verify-center|security-verification)/i.test(url);
    const snapshots: { page: Page; frames: { frame: Frame; url: string }[] }[] = [];
    for (const page of this.pages) {
      if (page.isClosed()) {
        // A closed source cannot prove its challenge cleared. Previously
        // closed unrelated popups must not block another page indefinitely.
        if (this.riskPages.has(page)) complete = false;
        continue;
      }
      if (this.options.mode === 'task-pause' || this.options.loginPlatform) {
        const evidence = await this.inspectSnapshotText(page, retry);
        if (evidence) {
          detect('visible-verification-text', evidence, false, page);
          return;
        }
      }
      const documents = page.frames();
      for (const frame of documents) {
        try {
          if (!(await this.frameDisplayed(frame))) continue;
          if (this.options.loginPlatform) {
            const login = await this.inspectLogin(frame, this.options.loginPlatform);
            if (login && generation === this.scanGeneration) {
              if (this.options.mode === 'task-pause' || this.options.mode === 'manual-recheck') {
                detect('platform-login', {rule:'platform-login', element:login, visibility:'playwright-visible'}, false, page);
              } else {
                this.detectLogin(login);
              }
              return;
            }
          }
          const evidence = await this.inspectDocumentText(frame);
          if (evidence) {
            detect('visible-verification-text', evidence, false, page);
            return;
          }
          if (
            frame.parentFrame() &&
            (await frame
              .locator(
                '[id*="captcha"], [class*="captcha"], [id*="verify-bar"], [class*="verify-dialog"]',
              )
              .filter({ visible: true })
              .evaluateAll((nodes) =>
                nodes.some((element) => {
                  for (
                    let parent: Element | null = element;
                    parent;
                    parent = parent.parentElement
                  ) {
                    if (Number(getComputedStyle(parent).opacity) === 0) return false;
                  }
                  // A displayed SDK frame may preload an empty wrapper. Require
                  // content, media, a control or an opaque/custom verification node.
                  return (
                    /\S/.test(element.textContent ?? '') ||
                    element.shadowRoot !== null ||
                    element.tagName.includes('-') ||
                    !!element.querySelector(
                      'input, button, canvas, img, iframe, svg, [role="button"]',
                    ) ||
                    getComputedStyle(element).backgroundImage !== 'none'
                  );
                }),
              ))
          ) {
            detect(
              'visible-verification-element',
              {
                rule: 'frame-verification-selector-content',
                element: 'frame-element',
                visibility: 'visible-document-and-ancestors',
              },
              false,
              page,
            );
            return;
          }
        } catch (error) {
          if (detachedFrameError(error)) complete = false;
          else throw error;
        }
      }
      if (
        documents.length !== page.frames().length ||
        documents.some((frame) => !page.frames().includes(frame))
      )
        complete = false;
      // Device verification uses plain div titles. Require an exact visible
      // title inside a painted overlay, excluding ordinary comment prose.
      const title = page.getByText(deviceVerificationTitle).filter({ visible: true });
      if (
        await title.evaluateAll((nodes) =>
          nodes.some((node) => {
            if (
              node.closest(
                '[data-e2e="comment-item"], [data-e2e="comment-reply-item"], [contenteditable], textarea',
              )
            )
              return false;
            for (let parent: Element | null = node; parent; parent = parent.parentElement) {
              const style = getComputedStyle(parent);
              const rect = parent.getBoundingClientRect();
              if (
                (style.position === 'fixed' || style.position === 'absolute') &&
                rect.width > 100 &&
                rect.height > 80 &&
                parent.querySelector('img, canvas, iframe, input, button, [role="button"]')
              )
                return true;
            }
            return false;
          }),
        )
      ) {
        detect(
          'visible-verification-text',
          {
            rule: 'device-verification-overlay-title',
            element: 'overlay-title',
            visibility: 'playwright-visible',
          },
          false,
          page,
        );
        return;
      }
      const frames = page.frames().filter((frame) => verificationUrl(frame.url()));
      snapshots.push({ page, frames: documents.map((frame) => ({ frame, url: frame.url() })) });
      for (const frame of frames) {
        // Platforms preload verification frames while no challenge is shown.
        // Only the main document or a visible frame is an actionable challenge.
        if (frame.parentFrame() === null) {
          detect(
            'verification-document',
            {
              rule: 'verification-url',
              element: 'main-document',
              visibility: 'main-document',
            },
            false,
            page,
          );
          return;
        }
        let element: Awaited<ReturnType<Frame['frameElement']>> | undefined;
        let frameError: unknown;
        let disposalError: unknown;
        let visibleFrame = false;
        try {
          element = await frame.frameElement();
          visibleFrame = await this.frameDisplayed(frame);
          if (visibleFrame) {
            detect(
              'visible-verification-frame',
              {
                rule: 'verification-url',
                element: 'iframe',
                visibility: 'playwright-visible',
              },
              false,
              page,
            );
          }
        } catch (error) {
          frameError = error;
        } finally {
          try {
            await element?.dispose();
          } catch (error) {
            // A cleanup failure must not hide the inspection's original error.
            disposalError = error;
          }
        }
        if (frameError || disposalError) {
          // Keep any non-detachment failure, including a cleanup error after
          // the inspection's expected detach, instead of swallowing it.
          const unexpected = [frameError, disposalError].find(
            (error) => error && !detachedFrameError(error),
          );
          if (unexpected && !page.isClosed()) throw unexpected;
          // Protocol detachment can precede frame.isDetached(). This scan did
          // not prove absence: retain risk and let a later full scan decide.
          complete = false;
          if (!page.isClosed())
            detect(
              'visible-verification-frame',
              {
                rule: 'verification-url',
                element: 'iframe',
                visibility: 'detached-or-unavailable',
              },
              false,
              page,
            );
          // Ordinary tasks have already scheduled a safe close. Do not let a
          // subsequent DOM read race that close and hide the recorded risk.
          if (this.risk && this.options.mode !== 'manual-recheck') return;
        }
        if (visibleFrame) return;
      }
      if (page.isClosed()) {
        complete = false;
        continue;
      }
      const visible = page.locator(
        '[id*="captcha"], [class*="captcha"], [id*="verify-bar"], [class*="verify-dialog"]',
      );
      for (let i = 0, count = Math.min(await visible.count(), 50); i < count; i++) {
        if (
          await visible
            .nth(i)
            .isVisible()
            .catch(() => false)
        ) {
          const referenceKey = `__aaasRiskProbe_${randomUUID().replaceAll('-', '')}`;
          const evidence = await visible
            .nth(i)
            .evaluate(
              function inspectElement(element, referenceKey: string | null): RiskEvidence {
                const style = getComputedStyle(element);
                const box = element.getBoundingClientRect();
                const rules = [
                  ['id-captcha', '[id*="captcha"]'],
                  ['class-captcha', '[class*="captcha"]'],
                  ['id-verify-bar', '[id*="verify-bar"]'],
                  ['class-verify-dialog', '[class*="verify-dialog"]'],
                ];
                const tag = element.tagName.toLowerCase();
                // Only a completely inspected, non-interactive empty wrapper is
                // excluded. Unknown content retains the existing safe close.
                const structure: NonNullable<RiskEvidence['structure']> = {
                  sampled_nodes: 0,
                  truncated: false,
                  child_elements: Math.min(element.childElementCount, 64),
                  text_present: false,
                  layout_descendants: 0,
                  layout_controls: false,
                  layout_media: false,
                  layout_frames: false,
                  background_image: false,
                  painted_box: false,
                  pseudo_content: false,
                  transparent_ancestor: false,
                  ancestor_scan_truncated: false,
                  interactive_container:
                    element.matches('[role], [tabindex], [contenteditable], [onclick]') ||
                    (element instanceof HTMLElement && typeof element.onclick === 'function'),
                  opaque_content: false,
                };
                let ancestor = element.parentElement;
                for (let depth = 0; ancestor && depth < 32; depth++) {
                  if (Number(getComputedStyle(ancestor).opacity) === 0)
                    structure.transparent_ancestor = true;
                  ancestor = ancestor.parentElement;
                }
                structure.ancestor_scan_truncated = ancestor !== null;
                const walker = document.createTreeWalker(
                  element,
                  NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
                );
                let node: Node | null = element;
                while (node && structure.sampled_nodes < 64) {
                  structure.sampled_nodes++;
                  if (node.nodeType === Node.TEXT_NODE) {
                    structure.text_present ||= /\S/.test(node.nodeValue ?? '');
                  } else if (node instanceof Element) {
                    const nodeStyle = getComputedStyle(node);
                    // TreeWalker cannot inspect shadow trees; custom elements
                    // may also hide content behind an inaccessible shadow root.
                    structure.opaque_content ||=
                      node.shadowRoot !== null ||
                      node.tagName.includes('-') ||
                      node.hasAttribute('is') ||
                      !['none', 'normal'].includes(nodeStyle.content);
                    const nodeBox = node.getBoundingClientRect();
                    const hasVisibleBox =
                      nodeStyle.display !== 'none' &&
                      nodeStyle.visibility === 'visible' &&
                      nodeBox.width > 0 &&
                      nodeBox.height > 0;
                    if (hasVisibleBox) {
                      if (node !== element) structure.layout_descendants++;
                      structure.layout_controls ||= node.matches('input, button, select, textarea');
                      structure.layout_media ||= node.matches('img, canvas, svg, video');
                      structure.layout_frames ||= node.matches('iframe');
                      structure.background_image ||= nodeStyle.backgroundImage !== 'none';
                      structure.painted_box ||=
                        !['transparent', 'rgba(0, 0, 0, 0)'].includes(nodeStyle.backgroundColor) ||
                        ['Top', 'Right', 'Bottom', 'Left'].some(
                          (side) =>
                            parseFloat(
                              nodeStyle.getPropertyValue(`border-${side.toLowerCase()}-width`),
                            ) > 0,
                        );
                      const nodeElement = node;
                      structure.pseudo_content ||= ['::before', '::after'].some((pseudo) => {
                        const content = getComputedStyle(nodeElement, pseudo).content;
                        // Empty generated content can still paint a CSS control.
                        return !['none', 'normal'].includes(content);
                      });
                    }
                  }
                  node = walker.nextNode();
                }
                structure.truncated = node !== null;
                const emptyContainer =
                  ['div', 'span'].includes(tag) &&
                  !structure.truncated &&
                  !structure.ancestor_scan_truncated &&
                  !structure.interactive_container &&
                  !structure.opaque_content &&
                  !structure.text_present &&
                  structure.layout_descendants === 0 &&
                  !structure.layout_controls &&
                  !structure.layout_media &&
                  !structure.layout_frames &&
                  !structure.background_image &&
                  !structure.pseudo_content;
                if (emptyContainer && referenceKey)
                  Object.defineProperty(globalThis, referenceKey, {
                    value: { element, inspect: () => inspectElement(element, null) },
                    configurable: true,
                  });
                return {
                  rule: rules
                    .filter(([, selector]) => element.matches(selector!))
                    .map(([rule]) => rule)
                    .join('+'),
                  element: ['iframe', 'div', 'span', 'img', 'canvas', 'input', 'button'].includes(
                    tag,
                  )
                    ? tag
                    : 'other',
                  visibility: 'playwright-visible',
                  opacity_zero: Number(style.opacity) === 0,
                  in_viewport:
                    box.bottom > 0 &&
                    box.right > 0 &&
                    box.top < innerHeight &&
                    box.left < innerWidth,
                  structure,
                  empty_container: emptyContainer,
                };
              },
              referenceKey,
              // The locator can reattach during search hydration. A 100ms
              // budget treated ordinary renderer latency as a challenge.
              // Keep the scan pending; an unreadable candidate still blocks.
              { timeout: 1500 },
            )
            .catch((error: unknown): RiskEvidence => {
              // The renderer may have installed a reference just before a
              // timeout/navigation discarded its result. Cleanup cannot grant
              // permission to continue; unavailable evidence still blocks.
              void page
                .evaluate((key) => Reflect.deleteProperty(globalThis, key), referenceKey)
                .catch(() => {});
              return {
                rule: 'verification-selector',
                element: 'detached-or-unavailable',
                visibility: 'playwright-visible',
                inspection_error:
                  error instanceof Error
                    ? error.name === 'TimeoutError'
                      ? 'timeout'
                      : /Element is not attached|Frame has been detached/.test(error.message)
                        ? 'detached'
                        : /Execution context was destroyed|Cannot find context/.test(error.message)
                          ? 'context-changed'
                          : /Target page, context or browser has been closed|Target closed/.test(
                                error.message,
                              )
                            ? 'page-closed'
                            : 'other'
                    : 'other',
              };
            });
          if (evidence.empty_container === true) {
            evidence.shadow_check = await this.inspectCandidateShadow(page, referenceKey, evidence);
            evidence.empty_container = evidence.shadow_check === 'clear';
          }
          if (evidence.empty_container === true) {
            // Log once per guard, but never cache a successful inspection: the
            // same wrapper must be checked again as its challenge loads.
            if (!this.loggedEmptyContainer) {
              this.loggedEmptyContainer = true;
              console.info(
                'PLATFORM_RISK_EMPTY_CONTAINER',
                JSON.stringify({ at: new Date().toISOString(), ...evidence }),
              );
            }
            continue;
          }
          detect('visible-verification-element', evidence, false, page);
          return;
        }
      }
      // A comment can itself say "设备验证". Limit new titles to semantic
      // headings/dialog content, and filter visibility before counting so a
      // hidden preloaded title cannot hide a later visible challenge.
      // Inspection failures propagate: manual recheck must not clear risk
      // from an incomplete scan. Never record the matched page text.
      const deviceTitle = page
        .locator(
          'h1, h2, h3, h4, h5, h6, [role="heading"], [role="dialog"], [role="dialog"] *, [aria-modal="true"], [aria-modal="true"] *, dialog, dialog *',
        )
        .filter({ hasText: deviceVerificationTitle })
        .filter({ visible: true });
      if ((await deviceTitle.count()) > 0) {
        detect(
          'visible-verification-text',
          {
            rule: 'device-verification-title',
            element: 'heading-or-dialog-content',
            visibility: 'playwright-visible',
          },
          false,
          page,
        );
        return;
      }
      // inspectDocumentText already scanned the main frame. A second bare
      // getByText here incorrectly treats comments and transparent text as challenges.
    }
    // A challenge can be replaced while a hidden frame or DOM read is pending,
    // even when that read succeeds. Do not clear from a stale frame snapshot.
    for (const snapshot of snapshots) {
      if (snapshot.page.isClosed()) {
        complete = false;
        continue;
      }
      const frames = snapshot.page.frames();
      if (
        frames.length !== snapshot.frames.length ||
        snapshot.frames.some(({ frame, url }) => !frames.includes(frame) || frame.url() !== url)
      )
        complete = false;
    }
    if (generation !== this.scanGeneration || this.stopped) return;
    if (!complete || scanRevision !== this.scanRevision) {
      if (this.options.mode && !this.disposing) throw new Error(observationTimeout);
      return;
    }
    if (
      this.risk &&
      this.options.mode &&
      this.terminalDialogs.size === 0 &&
      !this.unattributedDialog
    ) {
      this.risk = null;
      this.riskPages.clear();
      this.revision++;
      this.options.onChange?.({ present: false, source: 'clear' });
      console.info(
        'PLATFORM_RISK_CLEARED',
        JSON.stringify({ at: new Date().toISOString(), revision: this.revision }),
      );
    }
    if (!this.risk && this.options.mode) {
      // Closed shadow roots and CSS-only changes still get a full scan.
      this.clearRevision = scanRevision;
      this.clearUntil = performance.now() + 5000;
    }
  }
  state(): { present: boolean; revision: number } {
    return { present: this.risk !== null, revision: this.revision };
  }
  /** Only the current task may retain a challenge for manual handling. */
  enableTaskPause(
    onChange: NonNullable<RiskOptions['onChange']>,
    checkpoint?: () => Promise<void>,
  ): void {
    const previous = this.options.onChange;
    this.options = {
      ...this.options,
      mode: 'task-pause',
      onChange: (value) => {
        previous?.(value);
        onChange(value);
      },
    };
    this.checkpoint = checkpoint;
    this.clearUntil = 0;
  }
  /** Restore ordinary fail-closed execution before a different delivery path. */
  disableTaskPause(): void {
    if (this.options.mode !== 'task-pause') return;
    this.options = {onEvidence: this.options.onEvidence, loginPlatform: this.options.loginPlatform};
    this.checkpoint = undefined;
    if (this.risk && !this.closing) {
      this.requestClose(this.risk);
    }
  }
  /** Called only for Chromium's native dialog-closed event, never absent DOM. */
  nativeDialogClosed(page: Page): void {
    if (
      !['task-pause', 'manual-recheck'].includes(this.options.mode ?? '') ||
      !this.terminalDialogs.delete(page)
    )
      return;
    this.scanRevision++;
    this.inspect();
  }
  async observeChanges(): Promise<{ present: boolean; revision: number }> {
    await this.inspectChanges();
    return this.state();
  }
  async observe(): Promise<{ present: boolean; revision: number }> {
    const before = this.options.beforeObserve;
    for (;;) {
      const revision = before && await before();
      await this.poll();
      if (!before || revision === await before()) return this.state();
      // A recovery during preflight requires a fresh check before proceeding.
    }
  }
  async check(): Promise<void> {
    if (this.checkpoint) {
      await this.checkpoint();
      return;
    }
    this.assert();
    let wake!: () => void;
    const detected = new Promise<void>((resolve) => {
      wake = resolve;
    });
    this.riskWaiters.add(wake);
    try {
      await Promise.race([this.poll(), detected]);
      this.assert();
    } finally {
      this.riskWaiters.delete(wake);
    }
  }
  assert(): void {
    if (this.risk && !this.checkpoint) throw this.risk;
  }
  async dispose(): Promise<void> {
    this.disposing = true;
    clearInterval(this.timer);
    this.context.off('page', this.attach);
    for (const page of this.pages) {
      page.off('frameattached', this.changed);
      page.off('framedetached', this.changed);
      page.off('framenavigated', this.changed);
      page.off('domcontentloaded', this.changed);
      page.off('dialog', this.dialog);
    }
    await Promise.allSettled(
      [...this.dialogSessions.values()].map(async (pending) => (await pending)?.detach()),
    );
    this.dialogSessions.clear();
    // Let an already-running check finish; otherwise a late visible challenge
    // could be discarded just before the caller accepts identity evidence.
    try {
      await boundedOperation(Promise.resolve(this.checking), 5000, 'PLATFORM_RISK_DISPOSE_TIMEOUT');
    } finally {
      this.stopped = true;
    }
    // The owner separately awaits profiles.close(), including stop verification.
    // Waiting for the close callback here could deadlock if it calls dispose().
  }
}
