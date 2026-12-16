// Syntax is not an allowlist: even an uppercase exception may contain a secret.
const codes = new Set([
  'PRIVATE_RECORD_DECRYPT_FAILED',
  'PRIVATE_RECORD_FORMAT_INVALID',
  'SESSION_TIME_INVALID',
  'INVALID_DEVICE_PROOF',
  'DEVICE_BINDING_CONFLICT',
  'SESSION_EXPIRED',
  'SESSION_REVOKED',
  'SESSION_REPLACED',
  'UNAUTHORIZED',
  'ENOENT',
  'EACCES',
  'EPERM',
  'EBUSY',
  'ERR_INVALID_URL',
  'ERR_INVALID_ARG_TYPE',
  'ECONNRESET',
  'ENOTFOUND',
  'ETIMEDOUT',
  'ERR_ABORTED',
  'ERR_FAILED',
  'ERR_NAME_NOT_RESOLVED',
  'ERR_CONNECTION_CLOSED',
  'ERR_CONNECTION_RESET',
  'ERR_CONNECTION_REFUSED',
  'ERR_TUNNEL_CONNECTION_FAILED',
  'ERR_PROXY_CONNECTION_FAILED',
  'ERR_EMPTY_RESPONSE',
  'ERR_CONNECTION_TIMED_OUT',
  'ERR_TIMED_OUT',
  'ERR_INTERNET_DISCONNECTED',
  'ERR_NETWORK_CHANGED',
  'ERR_HTTP2_PROTOCOL_ERROR',
  'ERR_TOO_MANY_REDIRECTS',
  'ERR_CERT_AUTHORITY_INVALID',
  'PLATFORM_VERIFICATION_REQUIRED',
  'PLATFORM_LOGIN_REQUIRED',
  'PROFILE_IDENTITY_MISMATCH',
  'PLATFORM_CLOUD_BINDING_CHANGED',
  'ADAPTER_CAPABILITY_UNAVAILABLE',
  'PLATFORM_SOURCE_INVALID',
  'PLATFORM_SOURCE_UNAVAILABLE',
  'PLATFORM_SOURCE_NOT_COMMENT',
  'PLATFORM_RECIPIENT_UNCONFIRMED',
  'PLATFORM_SELECTOR_AMBIGUOUS',
  'PLATFORM_GUIDE_UNCONFIRMED',
  'PLATFORM_MESSAGE_INVALID',
  'PLATFORM_MESSAGE_INPUT_UNAVAILABLE',
  'PLATFORM_SEND_RESULT_UNKNOWN',
  'PLATFORM_SEND_REQUEST_MISMATCH',
  'PLATFORM_PREPARATION_REQUIRED',
  'PLATFORM_ACTION_INVALID',
  'PLATFORM_OPERATION_STOPPED',
  'PLATFORM_RESPONSE_TOO_LARGE',
  'PLATFORM_RESPONSE_TIMEOUT',
  'PLATFORM_RESPONSE_READ_FAILED',
  'AI_COMMENT_CONTEXT_CAPACITY_EXCEEDED',
  'PLATFORM_STOP_UNCONFIRMED',
  'PROFILE_OWNER_UNCONFIRMED',
  'PLATFORM_COMMENT_UNCONFIRMED',
  'PLATFORM_COMMENT_PANEL_UNAVAILABLE',
  'PLATFORM_COMMENT_ROWS_UNAVAILABLE',
  'PLATFORM_COMMENT_TARGET_UNAVAILABLE',
  'PLATFORM_COMMENT_REPLY_UNAVAILABLE',
  'PLATFORM_COMMENT_INPUT_UNAVAILABLE',
  'PLATFORM_COMMENT_IDENTITY_MISMATCH',
  'PLATFORM_COMMENT_REPLY_TIMEOUT',
  'PLATFORM_SOURCE_IDENTITY_MISMATCH',
  'PLATFORM_RETRY_EXHAUSTED',
  'DOUYIN_IM_DOCUMENT_REPLACED',
  'DOUYIN_IM_BUFFER_FULL',
  'DOUYIN_IM_ENTRY_UNAVAILABLE',
  'DOUYIN_IM_SDK_UNAVAILABLE',
  'DOUYIN_IM_EVENT_UNAVAILABLE',
  'DOUYIN_IM_BUS_UNAVAILABLE',
  'DOUYIN_IM_SUBSCRIPTION_LOST',
  'DOUYIN_CHAT_CLOSED',
  'DOUYIN_CHAT_BUSY',
  'DOUYIN_HISTORY_INVALID',
  'DOUYIN_SDK_CLEANUP_TIMEOUT',
  'DOUYIN_CAPTURE_DRAIN_TIMEOUT',
  'PLATFORM_LISTENER_STOP_TIMEOUT',
  'PLATFORM_ACCOUNT_OPEN_STOP_TIMEOUT',
  'SEND_EXPIRED',
  'RUNTIME_LIMIT_REACHED',
  'CHAT_AUTHORIZATION_LOST',
  'CHANNEL_OWNER_INVALID',
  'ACCOUNT_BUSY',
  'CHANNEL_DISABLED',
  'SERVER_TIME_UNAVAILABLE',
  'COMMUNICATION_UNAVAILABLE',
  'TASK_REPORT_ACK_INVALID',
  'PLATFORM_IDENTITY_UNCONFIRMED',
  'PLATFORM_LIVE_IDENTITY_UNCONFIRMED',
  'PLATFORM_SEARCH_LOGIN_REQUIRED',
  'PLATFORM_SEARCH_CONTEXT_MISMATCH',
  'PLATFORM_SEARCH_RESPONSE_UNCONFIRMED',
  'PLATFORM_VIDEO_TAB_UNCONFIRMED',
  'PLATFORM_OPERATION_TIMEOUT',
]);

/** Playwright's main-document requestfailed text can contain arbitrary details. */
export function navigationNetworkFailure(text: string | null | undefined): string {
  const code = text?.match(/^net::(ERR_[A-Z0-9_]{1,64})(?=$|[;\s])/)?.[1];
  return code && codes.has(code) ? code : 'BROWSER_NETWORK_ERROR';
}
const collectionOperationStages = [
  'browser',
  'safety-check',
  'live-messages',
  'live-dom',
  'item-open',
  'item-restore',
  'comment-scroll',
  'hosted-context',
] as const;
export type CollectionOperationStage = (typeof collectionOperationStages)[number];
const collectionStages = new WeakMap<Error, CollectionOperationStage>();

const detailSourceReasons = [
  'page',
  'response-redirect',
  'response-url',
  'response-origin',
  'response-userinfo',
  'response-fragment',
  'response-path',
  'response-path-trailing-slash',
  'response-work',
  'work',
] as const;
const publicDouyinDetailDomains = ['douyin.com', 'amemv.com', 'iesdouyin.com', 'zijieapi.com'];

/** Log only recognized platform origins. Never retain arbitrary hosts or URL components. */
function safeDetailResponseOrigin(origin: unknown): string | undefined {
  if (typeof origin !== 'string' || origin.length > 264) return undefined;
  if (origin === 'null') return 'opaque';
  try {
    const url = new URL(origin);
    if (origin !== url.origin || !['https:', 'http:'].includes(url.protocol)) return 'other';
    if (
      !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(url.hostname) ||
      !publicDouyinDetailDomains.some(
        (domain) => url.hostname === domain || url.hostname.endsWith('.' + domain),
      )
    )
      return 'other';
    return url.origin;
  } catch {
    return 'other';
  }
}

const detailSourceFailures = new WeakMap<
  Error,
  Pick<ExecutionDiagnostic, 'detail_source_reason' | 'http_status' | 'detail_response_origin'>
>();

export function recordDetailSourceFailure(
  error: Error,
  reason: string,
  status?: number,
  responseOrigin?: string,
): Error {
  const fixedReason = detailSourceReasons.find((value) => value === reason);
  if (error.message === 'PLATFORM_SOURCE_INVALID' && fixedReason) {
    const origin =
      fixedReason === 'response-origin' ? safeDetailResponseOrigin(responseOrigin) : undefined;
    detailSourceFailures.set(error, {
      detail_source_reason: fixedReason,
      ...(status !== undefined && Number.isInteger(status) && status >= 100 && status <= 599
        ? { http_status: status }
        : {}),
      ...(origin ? { detail_response_origin: origin } : {}),
    });
  }
  return error;
}

/** Keep only an internal fixed stage, preserving the original error and inner failure. */
export function recordCollectionOperationStage(error: unknown, stage: CollectionOperationStage) {
  if (
    error instanceof Error &&
    collectionOperationStages.includes(stage) &&
    !collectionStages.has(error)
  )
    collectionStages.set(error, stage);
}

export interface ExecutionDiagnostic {
  code: string;
  name: string;
  frames: string[];
  operation?: string;
  collection_stage?: CollectionOperationStage;
  detail_source_reason?: (typeof detailSourceReasons)[number];
  http_status?: number;
  detail_response_origin?: string;
  actionability?:
    | 'not-visible'
    | 'not-enabled'
    | 'not-stable'
    | 'outside-viewport'
    | 'intercepted'
    | 'detached'
    | 'navigation'
    | 'unknown';
  causes?: ExecutionDiagnostic[];
}
/** No raw message, full URL, selector, arbitrary property, or absolute stack path is emitted. */
export function platformExecutionDiagnostic(error: unknown): ExecutionDiagnostic {
  const seen = new Set<unknown>();
  const classify = (raw: unknown, depth: number): ExecutionDiagnostic => {
    const result: ExecutionDiagnostic = {
      code: 'EXECUTION_ERROR',
      name: 'UnknownError',
      frames: [],
    };
    try {
      if (!(raw instanceof Error) || seen.has(raw)) return result;
      seen.add(raw);
      const collectionStage = collectionStages.get(raw);
      if (collectionStage) result.collection_stage = collectionStage;
      Object.assign(result, detailSourceFailures.get(raw));
      const message = typeof raw.message === 'string' ? raw.message.slice(0, 32768) : '';
      const name = raw.name;
      if (
        ['Error', 'TypeError', 'RangeError', 'SyntaxError', 'TimeoutError', 'AbortError'].includes(
          name,
        )
      )
        result.name = name;
      const nodeCode = 'code' in raw ? raw.code : null;
      if (codes.has(message)) result.code = message;
      else if (typeof nodeCode === 'string' && codes.has(nodeCode)) result.code = nodeCode;
      else if (message.startsWith('page.goto: net::'))
        result.code = navigationNetworkFailure(message.slice('page.goto: '.length));
      else if (
        /^page\.goto: (?:Page crashed|Navigation failed because page crashed)/i.test(message)
      )
        result.code = 'BROWSER_PAGE_CRASHED';
      else if (/^page\.goto: (?:Frame was detached|Navigating frame was detached)/i.test(message))
        result.code = 'BROWSER_FRAME_DETACHED';
      else if (message.includes('Target page, context or browser has been closed'))
        result.code = 'BROWSER_TARGET_CLOSED';
      else if (message.includes('is interrupted by another navigation'))
        result.code = 'BROWSER_NAVIGATION_INTERRUPTED';
      else if (message.includes('Execution context was destroyed'))
        result.code = 'BROWSER_CONTEXT_DESTROYED';
      else if (message.includes('strict mode violation')) result.code = 'BROWSER_STRICT_MODE';
      else if (
        /Unexpected token.*while parsing (?:css )?selector|is not a valid selector|Unknown engine.*while parsing selector|Malformed selector/.test(
          message,
        )
      )
        result.code = 'BROWSER_SELECTOR_PARSE';
      else if (message.includes('Cannot navigate to invalid URL'))
        result.code = 'BROWSER_NAVIGATION_INVALID_URL';
      else if (message.startsWith('page.goto: Download is starting'))
        result.code = 'BROWSER_NAVIGATION_DOWNLOAD';
      else if (/^(?:\w+\.\w+: )?Protocol error/.test(message))
        result.code = 'BROWSER_PROTOCOL_ERROR';
      else if (name === 'TimeoutError') result.code = 'BROWSER_TIMEOUT';
      else if (name === 'AbortError') result.code = 'OPERATION_ABORTED';
      const operation = message.match(
        /^(page\.(?:goto|evaluate|exposeBinding|close|waitForResponse)|locator\.(?:count|click|fill|press|waitFor|evaluate|evaluateAll)|browserContext\.(?:newPage|close|newCDPSession)|cdpSession\.send):/,
      )?.[1];
      if (operation) result.operation = operation;
      if (operation === 'locator.click' && name === 'TimeoutError') {
        // Keep only the last recognized Playwright wait reason. Call logs can
        // contain complete DOM nodes, selectors and URLs; never copy their text.
        const reasons: [RegExp, NonNullable<ExecutionDiagnostic['actionability']>][] = [
          [/element is not visible/g, 'not-visible'],
          [/element is not enabled/g, 'not-enabled'],
          [/element is not stable/g, 'not-stable'],
          [/element is outside of the viewport/g, 'outside-viewport'],
          [/intercepts pointer events/g, 'intercepted'],
          [/element was detached|element is not attached/g, 'detached'],
          [
            /waiting for scheduled navigations to finish|waiting for.*navigation to finish/g,
            'navigation',
          ],
        ];
        let latest = -1;
        result.actionability = 'unknown';
        for (const [pattern, reason] of reasons)
          for (const match of message.matchAll(pattern))
            if (match.index > latest) {
              latest = match.index;
              result.actionability = reason;
            }
      }
      const stack = typeof raw.stack === 'string' ? raw.stack.slice(0, 65536) : '';
      for (const line of stack.split(/\r?\n/).slice(1, 40)) {
        if (!/^\s+at /.test(line)) continue;
        const source = line.match(
          /(?:[/\\]|\b)(auth|device-identity|private-storage|windows-private-path|filesystem|collect-chain|collect|douyin|douyin-guide|douyin-chat|comment-scroll|hosted-context|hosted-detail|outreach-chain|comment-target|risk-guard|platform-task-runner|profile-manager|interaction)\.(?:js|ts):(\d{1,7}):(\d{1,5})(?:\)|$)/,
        );
        const bundle = line.match(
          /[/\\]main[/\\]index\.(?:js|cjs|mjs):(\d{1,7}):(\d{1,5})(?:\)|$)/,
        );
        if (source) result.frames.push(`${source[1]}:${source[2]}:${source[3]}`);
        else if (bundle) result.frames.push(`main-bundle:${bundle[1]}:${bundle[2]}`);
        if (result.frames.length === 6) break;
      }
      if (depth < 2 && raw.cause instanceof Error && !seen.has(raw.cause))
        result.causes = [classify(raw.cause, depth + 1)];
    } catch {
      // Throwing getters must not change business execution.
    }
    return result;
  };
  return classify(error, 0);
}
