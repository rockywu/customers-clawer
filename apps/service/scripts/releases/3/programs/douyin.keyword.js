// Customers Clawer v3 douyin.keyword

// plugins/playwright-tools/src/collect-chain.ts
import { setTimeout as delay2 } from "node:timers/promises";

// plugins/playwright-tools/src/platform-url.ts
var domains = {
  douyin: [
    "douyin.com",
    "douyinpic.com",
    "douyincdn.com",
    "douyinstatic.com",
    "byteimg.com",
    "bytedance.com",
    "snssdk.com",
    "pstatp.com",
    "ibytedtos.com",
    "bytescm.com",
    "bytetos.com"
  ],
  kuaishou: ["kuaishou.com", "gifshow.com", "kwimgs.com", "ksapisrv.com"]
};
function permittedPlatformUrl(platform, value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password && (!url.port || url.port === "443") && domains[platform].some((host) => url.hostname === host || url.hostname.endsWith(`.${host}`));
  } catch {
    return false;
  }
}

// plugins/playwright-tools/src/source.ts
function collectedSourceUrl(chain, value) {
  const url = new URL(value);
  const tracking = Array.from(url.searchParams.keys()).filter(
    (key) => ["previous_page", "previous_page_id", "enter_from", "from"].includes(key) || key.startsWith("utm_")
  );
  for (const key of tracking) url.searchParams.delete(key);
  return sourceUrl(chain, url.href);
}
function liveEntryUrl(chain, value) {
  const url = new URL(value);
  chain.normalizeLiveEntry?.(url);
  return sourceUrl(chain, url.href);
}
function sourceUrl(chain, value) {
  const url = new URL(value);
  const domain = { douyin: "douyin.com", kuaishou: "kuaishou.com" }[chain.platform];
  if (url.protocol !== "https:" || url.username || url.password || url.port || url.hash || ![`www.${domain}`, `live.${domain}`].includes(url.hostname) || [...url.searchParams.keys()].some(
    (key) => !["modal_id", "xsec_token", "xsec_source", "room_id", "liveStreamId"].includes(key)
  ))
    throw new Error("PLATFORM_SOURCE_INVALID");
  return url;
}

// plugins/playwright-tools/src/interaction.ts
import { setTimeout as delay } from "node:timers/promises";

// plugins/playwright-tools/src/collection-countdown.ts
import { randomUUID } from "node:crypto";

// plugins/playwright-tools/src/browser-waiting.ts
var browserOverlayAppearance = {
  hostStyle: "all:initial;position:fixed;top:24px;right:24px;z-index:2147483647;pointer-events:none",
  stylesheet: `
    :host { pointer-events:none }
    :host([hidden]) { display:none !important }
    :host([data-placement="top-center"]) { left:50% !important; right:auto !important;
      transform:translateX(-50%) !important }
    * { box-sizing:border-box }
    .card { position:relative; width:240px; max-width:calc(100vw - 32px); padding:14px 18px;
      overflow:hidden; color:#f8fafc; font:14px/1.5 system-ui,"Microsoft YaHei",sans-serif;
      background:linear-gradient(135deg,rgba(15,23,42,.96),rgba(30,41,59,.94));
      border:1px solid #ffffff24; border-radius:16px; box-shadow:0 8px 24px #0f172a52;
      pointer-events:none }
    .row { display:flex; align-items:center; gap:12px }
    .spinner { width:22px; height:22px; flex:none; border:2px solid #ffffff33;
      border-top-color:#93c5fd; border-radius:50%; animation:spin .8s linear infinite }
    .count { margin:6px 0 0 34px; font-size:12px; color:#cbd5e1; font-variant-numeric:tabular-nums }
    .progress { position:absolute; bottom:0; left:0; height:3px; background:#93c5fd;
      width:100%; transform-origin:left }
    @keyframes spin { to { transform:rotate(360deg) } }
    @media(prefers-reduced-motion:reduce) { .spinner { animation:none } }
    @media(max-width:480px) { :host { top:16px !important; right:16px !important } }
  `
};
function renderBrowserWaiting(state) {
  const key = state?.hostId ?? "__aaas_rpa_waiting__";
  const previous = document.getElementById(key);
  if (!state) {
    previous?.cleanup?.();
    return;
  }
  const collection = state.collectionUrl !== void 0;
  const now = () => collection ? performance.timeOrigin + performance.now() : Date.now();
  if (collection && location.href !== state.collectionUrl || (collection || state.removeAtDeadline) && state.deadline !== null && state.deadline <= now())
    return;
  if (previous?.operation === state.id) return;
  previous?.cleanup?.();
  if (!document.documentElement) return;
  const host = document.createElement("div");
  host.id = key;
  host.operation = state.id;
  if (collection) host.dataset.placement = "top-center";
  host.style.cssText = state.appearance.hostStyle;
  const root = host.attachShadow({ mode: "closed" });
  const style = document.createElement("style");
  style.textContent = state.appearance.stylesheet;
  const card = document.createElement("div");
  card.className = "card";
  const row = document.createElement("div");
  row.className = "row";
  const spinner = document.createElement("span");
  spinner.className = "spinner";
  spinner.setAttribute("aria-hidden", "true");
  const label = document.createElement("span");
  label.setAttribute("role", "status");
  label.textContent = state.label ?? (state.deadline === null ? "\u6B63\u5728\u52A0\u8F7D\uFF0C\u8BF7\u7A0D\u5019" : "\u6B63\u5728\u7B49\u5F85\uFF0C\u8BF7\u7A0D\u5019");
  row.append(spinner, label);
  card.append(row);
  let timer;
  host.cleanup = () => {
    if (timer !== void 0) clearInterval(timer);
    window.removeEventListener("pagehide", host.cleanup);
    host.remove();
  };
  host.addEventListener("aaas-wait-ended", host.cleanup, { once: true });
  window.addEventListener("pagehide", host.cleanup, { once: true });
  root.append(style, card);
  document.documentElement.append(host);
  if (state.deadline !== null) {
    const count = document.createElement("div");
    count.className = "count";
    const progress = document.createElement("div");
    progress.className = "progress";
    progress.setAttribute("aria-hidden", "true");
    card.append(count, progress);
    const total = Math.max(1, state.deadline - now());
    const update = () => {
      const remaining = Math.max(0, state.deadline - now());
      if (!host.isConnected || collection && location.href !== state.collectionUrl || !remaining && (collection || state.removeAtDeadline)) {
        host.cleanup?.();
        return;
      }
      count.textContent = `\u5269\u4F59 ${(remaining / 1e3).toFixed(1)} \u79D2`;
      progress.style.transform = `scaleX(${Math.min(1, remaining / total)})`;
      if (!remaining && timer !== void 0) clearInterval(timer);
    };
    timer = setInterval(update, 100);
    update();
  }
}

// plugins/playwright-tools/src/collection-countdown.ts
function showCollectionCountdown(page, until, phase) {
  const id2 = `aaas-collection-wait-${randomUUID()}`;
  const url = page.url();
  const render = Promise.resolve().then(
    () => page.evaluate(renderBrowserWaiting, {
      id: id2,
      hostId: id2,
      deadline: until,
      collectionUrl: url,
      label: phase,
      appearance: browserOverlayAppearance
    })
  ).catch(() => {
  });
  return () => {
    void render.then(
      () => page.evaluate(
        (id3) => document.getElementById(id3)?.dispatchEvent(new Event("aaas-wait-ended")),
        id2
      )
    ).catch(() => {
    });
  };
}

// plugins/playwright-tools/src/interaction.ts
async function pauseInteraction(runtime, minimum = 500, maximum = 1500) {
  await waitInteraction(runtime, minimum, maximum);
}
async function pauseCollectionInteraction(runtime, minimum, maximum, phase) {
  await waitInteraction(
    runtime,
    minimum,
    maximum,
    (until) => showCollectionCountdown(runtime.page, until, phase)
  );
}
async function waitInteraction(runtime, minimum, maximum, display) {
  await runtime.check();
  runtime.signal.throwIfAborted();
  const duration = minimum + Math.floor(Math.random() * (maximum - minimum + 1));
  if (runtime.remaining() <= duration) throw new Error("SEND_EXPIRED");
  const until = performance.timeOrigin + performance.now() + duration;
  const timer = delay(duration, void 0, { signal: runtime.signal });
  let clear;
  try {
    try {
      clear = display?.(until);
    } catch {
    }
    await timer;
  } finally {
    clear?.();
  }
  await runtime.check();
  runtime.signal.throwIfAborted();
  if (runtime.remaining() <= 0) throw new Error("SEND_EXPIRED");
}

// plugins/playwright-tools/src/bounded-operation.ts
async function boundedOperation(operation, timeoutMs, code, signal) {
  let timer;
  let aborted;
  try {
    return await Promise.race([
      operation,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(code)), timeoutMs);
        aborted = () => reject(signal?.reason ?? new Error("PLATFORM_OPERATION_ABORTED"));
        if (signal?.aborted) aborted();
        else signal?.addEventListener("abort", aborted, { once: true });
      })
    ]);
  } finally {
    clearTimeout(timer);
    if (aborted) signal?.removeEventListener("abort", aborted);
  }
}

// plugins/playwright-tools/src/platform-execution-diagnostic.ts
var codes = /* @__PURE__ */ new Set([
  "PRIVATE_RECORD_DECRYPT_FAILED",
  "PRIVATE_RECORD_FORMAT_INVALID",
  "SESSION_TIME_INVALID",
  "INVALID_DEVICE_PROOF",
  "DEVICE_BINDING_CONFLICT",
  "SESSION_EXPIRED",
  "SESSION_REVOKED",
  "SESSION_REPLACED",
  "UNAUTHORIZED",
  "ENOENT",
  "EACCES",
  "EPERM",
  "EBUSY",
  "ERR_INVALID_URL",
  "ERR_INVALID_ARG_TYPE",
  "ECONNRESET",
  "ENOTFOUND",
  "ETIMEDOUT",
  "ERR_ABORTED",
  "ERR_FAILED",
  "ERR_NAME_NOT_RESOLVED",
  "ERR_CONNECTION_CLOSED",
  "ERR_CONNECTION_RESET",
  "ERR_CONNECTION_REFUSED",
  "ERR_TUNNEL_CONNECTION_FAILED",
  "ERR_PROXY_CONNECTION_FAILED",
  "ERR_EMPTY_RESPONSE",
  "ERR_CONNECTION_TIMED_OUT",
  "ERR_TIMED_OUT",
  "ERR_INTERNET_DISCONNECTED",
  "ERR_NETWORK_CHANGED",
  "ERR_HTTP2_PROTOCOL_ERROR",
  "ERR_TOO_MANY_REDIRECTS",
  "ERR_CERT_AUTHORITY_INVALID",
  "PLATFORM_VERIFICATION_REQUIRED",
  "PLATFORM_LOGIN_REQUIRED",
  "PROFILE_IDENTITY_MISMATCH",
  "PLATFORM_CLOUD_BINDING_CHANGED",
  "ADAPTER_CAPABILITY_UNAVAILABLE",
  "PLATFORM_SOURCE_INVALID",
  "PLATFORM_SOURCE_UNAVAILABLE",
  "PLATFORM_SOURCE_NOT_COMMENT",
  "PLATFORM_RECIPIENT_UNCONFIRMED",
  "PLATFORM_SELECTOR_AMBIGUOUS",
  "PLATFORM_GUIDE_UNCONFIRMED",
  "PLATFORM_MESSAGE_INVALID",
  "PLATFORM_MESSAGE_INPUT_UNAVAILABLE",
  "PLATFORM_SEND_RESULT_UNKNOWN",
  "PLATFORM_SEND_REQUEST_MISMATCH",
  "PLATFORM_PREPARATION_REQUIRED",
  "PLATFORM_ACTION_INVALID",
  "PLATFORM_OPERATION_STOPPED",
  "PLATFORM_RESPONSE_TOO_LARGE",
  "PLATFORM_RESPONSE_TIMEOUT",
  "PLATFORM_RESPONSE_READ_FAILED",
  "AI_COMMENT_CONTEXT_CAPACITY_EXCEEDED",
  "PLATFORM_STOP_UNCONFIRMED",
  "PROFILE_OWNER_UNCONFIRMED",
  "PLATFORM_COMMENT_UNCONFIRMED",
  "PLATFORM_COMMENT_PANEL_UNAVAILABLE",
  "PLATFORM_COMMENT_ROWS_UNAVAILABLE",
  "PLATFORM_COMMENT_TARGET_UNAVAILABLE",
  "PLATFORM_COMMENT_REPLY_UNAVAILABLE",
  "PLATFORM_COMMENT_INPUT_UNAVAILABLE",
  "PLATFORM_COMMENT_IDENTITY_MISMATCH",
  "PLATFORM_COMMENT_REPLY_TIMEOUT",
  "PLATFORM_SOURCE_IDENTITY_MISMATCH",
  "PLATFORM_RETRY_EXHAUSTED",
  "DOUYIN_IM_DOCUMENT_REPLACED",
  "DOUYIN_IM_BUFFER_FULL",
  "DOUYIN_IM_ENTRY_UNAVAILABLE",
  "DOUYIN_IM_SDK_UNAVAILABLE",
  "DOUYIN_IM_EVENT_UNAVAILABLE",
  "DOUYIN_IM_BUS_UNAVAILABLE",
  "DOUYIN_IM_SUBSCRIPTION_LOST",
  "DOUYIN_CHAT_CLOSED",
  "DOUYIN_CHAT_BUSY",
  "DOUYIN_HISTORY_INVALID",
  "DOUYIN_SDK_CLEANUP_TIMEOUT",
  "DOUYIN_CAPTURE_DRAIN_TIMEOUT",
  "PLATFORM_LISTENER_STOP_TIMEOUT",
  "PLATFORM_ACCOUNT_OPEN_STOP_TIMEOUT",
  "SEND_EXPIRED",
  "RUNTIME_LIMIT_REACHED",
  "CHAT_AUTHORIZATION_LOST",
  "CHANNEL_OWNER_INVALID",
  "ACCOUNT_BUSY",
  "CHANNEL_DISABLED",
  "SERVER_TIME_UNAVAILABLE",
  "COMMUNICATION_UNAVAILABLE",
  "TASK_REPORT_ACK_INVALID",
  "PLATFORM_IDENTITY_UNCONFIRMED",
  "PLATFORM_LIVE_IDENTITY_UNCONFIRMED",
  "PLATFORM_SEARCH_LOGIN_REQUIRED",
  "PLATFORM_SEARCH_CONTEXT_MISMATCH",
  "PLATFORM_SEARCH_RESPONSE_UNCONFIRMED",
  "PLATFORM_VIDEO_TAB_UNCONFIRMED",
  "PLATFORM_OPERATION_TIMEOUT"
]);
function navigationNetworkFailure(text3) {
  const code = text3?.match(/^net::(ERR_[A-Z0-9_]{1,64})(?=$|[;\s])/)?.[1];
  return code && codes.has(code) ? code : "BROWSER_NETWORK_ERROR";
}
var collectionOperationStages = [
  "browser",
  "safety-check",
  "live-messages",
  "live-dom",
  "item-open",
  "item-restore",
  "comment-scroll",
  "hosted-context"
];
var collectionStages = /* @__PURE__ */ new WeakMap();
var detailSourceReasons = [
  "page",
  "response-redirect",
  "response-url",
  "response-origin",
  "response-userinfo",
  "response-fragment",
  "response-path",
  "response-path-trailing-slash",
  "response-work",
  "work"
];
var publicDouyinDetailDomains = ["douyin.com", "amemv.com", "iesdouyin.com", "zijieapi.com"];
function safeDetailResponseOrigin(origin) {
  if (typeof origin !== "string" || origin.length > 264) return void 0;
  if (origin === "null") return "opaque";
  try {
    const url = new URL(origin);
    if (origin !== url.origin || !["https:", "http:"].includes(url.protocol)) return "other";
    if (!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(url.hostname) || !publicDouyinDetailDomains.some(
      (domain) => url.hostname === domain || url.hostname.endsWith("." + domain)
    ))
      return "other";
    return url.origin;
  } catch {
    return "other";
  }
}
var detailSourceFailures = /* @__PURE__ */ new WeakMap();
function recordDetailSourceFailure(error, reason, status, responseOrigin) {
  const fixedReason = detailSourceReasons.find((value) => value === reason);
  if (error.message === "PLATFORM_SOURCE_INVALID" && fixedReason) {
    const origin = fixedReason === "response-origin" ? safeDetailResponseOrigin(responseOrigin) : void 0;
    detailSourceFailures.set(error, {
      detail_source_reason: fixedReason,
      ...status !== void 0 && Number.isInteger(status) && status >= 100 && status <= 599 ? { http_status: status } : {},
      ...origin ? { detail_response_origin: origin } : {}
    });
  }
  return error;
}
function recordCollectionOperationStage(error, stage) {
  if (error instanceof Error && collectionOperationStages.includes(stage) && !collectionStages.has(error))
    collectionStages.set(error, stage);
}
function platformExecutionDiagnostic(error) {
  const seen = /* @__PURE__ */ new Set();
  const classify = (raw, depth) => {
    const result = {
      code: "EXECUTION_ERROR",
      name: "UnknownError",
      frames: []
    };
    try {
      if (!(raw instanceof Error) || seen.has(raw)) return result;
      seen.add(raw);
      const collectionStage = collectionStages.get(raw);
      if (collectionStage) result.collection_stage = collectionStage;
      Object.assign(result, detailSourceFailures.get(raw));
      const message = typeof raw.message === "string" ? raw.message.slice(0, 32768) : "";
      const name = raw.name;
      if (["Error", "TypeError", "RangeError", "SyntaxError", "TimeoutError", "AbortError"].includes(
        name
      ))
        result.name = name;
      const nodeCode = "code" in raw ? raw.code : null;
      if (codes.has(message)) result.code = message;
      else if (typeof nodeCode === "string" && codes.has(nodeCode)) result.code = nodeCode;
      else if (message.startsWith("page.goto: net::"))
        result.code = navigationNetworkFailure(message.slice("page.goto: ".length));
      else if (/^page\.goto: (?:Page crashed|Navigation failed because page crashed)/i.test(message))
        result.code = "BROWSER_PAGE_CRASHED";
      else if (/^page\.goto: (?:Frame was detached|Navigating frame was detached)/i.test(message))
        result.code = "BROWSER_FRAME_DETACHED";
      else if (message.includes("Target page, context or browser has been closed"))
        result.code = "BROWSER_TARGET_CLOSED";
      else if (message.includes("is interrupted by another navigation"))
        result.code = "BROWSER_NAVIGATION_INTERRUPTED";
      else if (message.includes("Execution context was destroyed"))
        result.code = "BROWSER_CONTEXT_DESTROYED";
      else if (message.includes("strict mode violation")) result.code = "BROWSER_STRICT_MODE";
      else if (/Unexpected token.*while parsing (?:css )?selector|is not a valid selector|Unknown engine.*while parsing selector|Malformed selector/.test(
        message
      ))
        result.code = "BROWSER_SELECTOR_PARSE";
      else if (message.includes("Cannot navigate to invalid URL"))
        result.code = "BROWSER_NAVIGATION_INVALID_URL";
      else if (message.startsWith("page.goto: Download is starting"))
        result.code = "BROWSER_NAVIGATION_DOWNLOAD";
      else if (/^(?:\w+\.\w+: )?Protocol error/.test(message))
        result.code = "BROWSER_PROTOCOL_ERROR";
      else if (name === "TimeoutError") result.code = "BROWSER_TIMEOUT";
      else if (name === "AbortError") result.code = "OPERATION_ABORTED";
      const operation = message.match(
        /^(page\.(?:goto|evaluate|exposeBinding|close|waitForResponse)|locator\.(?:count|click|fill|press|waitFor|evaluate|evaluateAll)|browserContext\.(?:newPage|close|newCDPSession)|cdpSession\.send):/
      )?.[1];
      if (operation) result.operation = operation;
      if (operation === "locator.click" && name === "TimeoutError") {
        const reasons = [
          [/element is not visible/g, "not-visible"],
          [/element is not enabled/g, "not-enabled"],
          [/element is not stable/g, "not-stable"],
          [/element is outside of the viewport/g, "outside-viewport"],
          [/intercepts pointer events/g, "intercepted"],
          [/element was detached|element is not attached/g, "detached"],
          [
            /waiting for scheduled navigations to finish|waiting for.*navigation to finish/g,
            "navigation"
          ]
        ];
        let latest = -1;
        result.actionability = "unknown";
        for (const [pattern, reason] of reasons)
          for (const match of message.matchAll(pattern))
            if (match.index > latest) {
              latest = match.index;
              result.actionability = reason;
            }
      }
      const stack = typeof raw.stack === "string" ? raw.stack.slice(0, 65536) : "";
      for (const line of stack.split(/\r?\n/).slice(1, 40)) {
        if (!/^\s+at /.test(line)) continue;
        const source = line.match(
          /(?:[/\\]|\b)(auth|device-identity|private-storage|windows-private-path|filesystem|collect-chain|collect|douyin|douyin-guide|douyin-chat|comment-scroll|hosted-context|hosted-detail|outreach-chain|comment-target|risk-guard|platform-task-runner|profile-manager|interaction)\.(?:js|ts):(\d{1,7}):(\d{1,5})(?:\)|$)/
        );
        const bundle = line.match(
          /[/\\]main[/\\]index\.(?:js|cjs|mjs):(\d{1,7}):(\d{1,5})(?:\)|$)/
        );
        if (source) result.frames.push(`${source[1]}:${source[2]}:${source[3]}`);
        else if (bundle) result.frames.push(`main-bundle:${bundle[1]}:${bundle[2]}`);
        if (result.frames.length === 6) break;
      }
      if (depth < 2 && raw.cause instanceof Error && !seen.has(raw.cause))
        result.causes = [classify(raw.cause, depth + 1)];
    } catch {
    }
    return result;
  };
  return classify(error, 0);
}

// plugins/playwright-tools/src/recovery-body.ts
var valueType = (value) => value === void 0 ? "missing" : value === null ? "null" : Array.isArray(value) ? "array" : ["object", "string", "number", "boolean"].includes(typeof value) ? typeof value : "other";
var empty = (result, size = "unknown") => ({
  value: null,
  result,
  size,
  format: "unknown",
  frames: 0,
  status_type: "missing",
  data_type: "missing"
});
var shape = (value) => {
  const object6 = value !== null && typeof value === "object" && !Array.isArray(value) ? value : {};
  return { status_type: valueType(object6.status_code), data_type: valueType(object6.data) };
};
async function readRecoveryBody(response, limit, timeoutMs = 5e3) {
  if (Number(response.headers()["content-length"] ?? 0) > limit)
    return empty("too-large", "over-limit");
  let timer;
  try {
    const bytes = await Promise.race([
      response.body(),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve(null), Math.max(1, timeoutMs));
      })
    ]);
    if (bytes === null) return empty("timeout");
    if (bytes.length > limit) return empty("too-large", "over-limit");
    if (bytes.length === 0) return empty("empty", "empty");
    const size = bytes.length <= 65536 ? "up-to-64k" : "up-to-2m";
    const text3 = bytes.toString("utf8");
    try {
      const value = JSON.parse(text3);
      return {
        value,
        result: "json",
        size,
        format: Array.isArray(value) ? "json-array" : value !== null && typeof value === "object" ? "json-object" : "json-scalar",
        frames: 1,
        ...shape(value)
      };
    } catch {
      const lines = text3.split(/\r?\n/, 16).map((line) => line.trim()).filter(Boolean).slice(0, 8);
      const sse = lines.some((line) => /^(?:data|event|id|retry):/.test(line));
      const payloads = sse ? lines.filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trim()) : lines;
      const parsed = [];
      for (const payload of payloads) {
        try {
          parsed.push(JSON.parse(payload));
        } catch {
          break;
        }
      }
      return {
        value: null,
        result: "non-json",
        size,
        format: sse ? "sse" : payloads.length >= 2 && parsed.length === payloads.length ? "ndjson" : "other",
        frames: parsed.length,
        ...shape(parsed[0])
      };
    }
  } catch {
    return empty("read-failed");
  } finally {
    clearTimeout(timer);
  }
}

// plugins/playwright-tools/src/comment-pagination.ts
var CommentPagination = class {
  constructor(maxPages = Infinity) {
    this.maxPages = maxPages;
  }
  maxPages;
  cursor = 0;
  pages = 0;
  complete = false;
  pending = /* @__PURE__ */ new Map();
  get limitReached() {
    return this.pages >= this.maxPages;
  }
  observe(requestCursor, cursor, more, value) {
    if (this.complete || this.limitReached || !requestCursor || !/^\d+$/.test(requestCursor))
      return [];
    const from = Number(requestCursor);
    const next = typeof cursor === "number" ? cursor : NaN;
    if (!Number.isSafeInteger(from) || !Number.isSafeInteger(next) || next < from || ![0, 1, false, true].includes(more) || Boolean(more) && next === from || from < this.cursor || this.pending.has(from) || this.pending.size >= 80)
      return [];
    this.pending.set(from, { cursor: next, more: Boolean(more), value });
    const accepted = [];
    while (!this.complete && !this.limitReached) {
      const page = this.pending.get(this.cursor);
      if (!page) break;
      this.pending.delete(this.cursor);
      this.cursor = page.cursor;
      this.pages++;
      this.complete = !page.more;
      if (page.value !== void 0) accepted.push(page.value);
    }
    if (this.complete || this.limitReached) this.pending.clear();
    return accepted;
  }
};

// plugins/playwright-tools/src/hosted-comment-pages.ts
var HostedCommentPages = class {
  constructor(cursor, limit) {
    this.cursor = cursor;
    this.limit = limit;
    if (!Number.isSafeInteger(limit) || limit < 1) throw new Error("AI_COMMENT_RANGE_INVALID");
  }
  cursor;
  limit;
  pages = 0;
  complete = false;
  consumed = /* @__PURE__ */ new Set();
  pending = /* @__PURE__ */ new Map();
  get limitReached() {
    return this.pages >= this.limit;
  }
  observe(from, next, more, value) {
    if (this.consumed.has(from) || this.complete || this.limitReached || from.length > 256 || next.length > 256 || more && (!next || next === from) || this.pending.has(from) || this.pending.size >= 80)
      return [];
    this.pending.set(from, { next, more, value });
    const accepted = [];
    while (!this.complete && !this.limitReached) {
      const page = this.pending.get(this.cursor);
      if (!page) break;
      this.pending.delete(this.cursor);
      this.consumed.add(this.cursor);
      if (page.more && this.consumed.has(page.next))
        throw new Error("PLATFORM_COMMENT_CURSOR_INVALID");
      this.cursor = page.next;
      this.pages++;
      this.complete = !page.more;
      accepted.push(page.value);
    }
    if (this.complete || this.limitReached) this.pending.clear();
    return accepted;
  }
};

// plugins/playwright-tools/src/content-freshness.ts
var contentFreshnessPolicy = Object.freeze({ version: 1, days: 180 });
var windowMs = contentFreshnessPolicy.days * 864e5;
function recentPublication(value, now = Date.now()) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T/.test(value)) return false;
  const at = Date.parse(value);
  return Number.isFinite(now) && Number.isFinite(at) && new Date(at).toISOString() === value && at <= now && at >= now - windowMs;
}
function requireContentTimePolicy(value) {
  const policy = value;
  if (policy?.version !== 1 || policy.days !== 180)
    throw new Error("CONTENT_TIME_POLICY_UNSUPPORTED");
}

// plugins/playwright-tools/src/types.ts
var object = (value) => value && typeof value === "object" && !Array.isArray(value) ? value : {};
var string = (...values) => values.find((value) => typeof value === "string" && value.trim()) ?? "";
var identifier = (...values) => {
  const value = string(...values);
  return /^[A-Za-z0-9_-]{1,256}$/.test(value) ? value : "";
};
function published(value) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) return null;
  const date = new Date(value < 1e10 ? value * 1e3 : value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}
function bounded(candidates) {
  return candidates.filter(
    (v) => v.id && v.subject && v.item && v.name && v.text && v.name.length <= 200 && v.text.length <= 2e3
  ).slice(0, 200);
}

// plugins/playwright-tools/src/collect-chain.ts
var collectionPacing = {
  beforeSearch: [3e3, 4e3],
  beforeFill: [1500, 2e3],
  beforeSubmit: [1500, 2500],
  listReady: [3500, 4500],
  beforeWork: [1500, 2500],
  workOpened: [3500, 4500],
  commentsOpened: [5e3, 6e3],
  listRestored: [2500, 3500]
};
var countdownPhases = {
  beforeSearch: "\u51C6\u5907\u641C\u7D22",
  listReady: "\u8BFB\u53D6\u4F5C\u54C1\u5217\u8868\u524D",
  workOpened: "\u4F5C\u54C1\u5DF2\u6253\u5F00",
  commentsOpened: "\u8BFB\u53D6\u8BC4\u8BBA\u524D",
  listRestored: "\u5DF2\u8FD4\u56DE\u5217\u8868"
};
async function collectChainAttempt(chain, runtime, entry, limits, progress, submit, checkpoint, recovery) {
  const { page } = runtime;
  requireContentTimePolicy(limits.contentTimePolicy ?? contentFreshnessPolicy);
  const itemStageController = new AbortController();
  const signal = chain.itemStageBudgetMs ? AbortSignal.any([runtime.signal, itemStageController.signal]) : runtime.signal;
  runtime = { ...runtime, signal };
  let xhsEditor;
  let searchResults;
  let searchResponse;
  let peerWorks;
  let retainedItem;
  let observedItem;
  let openedUnlinked;
  const releaseItem = async () => {
    const observed = observedItem;
    observedItem = void 0;
    const retained = retainedItem;
    retainedItem = void 0;
    try {
      observed?.dispose();
    } finally {
      await retained?.dispose();
    }
  };
  let actions = recovery.actions;
  const continuous = limits.untilTarget === true;
  const itemStageBudget = () => chain.itemStageBudgetMs ? Math.max(1, Math.min(chain.itemStageBudgetMs, runtime.remaining())) : 1e4;
  const operation = async (value, timeout = 1e4, stage2 = "browser") => {
    const started2 = performance.now();
    try {
      return await boundedOperation(value, timeout, "PLATFORM_OPERATION_TIMEOUT", signal);
    } catch (error) {
      recordCollectionOperationStage(error, stage2);
      const aborted = signal.aborted;
      if (!aborted && chain.itemStageBudgetMs && (stage2 === "item-open" || stage2 === "item-restore") && error instanceof Error && error.message === "PLATFORM_OPERATION_TIMEOUT") {
        if (!runtime.verificationPending?.()) itemStageController.abort(error);
      }
      console.warn(
        "PLATFORM_COLLECTION_OPERATION_DIAGNOSTIC",
        JSON.stringify({
          at: (/* @__PURE__ */ new Date()).toISOString(),
          stage: stage2,
          code: aborted ? "ABORTED" : error instanceof Error && error.message === "PLATFORM_OPERATION_TIMEOUT" ? "TIMEOUT" : "FAILED",
          elapsed_ms: Math.round(performance.now() - started2),
          error: platformExecutionDiagnostic(error)
        })
      );
      throw error;
    }
  };
  const originalCheck = runtime.check;
  let lastProgress = 0;
  let lastReportedStage;
  let reporting = null;
  const publish = async (force = false) => {
    if (reporting) {
      await reporting;
      if (!force && progress.stage === lastReportedStage) return;
    }
    if (!force && progress.stage === lastReportedStage && performance.now() - lastProgress < 5e3)
      return;
    lastProgress = performance.now();
    lastReportedStage = progress.stage;
    progress.progressUpdatedAt = (/* @__PURE__ */ new Date()).toISOString();
    reporting = checkpoint(progress).finally(() => {
      reporting = null;
    });
    await reporting;
  };
  const check = async () => {
    signal.throwIfAborted();
    await originalCheck();
    signal.throwIfAborted();
    const retained = retainedItem;
    try {
      await retained?.check();
    } catch (error) {
      if (retained === retainedItem) throw error;
    }
    signal.throwIfAborted();
    await publish();
    signal.throwIfAborted();
  };
  runtime = { ...runtime, check };
  const observeList = async (phase) => {
    if (!chain.observeList || !runtime.observeList) return;
    const observation = await chain.observeList(page, signal, runtime.remaining());
    await check();
    signal.throwIfAborted();
    runtime.observeList({
      phase,
      remaining_ms: Math.max(0, Math.floor(runtime.remaining())),
      observation
    });
  };
  const scriptLimit = (op, hardLimit) => runtime.release ? Math.max(1, Math.min(hardLimit, runtime.release.timeout(op), runtime.remaining())) : hardLimit;
  async function waitForRule(name, locator) {
    const ms = runtime.release?.waits[name];
    if (!ms) return;
    await check();
    if (!permittedPlatformUrl(chain.platform, page.url())) throw new Error("PLATFORM_SOURCE_INVALID");
    await locator.first().waitFor({ state: "visible", timeout: Math.max(1, Math.min(ms, runtime.remaining())) });
    await check();
    if (!permittedPlatformUrl(chain.platform, page.url())) throw new Error("PLATFORM_SOURCE_INVALID");
  }
  const started = performance.now();
  const stageMs = { search: 0, list: 0, comments: 0, submit: 0 };
  let stage = chain.mode === "keyword" ? "search" : "list";
  let stageStarted = started;
  progress.stage = chain.mode === "live" ? "live" : stage;
  const enter = (next) => {
    const now = performance.now();
    stageMs[stage] += now - stageStarted;
    stage = next;
    progress.stage = chain.mode === "live" && next !== "submit" ? "live" : next;
    stageStarted = now;
  };
  const finish = (reason, more = true) => {
    if (continuous && !(limits.videoCommenting?.leadGoal && ["SCAN_LIMIT", "SOURCE_STALLED", "OUTREACH_QUOTA_REACHED", "BUDGET_EXHAUSTED"].includes(
      reason
    )) && (progress.confirmed < limits.target || limits.videoCommenting && reason !== "TARGET_REACHED") && reason !== "AI_OUTREACH_PENDING")
      throw new Error(`PLATFORM_COLLECTION_${reason}`);
    progress.summary = {
      reason: reason === "AI_OUTREACH_PENDING" ? reason : !limits.videoCommenting && progress.confirmed >= limits.target ? "TARGET_REACHED" : !continuous && (progress.scanned >= limits.scans || progress.events.length >= 100) ? "SCAN_LIMIT" : reason,
      processed_items: progress.processedItems ?? 0,
      acknowledged_comments: progress.scanned,
      read_count: progress.readCount ?? 0,
      matched_count: progress.matchedCount ?? 0,
      stage: progress.stage ?? stage,
      progress_updated_at: (/* @__PURE__ */ new Date()).toISOString(),
      elapsed_ms: 0,
      remaining_ms: 0,
      stage_ms: stageMs
    };
    progress.canContinue = progress.summary.reason !== "TARGET_REACHED" && more;
    return progress;
  };
  const queue = [];
  const read = recovery.reads;
  const keywords = (limits.videoCommenting?.leadGoal ? [] : limits.commentKeywords ?? []).map((word) => word.trim().toLowerCase()).filter(Boolean);
  const seen = /* @__PURE__ */ new Set(), overflowedItems = /* @__PURE__ */ new Set(), work = /* @__PURE__ */ new Set();
  const commentCounts = () => ({
    requests: 0,
    responses: 0,
    matching_item_responses: 0,
    empty_compatible_responses: 0,
    json_bodies: 0,
    valid_lists: 0
  });
  const requests = /* @__PURE__ */ new WeakMap();
  for (const key of progress.acknowledged ?? []) seen.add(key);
  const observedCommentItems = /* @__PURE__ */ new Set();
  const sockets = /* @__PURE__ */ new Map();
  let selected = null;
  let hosted = null;
  if (limits.videoCommenting && (!chain.hostedComments || chain.mode === "live"))
    throw new Error("AI_COMMENT_MODE_UNSUPPORTED");
  const liveCounts = {
    sockets: 0,
    frames: 0,
    binary_frames: 0,
    json_frames: 0,
    live_responses: 0,
    json_responses: 0,
    rows: 0,
    missing_profiles: 0,
    missing_ids: 0,
    candidates: 0
  };
  let liveStage = "initial";
  const observeLive = () => runtime.observeLive?.({
    stage: liveStage,
    remaining_ms: Math.max(0, Math.floor(runtime.remaining())),
    ...liveCounts
  });
  let accepting = true, failure = null, recognizedLive = false;
  const enqueue = (candidate, content) => {
    const key = `${content.item}:${candidate.id}`;
    if (!candidate.id || !candidate.subject || candidate.item !== content.item || seen.has(key))
      return;
    if (!permittedPlatformUrl(chain.platform, candidate.profile)) return;
    if (chain.mode !== "live" && !recentPublication(candidate.published)) return;
    if (!read.has(key)) {
      read.add(key);
      if (limits.observeCandidate && read.size > 2048) read.delete(read.values().next().value);
      const matches = !limits.videoCommenting?.leadGoal && (!keywords.length || keywords.some((word) => candidate.text.toLowerCase().includes(word)));
      if (!limits.observeCandidate || limits.observeCandidate(key, matches)) {
        progress.readCount = (progress.readCount ?? 0) + 1;
        if (matches) progress.matchedCount = (progress.matchedCount ?? 0) + 1;
      }
    }
    if (keywords.length && !keywords.some((word) => candidate.text.toLowerCase().includes(word)))
      return;
    if (progress.confirmed >= limits.target) return;
    if (queue.length >= (continuous ? 1024 : limits.scans)) {
      if (continuous) {
        failure = new Error("PLATFORM_COLLECTION_QUEUE_CAPACITY");
        return;
      }
      overflowedItems.add(content.item);
      return;
    }
    seen.add(key);
    if (continuous && seen.size > 2048) seen.delete(seen.values().next().value);
    const source = {
      version: 1,
      chain: chain.id,
      mode: chain.mode,
      entry,
      subject: {
        id: candidate.subject,
        id_kind: candidate.subjectKind,
        profile_url: collectedSourceUrl(chain, candidate.profile).href,
        display_name: candidate.name,
        ...candidate.uid ? { uid: candidate.uid } : {},
        ...candidate.avatar && permittedPlatformUrl(chain.platform, candidate.avatar) ? { avatar_url: candidate.avatar } : {},
        ...candidate.bio ? { bio: candidate.bio } : {}
      },
      content: { id: content.item, url: content.source, title: content.title.slice(0, 2e3) },
      root_comment_id: candidate.root,
      published_at: candidate.published
    };
    queue.push({ candidate, source });
  };
  const track = (promise) => {
    const pending = promise.catch((error) => {
      failure = error;
    }).finally(() => work.delete(pending));
    work.add(pending);
  };
  const request2 = (req) => {
    if (!selected || !accepting) return;
    const url = new URL(req.url());
    if (permittedPlatformUrl(chain.platform, url.href) && (limits.videoCommenting && chain.hostedComments ? url.pathname === chain.hostedComments.endpoint : chain.commentPagination ? url.pathname === chain.commentPagination.endpoint : chain.comments.includes(url.pathname))) {
      if (chain.requestHosts && (req.serviceWorker() || req.redirectedFrom() || !["fetch", "xhr"].includes(req.resourceType()) || req.frame() !== page.mainFrame() || !chain.requestHosts.includes(url.hostname)))
        return;
      selected.counts.requests++;
      requests.set(req, { ...selected, ...hosted ? { hostedGeneration: hosted } : {} });
    }
  };
  const response = (res) => track(
    (async () => {
      if (!accepting || !permittedPlatformUrl(chain.platform, res.url())) return;
      const url = new URL(res.url()), provenance = requests.get(res.request());
      if (provenance?.pagination && provenance.pagination !== selected?.pagination) return;
      if (provenance?.hostedGeneration && provenance.hostedGeneration !== hosted) return;
      if (openedUnlinked && res.fromServiceWorker()) return;
      if (provenance) provenance.counts.responses++;
      if (res.status() !== 200) return;
      if (!provenance && !(chain.mode === "live" && chain.liveEndpoints.some((path) => url.pathname.startsWith(path))))
        return;
      if (!provenance) liveCounts.live_responses++;
      if (Number(res.headers()["content-length"] ?? 0) > 2e6)
        throw new Error("PLATFORM_RESPONSE_TOO_LARGE");
      const decoded = await readRecoveryBody(res, 2e6, 5e3);
      if (!accepting) return;
      if (provenance?.pagination && provenance.pagination !== selected?.pagination) return;
      if (provenance?.hostedGeneration && provenance.hostedGeneration !== hosted) return;
      if (decoded.result === "too-large") throw new Error("PLATFORM_RESPONSE_TOO_LARGE");
      if (decoded.result === "timeout") throw new Error("PLATFORM_RESPONSE_TIMEOUT");
      if (decoded.result === "read-failed") throw new Error("PLATFORM_RESPONSE_READ_FAILED");
      if (decoded.result !== "json") return;
      const body = decoded.value;
      if (provenance) provenance.counts.json_bodies++;
      else liveCounts.json_responses++;
      await check();
      if (provenance) {
        if (provenance.counts !== selected?.counts) return;
        if (provenance.pagination && provenance.pagination !== selected?.pagination) return;
        if (provenance.hostedGeneration && provenance.hostedGeneration !== hosted) return;
        let post;
        try {
          post = object(res.request().postDataJSON());
        } catch {
          post = Object.fromEntries(new URLSearchParams(res.request().postData() ?? ""));
        }
        const item = chain.commentRequestItem ? chain.commentRequestItem(url, post) : identifier(
          url.searchParams.get("aweme_id"),
          url.searchParams.get("note_id"),
          url.searchParams.get("photoId"),
          post.aweme_id,
          post.note_id,
          post.photoId,
          post.photo_id
        );
        if (item !== provenance.item) return;
        if (openedUnlinked) {
          await openedUnlinked.check();
          if (!accepting || provenance.counts !== selected?.counts) return;
        }
        provenance.counts.matching_item_responses++;
        const envelope = object(body), data = object(envelope.data);
        if (chain.emptyCommentPanel?.compatibleResponse(url, envelope, data))
          provenance.counts.empty_compatible_responses++;
        const rows = chain.commentList(envelope, data);
        if (!Array.isArray(rows) || envelope.status_code !== void 0 && envelope.status_code !== 0 || envelope.success === false || typeof envelope.code === "number" && envelope.code !== 0 || chain.acceptCommentEnvelope?.(envelope) === false)
          return;
        provenance.counts.valid_lists++;
        let candidates = chain.parse(body, item);
        if (limits.videoCommenting && chain.hostedComments) {
          const snapshot = hosted;
          if (!snapshot || snapshot.item !== item) return;
          const hostedSpec = openedUnlinked?.hostedComments ?? chain.hostedComments;
          const next = hostedSpec.next(envelope, data);
          if (!next) return;
          candidates = snapshot.pages.observe(
            res === openedUnlinked?.initialComments ? hostedSpec.first : hostedSpec.cursor(url, post),
            next.cursor,
            next.more,
            candidates.filter((c) => !c.parent && !c.root)
          ).flat();
          for (const c of candidates) {
            if (!recentPublication(c.published)) {
              snapshot.timeFiltered++;
              continue;
            }
            if (snapshot.comments.size >= 1e3 && !snapshot.comments.has(c.id))
              throw new Error("AI_COMMENT_CONTEXT_CAPACITY_EXCEEDED");
            if (c.id && c.subject && permittedPlatformUrl(chain.platform, c.profile) && (!keywords.length || keywords.some((k) => c.text.toLowerCase().includes(k))))
              snapshot.comments.set(c.id, {
                subject: c.subject,
                text: c.text,
                publishedAt: c.published
              });
          }
        }
        for (const candidate of candidates) {
          if (provenance.pagination && (candidate.parent || candidate.root)) continue;
          enqueue(candidate, provenance);
        }
        provenance.pagination?.observe(
          url.searchParams.get("cursor"),
          envelope.cursor ?? data.cursor,
          envelope.has_more ?? data.has_more
        );
        observedCommentItems.add(item);
      } else if (selected) {
        const candidates = chain.parseLive(body, selected.item);
        liveCounts.candidates += candidates.length;
        if (candidates.length) recognizedLive = true;
        for (const candidate of candidates) enqueue(candidate, selected);
      }
    })()
  );
  const socket = (ws) => {
    if (chain.mode !== "live" || !selected) return;
    const url = new URL(ws.url());
    url.protocol = url.protocol === "wss:" ? "https:" : url.protocol;
    if (!permittedPlatformUrl(chain.platform, url.href)) return;
    const provenance = { ...selected };
    liveCounts.sockets++;
    const receive = ({ payload }) => {
      if (!accepting || Buffer.byteLength(payload) > 2e6) return;
      liveCounts.frames++;
      if (typeof payload !== "string") liveCounts.binary_frames++;
      let value;
      try {
        value = JSON.parse(typeof payload === "string" ? payload : payload.toString("utf8"));
      } catch {
        return;
      }
      liveCounts.json_frames++;
      const candidates = chain.parseLive(value, provenance.item);
      liveCounts.candidates += candidates.length;
      if (candidates.length) recognizedLive = true;
      for (const candidate of candidates) enqueue(candidate, provenance);
    };
    sockets.set(ws, receive);
    ws.on("framereceived", receive);
    ws.once("close", () => {
      ws.off("framereceived", receive);
      sockets.delete(ws);
    });
  };
  const drain = async () => {
    while (queue.length && (continuous || progress.scanned < limits.scans) && progress.confirmed < limits.target && (continuous || progress.events.length < 100) && runtime.remaining() > 1e3) {
      await check();
      const { candidate, source } = queue.shift();
      if (chain.mode === "live" && (!permittedPlatformUrl(chain.platform, page.url()) || chain.room(page.url()) !== source.content.id))
        throw new Error("PLATFORM_LIVE_ROOM_UNCONFIRMED");
      const previousStage = stage;
      enter("submit");
      await publish(true);
      await openedUnlinked?.check();
      const receipt = await submit(candidate, source);
      progress.acknowledged ??= [];
      progress.acknowledged.push(`${candidate.item}:${candidate.id}`);
      if (continuous && progress.acknowledged.length > 2048) progress.acknowledged.shift();
      enter(previousStage);
      progress.scanned++;
      if (receipt.added) progress.confirmed++;
      if (!continuous) progress.events.push(receipt.event);
      await publish(true);
    }
    if (progress.confirmed >= limits.target) queue.length = 0;
  };
  page.on("request", request2);
  page.on("response", response);
  page.on("websocket", socket);
  try {
    await check();
    const resumed = await limits.videoCommenting?.resume();
    let pendingVideo = resumed?.pendingVideo;
    if (resumed?.outreachPending) return finish("AI_OUTREACH_PENDING", false);
    const finishCollected = async () => {
      const planned = await limits.videoCommenting?.finishCollection();
      return finish(planned?.outreachPending ? "AI_OUTREACH_PENDING" : "TARGET_REACHED", false);
    };
    if (progress.confirmed >= limits.target && !pendingVideo) return await finishCollected();
    if (!limits.videoCommenting && progress.confirmed >= limits.target || !continuous && progress.scanned >= limits.scans || !continuous && progress.events.length >= 100)
      return finish("SCAN_LIMIT");
    if (chain.mode === "live") {
      liveStage = "entry-resolution";
      const navigation = chain.resolveEntry ? await chain.resolveEntry(entry, runtime) : entry;
      if (!permittedPlatformUrl(chain.platform, navigation))
        throw new Error("PLATFORM_SOURCE_INVALID");
      const room = chain.room(navigation);
      if (!room) throw new Error("PLATFORM_LIVE_ROOM_UNCONFIRMED");
      const canonical = liveEntryUrl(chain, navigation);
      selected = { item: room, source: canonical.href, title: "", counts: commentCounts() };
      liveStage = "navigation";
      await page.goto(canonical.href, { waitUntil: "domcontentloaded", timeout: scriptLimit("room.open", 1e4) });
      await pauseInteraction(runtime, 1e3, 2e3);
      if (!permittedPlatformUrl(chain.platform, page.url()) || chain.room(page.url()) !== room)
        throw new Error("PLATFORM_LIVE_ROOM_UNCONFIRMED");
      liveStage = "observation";
      observeLive();
      await waitForRule("liveRows", page.locator(chain.liveRows));
      while (runtime.remaining() > 1500 && (continuous || progress.scanned < limits.scans) && progress.confirmed < limits.target) {
        await check();
        if (!permittedPlatformUrl(chain.platform, page.url()) || chain.room(page.url()) !== room)
          throw new Error("PLATFORM_LIVE_ROOM_UNCONFIRMED");
        const readMessages = chain.renderedLive;
        if (readMessages) {
          const rendered = await operation(readMessages(page, runtime.release ? chain.liveRows : void 0), scriptLimit("messages.read", 1e4), "live-messages");
          await check();
          if (!permittedPlatformUrl(chain.platform, page.url()) || chain.room(page.url()) !== room)
            throw new Error("PLATFORM_LIVE_ROOM_UNCONFIRMED");
          liveCounts.rows = Math.max(liveCounts.rows, rendered.rows);
          for (const message of rendered.messages) {
            const candidates = chain.parseLive(message, room);
            liveCounts.candidates += candidates.length;
            if (candidates.length) recognizedLive = true;
            for (const candidate of candidates) enqueue(candidate, selected);
          }
        }
        const rows = await operation(
          page.locator(chain.liveRows).evaluateAll(
            (elements, config) => elements.slice(-200).map((element) => {
              const link = element.querySelector(config.user);
              return {
                id: config.attrs.map((attr) => element.getAttribute(attr)).find(Boolean) ?? "",
                profile: link?.href ?? "",
                name: link?.textContent?.trim() ?? "",
                text: element.querySelector(config.text)?.textContent?.trim() ?? ""
              };
            }),
            { user: chain.liveUser, text: chain.liveText, attrs: chain.liveIdAttributes }
          ),
          1e4,
          "live-dom"
        );
        liveCounts.rows = Math.max(liveCounts.rows, rows.length);
        for (const row of rows) {
          if (!permittedPlatformUrl(chain.platform, row.profile)) {
            liveCounts.missing_profiles++;
            continue;
          }
          const subject = chain.profileId(row.profile), message = identifier(row.id);
          if (!message) liveCounts.missing_ids++;
          if (!subject || !message || !row.name || !row.text || row.text.length > 2e3 || chain.liveProfileOrigin && new URL(row.profile).origin !== chain.liveProfileOrigin)
            continue;
          recognizedLive = true;
          liveCounts.candidates++;
          enqueue(
            {
              id: message,
              subject,
              name: row.name,
              text: row.text,
              item: room,
              parent: null,
              root: null,
              profile: row.profile,
              subjectKind: chain.subjectKind,
              published: null
            },
            selected
          );
        }
        await Promise.all(work);
        if (failure) throw failure;
        await drain();
        await delay2(200, void 0, { signal });
      }
      if (!recognizedLive) throw new Error("PLATFORM_LIVE_SOURCE_UNCONFIRMED");
      return finish("BUDGET_EXHAUSTED");
    }
    const extendedPacing = continuous || runtime.remaining() >= 2e4;
    const pauseCollection = (phase, legacy = [1e3, 2e3]) => {
      const [minimum, maximum] = extendedPacing ? collectionPacing[phase] : legacy;
      const title = countdownPhases[phase];
      return title ? pauseCollectionInteraction(runtime, minimum, maximum, title) : pauseInteraction(runtime, minimum, maximum);
    };
    if (chain.mode === "peer") {
      const navigation = chain.resolveEntry ? await chain.resolveEntry(entry, runtime) : entry;
      if (!permittedPlatformUrl(chain.platform, navigation) || !chain.profileId(navigation))
        throw new Error("PLATFORM_SOURCE_INVALID");
      peerWorks = chain.observePeerWorks?.(runtime, navigation);
      await page.goto(navigation, { waitUntil: "domcontentloaded", timeout: scriptLimit("profile.open", 1e4) });
      await pauseCollection("listReady");
      if (!permittedPlatformUrl(chain.platform, page.url()) || chain.profileId(page.url()) !== chain.profileId(navigation))
        throw new Error("PLATFORM_SOURCE_INVALID");
    } else {
      searchResults = chain.observeSearchResults?.(runtime, entry);
      let input = page.locator(chain.search);
      let inputStage = "activation";
      try {
        if (extendedPacing) await pauseCollection("beforeSearch");
        if (chain.prepareSearch) input = await operation(chain.prepareSearch(runtime), 15e3);
        inputStage = "visible-editable-input";
        await waitForRule("search", input);
        if (runtime.release) {
          if (!permittedPlatformUrl(chain.platform, page.url()) || await input.count() !== 1 || !await input.isEditable() || !await input.evaluate((element) => element instanceof HTMLInputElement && ["text", "search"].includes(element.type) && element.autocomplete !== "one-time-code" && !element.form?.querySelector("input[type=password]")))
            throw new Error("PLATFORM_SELECTOR_AMBIGUOUS");
        }
        if (!chain.submitSearch)
          await input.first().waitFor({
            state: "visible",
            timeout: Math.min(6e3, Math.max(1, runtime.remaining()))
          });
        if (await operation(input.count()) !== 1) throw new Error("PLATFORM_SELECTOR_AMBIGUOUS");
        await pauseCollection("beforeFill", [500, 1500]);
        inputStage = "fill";
        if (chain.retainSearchEditor) {
          xhsEditor = await operation(chain.retainSearchEditor(runtime, input));
          inputStage = "focus";
          await operation(xhsEditor.focus());
          inputStage = "fill";
          await operation(xhsEditor.fill(entry));
          inputStage = "readback";
          await operation(xhsEditor.readback(entry));
        } else await input.fill(entry, { timeout: scriptLimit("search.submit", 3e3) });
      } catch (error) {
        if (!chain.submitSearch)
          console.warn(
            "PLATFORM_COLLECTION_SEARCH_INPUT_DIAGNOSTIC",
            JSON.stringify({ at: (/* @__PURE__ */ new Date()).toISOString(), chain: chain.id, stage: inputStage })
          );
        throw error;
      }
      await pauseCollection("beforeSubmit", [500, 1500]);
      await check();
      const currentSearch = /* @__PURE__ */ new WeakSet();
      const observeSearch = (request3) => {
        currentSearch.add(request3);
      };
      if (!chain.submitSearch) page.on("request", observeSearch);
      const searched = chain.submitSearch ? null : page.waitForResponse(
        async (response2) => {
          const url = new URL(response2.url());
          if (!permittedPlatformUrl(chain.platform, url.href) || !(chain.searchPaths ?? [chain.searchEndpoint]).includes(url.pathname) || response2.status() !== 200)
            return false;
          const req = response2.request();
          if (!currentSearch.has(req) || req.redirectedFrom() || response2.fromServiceWorker() || !["fetch", "xhr"].includes(req.resourceType()) || req.frame() !== page.mainFrame() || !chain.requestHosts?.includes(url.hostname))
            return false;
          let post;
          try {
            post = object(response2.request().postDataJSON());
          } catch {
            post = Object.fromEntries(new URLSearchParams(req.postData() ?? ""));
          }
          return string(
            url.searchParams.get("keyword"),
            url.searchParams.get("query"),
            post.keyword,
            post.query
          ) === entry;
        },
        { timeout: Math.max(1, Math.min(5e3, runtime.remaining())) }
      );
      void searched?.catch(() => {
      });
      try {
        runtime.searchContext?.(entry);
        inputStage = "submit";
        if (chain.submitSearch)
          await chain.submitSearch(runtime, input, entry, () => searchResults?.activate());
        else if (xhsEditor) await operation(xhsEditor.submit(entry));
        else await operation(input.press("Enter"));
        inputStage = "response";
        searchResponse = await searched ?? void 0;
      } catch (error) {
        if (chain.retainSearchEditor)
          console.warn(
            "PLATFORM_COLLECTION_SEARCH_INPUT_DIAGNOSTIC",
            JSON.stringify({
              at: (/* @__PURE__ */ new Date()).toISOString(),
              chain: chain.id,
              stage: inputStage
            })
          );
        await check();
        signal.throwIfAborted();
        if (error instanceof Error && error.name === "TimeoutError")
          throw new Error("PLATFORM_SEARCH_RESPONSE_UNCONFIRMED", { cause: error });
        throw error;
      } finally {
        page.off("request", observeSearch);
        if (xhsEditor) await xhsEditor.dispose().catch(() => {
        });
        xhsEditor = void 0;
      }
      if (chain.confirmSearch) {
        if (!await operation(chain.confirmSearch(runtime, entry)))
          throw new Error("PLATFORM_SEARCH_CONTEXT_MISMATCH");
      } else {
        await input.waitFor({ state: "visible", timeout: 4e3 });
        if (await operation(input.inputValue()) !== entry)
          throw new Error("PLATFORM_SEARCH_CONTEXT_MISMATCH");
      }
      if (chain.selectVideos) await operation(chain.selectVideos(runtime));
      await pauseCollection("listReady");
    }
    enter("list");
    const visited = new Set(progress.items);
    const deferred = /* @__PURE__ */ new Set();
    for (let index = 0; (continuous || actions < limits.actions) && runtime.remaining() > 5e3; index++) {
      await check();
      if (index === 0) await observeList("initial");
      const cards = page.locator(chain.cards), card = cards.nth(index);
      if (index === 0) await waitForRule("cards", cards);
      if (index === 0 && await operation(cards.count()) === 0) {
        try {
          await card.waitFor({
            state: "attached",
            timeout: Math.max(1, Math.min(scriptLimit("works.list", 3e4), runtime.remaining() - 5e3))
          });
        } catch (error) {
          await check();
          signal.throwIfAborted();
          if (!(error instanceof Error) || error.name !== "TimeoutError") throw error;
          await observeList("first-card-timeout");
          return finish("LIST_UNCONFIRMED");
        }
      }
      if (index >= await operation(cards.count())) {
        const before = await operation(cards.count());
        await pauseInteraction(runtime);
        await operation(page.mouse.wheel(0, 650));
        actions++;
        await pauseInteraction(runtime, 1e3, 2e3);
        if (await operation(cards.count()) <= before) {
          await observeList("viewport-stalled");
          return finish(
            deferred.size ? "COMMENTS_UNCONFIRMED" : limits.videoCommenting?.leadGoal && !pendingVideo ? "SOURCE_STALLED" : "LIST_UNCONFIRMED"
          );
        }
      }
      const links = chain.cardSource ? [] : await operation(
        card.evaluate(
          (element) => (element.matches("a[href]") ? [element] : [...element.querySelectorAll("a[href]")]).map((anchor) => anchor.href)
        )
      );
      let link = chain.cardSource ? await operation(chain.cardSource(card)) : links.find((value) => permittedPlatformUrl(chain.platform, value) && chain.item(value));
      if (!link && chain.openUnlinkedItem) {
        await pauseCollection("beforeWork", [500, 1500]);
        openedUnlinked = await chain.openUnlinkedItem(runtime, card, searchResponse);
        link = openedUnlinked.url;
        actions += openedUnlinked.initialComments ? 2 : 1;
      }
      const restoreUnlinked = async () => {
        const opened = openedUnlinked;
        openedUnlinked = void 0;
        if (!opened) return;
        if (chain.mode === "keyword") runtime.searchContext?.(entry);
        try {
          await operation(opened.restore(), itemStageBudget(), "item-restore");
        } finally {
          await opened.dispose?.();
        }
        await pauseCollection("listRestored", [500, 1500]);
        actions++;
      };
      const item = link ? chain.item(link) : null;
      if (!link || !item || !permittedPlatformUrl(chain.platform, link))
        throw new Error("PLATFORM_SOURCE_INVALID");
      if (visited.has(item) || deferred.has(item) || pendingVideo && item !== pendingVideo) {
        await restoreUnlinked();
        continue;
      }
      const searchWork = await searchResults?.selected(item);
      if (searchResults && searchWork?.id !== item) return finish("LIST_UNCONFIRMED");
      if (searchResults && !recentPublication(searchWork?.publishedAt)) {
        if (pendingVideo === item) throw new Error("CONTENT_TIME_INELIGIBLE");
        visited.add(item);
        await restoreUnlinked();
        continue;
      }
      const videoBudget = limits.videoCommenting ? await limits.videoCommenting.begin({
        id: item,
        url: collectedSourceUrl(chain, link).href
      }) : null;
      if (videoBudget?.stop) return finish(videoBudget.stop, false);
      if (videoBudget?.done) {
        if (pendingVideo === item) pendingVideo = null;
        visited.add(item);
        progress.items = [...visited].slice(-50);
        await publish(true);
        await restoreUnlinked();
        continue;
      }
      hosted = videoBudget ? {
        item,
        pages: new HostedCommentPages(chain.hostedComments.first, videoBudget.pages),
        comments: /* @__PURE__ */ new Map(),
        timeFiltered: 0
      } : null;
      const title = openedUnlinked?.title ?? (await card.innerText({ timeout: 1500 })).trim();
      enter("comments");
      selected = {
        item,
        source: collectedSourceUrl(chain, link).href,
        title,
        counts: commentCounts(),
        ...chain.commentPagination ? { pagination: new CommentPagination() } : {}
      };
      if (openedUnlinked?.initialComments) {
        const first = openedUnlinked.initialComments;
        const next = openedUnlinked.takeCommentContinuation?.();
        request2(first.request());
        if (next) request2(next.request);
        response(first);
        if (next?.response) response(next.response);
      }
      if (!openedUnlinked) await pauseCollection("beforeWork", [500, 1500]);
      runtime.searchContext?.(null);
      observedItem = chain.observeItem?.(runtime, item);
      const restore = openedUnlinked ? null : chain.openItem ? await operation(
        chain.openItem(runtime, link, item, card),
        scriptLimit("work.open", itemStageBudget()),
        "item-open"
      ) : (await card.click({ timeout: scriptLimit("work.open", 2e3) }), null);
      if (chain.retainItem) retainedItem = await chain.retainItem(runtime, item);
      if (!openedUnlinked) actions++;
      await pauseCollection("workOpened");
      await openedUnlinked?.check();
      if (chain.commentButton && !openedUnlinked?.initialComments) await waitForRule("commentButton", page.locator(chain.commentButton).filter({ visible: true }));
      const openComments = openedUnlinked?.openComments ?? (() => chain.openComments(runtime, item));
      if (!openedUnlinked?.initialComments && (openedUnlinked || chain.openComments) && (chain.commentPagination || !observedCommentItems.has(item)) && (continuous || actions < limits.actions)) {
        if (await operation(openComments(), scriptLimit("comments.read", 1e4))) actions++;
      } else if (!openedUnlinked && !chain.openComments && chain.commentButton) {
        const button = page.locator(chain.commentButton).filter({ visible: true });
        const entry2 = runtime.release && chain.platform === "kuaishou" ? button.and(page.locator('.photo-btns .commentPanel, [aria-label="\u8BC4\u8BBA"]')) : button;
        if (await operation(entry2.count()) === 1 && (continuous || actions < limits.actions)) {
          await check();
          await pauseInteraction(runtime);
          await entry2.click({ timeout: 1500 });
          actions++;
        }
      }
      await pauseCollection("commentsOpened");
      const current = selected;
      const canConfirmEmpty = () => current.counts.requests > 0 && current.counts.requests === current.counts.empty_compatible_responses && work.size === 0 && !queue.length && !overflowedItems.has(item) && !failure;
      const confirmEmpty = async () => {
        const panel = chain.emptyCommentPanel;
        if (!panel || !canConfirmEmpty()) return false;
        const href = page.url();
        if (!await operation(panel.visible(runtime, item), 1500)) return false;
        await delay2(250, void 0, { signal });
        await check();
        return page.url() === href && canConfirmEmpty() && await operation(panel.visible(runtime, item), 1500) && canConfirmEmpty() && page.url() === href;
      };
      const responseDeadline = (runtime.activeNow?.() ?? performance.now()) + Math.max(0, Math.min(5e3, runtime.remaining() - 2e3));
      let emptyPanel = await confirmEmpty();
      while (!emptyPanel && !observedCommentItems.has(item) && (runtime.activeNow?.() ?? performance.now()) < responseDeadline) {
        await check();
        await delay2(200, void 0, { signal });
        emptyPanel = await confirmEmpty();
      }
      emptyPanel = emptyPanel && canConfirmEmpty();
      if (emptyPanel) selected = null;
      await Promise.all(work);
      if (failure) throw failure;
      if (chain.observeCommentWait)
        runtime.observeComments?.({
          phase: "response-wait-ended",
          ...current.counts,
          response_observed: observedCommentItems.has(item),
          ...emptyPanel ? { empty_panel_confirmed: true } : {}
        });
      await drain();
      if (!emptyPanel && (chain.commentPagination && current.pagination || hosted)) {
        const pagination = hosted?.pages ?? current.pagination;
        let stalled = 0;
        let scrolls = 0;
        let movedScrolls = 0;
        while (!pagination.complete && !pagination.limitReached && scrolls < 80 && stalled < 3 && runtime.remaining() > 6500 && (limits.videoCommenting || progress.confirmed < limits.target) && (continuous || actions < limits.actions && progress.scanned < limits.scans && progress.events.length < 100)) {
          await check();
          await openedUnlinked?.check();
          const before = pagination.pages;
          const scrolled = await operation(
            (hosted ? openedUnlinked?.hostedComments ?? chain.hostedComments : chain.commentPagination).scroll(runtime, item),
            1e4,
            "comment-scroll"
          );
          if (scrolled) movedScrolls++;
          actions++;
          scrolls++;
          await pauseCollection("commentsOpened");
          await Promise.all(work);
          if (failure) throw failure;
          await drain();
          stalled = pagination.pages > before ? 0 : stalled + 1;
          if (!scrolled && stalled >= 3) break;
        }
        console.info(
          "PLATFORM_COLLECTION_PAGINATION_DIAGNOSTIC",
          JSON.stringify({
            at: (/* @__PURE__ */ new Date()).toISOString(),
            chain: chain.id,
            item,
            pages: pagination.pages,
            scrolls,
            moved_scrolls: movedScrolls,
            stalled,
            complete: pagination.complete,
            target_reached: progress.confirmed >= limits.target
          })
        );
        if (!hosted && progress.confirmed >= limits.target) return finish("TARGET_REACHED", false);
        if (!continuous && (progress.scanned >= limits.scans || progress.events.length >= 100))
          return finish("SCAN_LIMIT");
        if (!continuous && actions >= limits.actions && !pagination.complete)
          return finish("ACTION_LIMIT");
        if (!pagination.complete && !pagination.limitReached) {
          if (limits.videoCommenting?.continueAfterCommentStall && openedUnlinked && hosted && !pendingVideo && pagination.pages > 0 && observedCommentItems.has(item) && stalled >= 3 && !queue.length && !overflowedItems.has(item) && runtime.remaining() > 6500) {
            selected = null;
            enter("list");
            await check();
            await releaseItem();
            await restoreUnlinked();
            deferred.add(item);
            console.info(
              "PLATFORM_COLLECTION_WORK_DEFERRED",
              JSON.stringify({
                at: (/* @__PURE__ */ new Date()).toISOString(),
                chain: chain.id,
                item,
                reason: "COMMENTS_UNCONFIRMED",
                pages: pagination.pages
              })
            );
            continue;
          }
          return finish(runtime.remaining() <= 6500 ? "BUDGET_EXHAUSTED" : "COMMENTS_UNCONFIRMED");
        }
      }
      let outreachPending = false;
      if (hosted && limits.videoCommenting) {
        if (queue.length || overflowedItems.has(item) || !emptyPanel && !observedCommentItems.has(item))
          return finish("COMMENTS_UNCONFIRMED");
        const blank = { id: item, url: current.source, title: "", description: "", topics: [] };
        const contextController = new AbortController();
        const noCandidates = chain.platform === "douyin" && limits.videoCommenting.leadGoal && hosted.comments.size === 0;
        const context = emptyPanel || noCandidates ? blank : await operation(
          (openedUnlinked?.hostedComments ?? chain.hostedComments).context(
            {
              ...runtime,
              signal: AbortSignal.any([signal, contextController.signal])
            },
            item,
            searchWork
          ),
          1e4,
          "hosted-context"
        ).finally(() => contextController.abort());
        const skipReason = "skipReason" in context ? context.skipReason : void 0;
        if (searchWork && (await searchResults.selected(item))?.publishedAt !== searchWork.publishedAt)
          throw new Error("CONTENT_TIME_INELIGIBLE");
        signal.throwIfAborted();
        await openedUnlinked?.check();
        const outcome = await limits.videoCommenting.complete({
          video: "skipReason" in context ? blank : context,
          pagesRead: emptyPanel ? 0 : hosted.pages.pages,
          complete: true,
          ...emptyPanel ? { emptyPanel: true } : {},
          ...skipReason ? { skipReason } : {},
          comments: skipReason ? [] : [...hosted.comments].map(([id2, { text: text3, publishedAt }]) => ({
            id: id2,
            text: text3,
            publishedAt
          })),
          timeFiltered: hosted.timeFiltered
        });
        if (outcome) {
          progress.confirmed = outcome.confirmed;
          outreachPending = outcome.outreachPending;
        }
        if (skipReason)
          console.info(
            "PLATFORM_COLLECTION_WORK_SKIPPED",
            JSON.stringify({
              at: (/* @__PURE__ */ new Date()).toISOString(),
              chain: chain.id,
              item,
              reason: skipReason,
              pagesRead: hosted.pages.pages
            })
          );
        if (!skipReason && outreachPending && runtime.replyOnOpenVideo) {
          enter("submit");
          await openedUnlinked?.check();
          const replies = await runtime.replyOnOpenVideo({
            item,
            facts: [...hosted.comments].map(([id2, { subject, text: text3 }]) => ({ id: id2, subject, text: text3 }))
          });
          progress.confirmed = replies.confirmed;
          outreachPending = replies.outreachPending;
        }
        if (pendingVideo === item) pendingVideo = null;
      }
      selected = null;
      const workConfirmed = emptyPanel || observedCommentItems.has(item);
      if (!workConfirmed || queue.length || overflowedItems.has(item)) {
        return finish(!workConfirmed ? "COMMENTS_UNCONFIRMED" : "BUDGET_EXHAUSTED");
      }
      visited.add(item);
      progress.processedItems = (progress.processedItems ?? 0) + 1;
      if (continuous) {
        if (visited.size > 50) visited.delete(visited.values().next().value);
        observedCommentItems.delete(item);
      }
      progress.items = [...visited].slice(-50);
      await publish(true);
      if (outreachPending) return finish("AI_OUTREACH_PENDING", false);
      if (progress.confirmed >= limits.target) return await finishCollected();
      if (!continuous && progress.items.length >= 50) {
        return finish("SCAN_LIMIT", false);
      }
      if (progress.confirmed >= limits.target || !continuous && progress.scanned >= limits.scans)
        break;
      if (runtime.remaining() <= 5e3) {
        return finish("BUDGET_EXHAUSTED");
      }
      enter("list");
      await pauseInteraction(runtime);
      await releaseItem();
      if (openedUnlinked) {
        await restoreUnlinked();
        continue;
      }
      if (chain.mode === "keyword") runtime.searchContext?.(entry);
      if (restore) await operation(restore(), itemStageBudget(), "item-restore");
      else await operation(page.keyboard.press("Escape"));
      await pauseCollection("listRestored", [500, 1500]);
      actions++;
    }
    return finish(actions >= limits.actions ? "ACTION_LIMIT" : "BUDGET_EXHAUSTED");
  } catch (error) {
    if (!continuous && error instanceof Error && error.message === "SEND_EXPIRED" && !signal.aborted) {
      await check();
      return finish("BUDGET_EXHAUSTED");
    }
    if (error instanceof Error && !continuous && ["PLATFORM_SEARCH_RESPONSE_UNCONFIRMED", "PLATFORM_VIDEO_TAB_UNCONFIRMED"].includes(
      error.message
    ) && !signal.aborted) {
      await check();
      return finish("LIST_UNCONFIRMED");
    }
    throw error;
  } finally {
    recovery.actions = actions;
    await releaseItem().catch(() => {
    });
    if (xhsEditor) await xhsEditor.dispose().catch(() => {
    });
    searchResults?.dispose();
    peerWorks?.dispose();
    if (chain.mode === "live") observeLive();
    accepting = false;
    selected = null;
    page.off("request", request2);
    page.off("response", response);
    page.off("websocket", socket);
    for (const [ws, listener] of sockets) ws.off("framereceived", listener);
    await Promise.allSettled(work);
    await openedUnlinked?.dispose?.().catch(() => {
    });
    enter(stage);
    if (progress.summary) {
      progress.summary.elapsed_ms = Math.max(0, Math.round(performance.now() - started));
      progress.summary.remaining_ms = continuous ? null : Math.max(0, Math.floor(runtime.remaining()));
      for (const key of Object.keys(stageMs))
        stageMs[key] = Math.max(0, Math.round(stageMs[key]));
    }
  }
}
async function collectChain(...args) {
  const [chain, runtime, entry, limits, progress, submit, checkpoint] = args;
  const recovery = { actions: 0, reads: /* @__PURE__ */ new Set() };
  for (; ; ) {
    const revision = runtime.verificationRevision?.();
    try {
      const result = await collectChainAttempt(
        chain,
        runtime,
        entry,
        limits,
        progress,
        submit,
        checkpoint,
        recovery
      );
      await runtime.check();
      if (revision !== void 0 && revision !== runtime.verificationRevision?.() && ["LIST_UNCONFIRMED", "COMMENTS_UNCONFIRMED"].includes(result.summary?.reason ?? ""))
        continue;
      return result;
    } catch (error) {
      await runtime.check();
      runtime.signal.throwIfAborted();
      if (revision === void 0 || revision === runtime.verificationRevision?.() || !(error instanceof Error) || !(/Timeout|Execution context was destroyed|not attached|detached|interrupted by another navigation|net::ERR_ABORTED/i.test(
        error.message
      ) || /^PLATFORM_(COLLECTION_(LIST_UNCONFIRMED|COMMENTS_UNCONFIRMED)|OPERATION_TIMEOUT|SEARCH_(RESPONSE_UNCONFIRMED|CONTEXT_MISMATCH)|SELECTOR_AMBIGUOUS|COMMENT_(UNCONFIRMED|INPUT_UNAVAILABLE)|VIDEO_TAB_UNCONFIRMED)$/.test(
        error.message
      )))
        throw error;
      console.info(
        "PLATFORM_COLLECTION_RESUMED",
        JSON.stringify({ at: (/* @__PURE__ */ new Date()).toISOString(), chain: chain.id })
      );
    }
  }
}

// plugins/playwright-tools/src/hosted-comments.ts
function hostedComments(options) {
  return {
    endpoint: options.endpoint,
    first: options.first,
    cursor: (url, post) => String(url.searchParams.get(options.cursor) ?? post[options.cursor] ?? "__missing_cursor__"),
    next: (envelope, data) => {
      const raw = envelope[options.cursor] ?? data[options.cursor];
      if (options.cursor === "pcursor") {
        if (typeof raw !== "string") return null;
        return { cursor: raw, more: raw !== "no_more" && raw !== "" };
      }
      const more = envelope.has_more ?? data.has_more;
      if (![0, 1, false, true].includes(more) || typeof raw !== "string" && typeof raw !== "number")
        return null;
      return { cursor: String(raw), more: Boolean(more) };
    },
    scroll: options.scroll ?? (async (runtime) => {
      await runtime.check();
      const scope = options.scope ? runtime.page.locator(options.scope).filter({ visible: true }) : runtime.page;
      const list = scope.locator(options.list).filter({ visible: true });
      if (await list.count() !== 1) throw new Error("PLATFORM_COMMENT_UNCONFIRMED");
      await list.hover({ timeout: 2e3 });
      await runtime.page.mouse.wheel(0, 550);
      return true;
    }),
    context: async (runtime, item) => {
      const current = () => options.currentItem?.(runtime) ?? Promise.resolve(options.item(runtime.page.url()));
      await runtime.check();
      if (await current() !== item) throw new Error("PLATFORM_SOURCE_INVALID");
      const scope = options.scope ? runtime.page.locator(options.scope).filter({ visible: true }) : void 0;
      if (scope && await scope.count() !== 1) throw new Error("PLATFORM_SOURCE_INVALID");
      const root = scope ?? runtime.page;
      const read = async (selector) => {
        if (!selector) return "";
        const nodes = root.locator(selector).filter({ visible: true });
        return await nodes.count() === 1 ? (await nodes.innerText({ timeout: 1500 })).trim() : "";
      };
      const title = await read(options.title), description = await read(options.description);
      const topics = (await root.locator(options.topics).filter({ visible: true }).allTextContents()).map((t) => t.trim()).filter((t) => t && (!options.topicPrefix || t.startsWith(options.topicPrefix)));
      if (title.length > 2e3 || description.length > 6e3 || topics.length > 50 || topics.some((t) => t.length > 200))
        throw new Error("AI_COMMENT_CONTEXT_CAPACITY_EXCEEDED");
      await runtime.check();
      if (await current() !== item || scope && await scope.count() !== 1)
        throw new Error("PLATFORM_SOURCE_INVALID");
      return {
        id: item,
        url: options.canonicalItem?.(item) ?? runtime.page.url(),
        title,
        description,
        topics
      };
    }
  };
}

// runner/release.ts
function applyRelease(base2, frame) {
  const { flow, selectors } = frame.scripts;
  if (flow.mode !== base2.mode || !Number.isSafeInteger(frame.scriptVersion) || frame.scriptVersion < 1)
    throw Error("SCRIPT_INVALID");
  const keys = base2.mode === "keyword" ? ["search", "cards", "commentButton"] : base2.mode === "peer" ? ["cards", "commentButton"] : ["liveRows", "liveUser", "liveText"];
  const css = (key) => {
    const input = selectors[key];
    if (typeof input !== "string" || !input.trim() || input.length > 512 || /[\r\n\0;{}]|>>|:\/\/|^[\w-]+=/.test(input))
      throw Error("SCRIPT_INVALID");
    return "css=" + input;
  };
  const steps = /* @__PURE__ */ new Map();
  const waits = {};
  for (const step of flow.steps) {
    if (!Number.isInteger(step.timeoutMs) || step.timeoutMs < 1e3 || step.timeoutMs > (step.op === "account.verify" ? 3e5 : 6e4)) throw Error("SCRIPT_INVALID");
    if (step.op === "wait.visible" && step.selector && keys.includes(step.selector)) {
      waits[step.selector] = step.timeoutMs;
    } else if (!step.selector && !steps.has(step.op)) {
      steps.set(step.op, step.timeoutMs);
    } else throw Error("SCRIPT_INVALID");
  }
  const chain = { ...base2 };
  for (const key of keys) {
    const selector = css(key);
    switch (key) {
      case "search":
        chain.search = selector;
        break;
      case "cards":
        chain.cards = selector;
        break;
      case "commentButton":
        chain.commentButton = selector;
        break;
      case "liveRows":
        chain.liveRows = selector;
        break;
      // These two selectors are passed to DOM querySelector within the message row.
      case "liveUser":
        chain.liveUser = selector.slice(4);
        break;
      case "liveText":
        chain.liveText = selector.slice(4);
        break;
    }
  }
  if (base2.mode === "live" && chain.renderedLive) {
    const read = chain.renderedLive;
    chain.renderedLive = (page) => read(page, chain.liveRows, chain.liveText);
  }
  const timeout = (op) => {
    const ms = steps.get(op);
    if (!ms) throw Error("SCRIPT_INVALID");
    return ms;
  };
  return { chain, timeout, waits };
}

// runner/account.ts
import { setTimeout as delay3 } from "node:timers/promises";

// runner/identity.ts
var authorizationUrls = {
  douyin: "https://www.douyin.com/user/self?from_tab_name=main",
  kuaishou: "https://www.kuaishou.com/new-reco"
};
function object2(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : null;
}
function text(value, max) {
  return typeof value === "string" && value.length > 0 && value.length <= max && value.trim().length > 0;
}
function identityFromSelfResponse(platform, value, body) {
  if (!permittedPlatformUrl(platform, value)) return null;
  const url = new URL(value), payload = object2(body);
  if (!payload) return null;
  let id2, name;
  if (platform === "douyin" && url.hostname === "www.douyin.com" && url.pathname === "/aweme/v1/web/user/profile/self/" && payload.status_code === 0) {
    const user2 = object2(payload.user);
    if (user2?.guest || user2?.is_guest) return null;
    id2 = user2?.uid;
    name = user2?.nickname;
  }
  if (id2 === "0" || !text(id2, 256) || !text(name, 200)) return null;
  return { web_id: id2, live_id: null, verified_same_owner: null, display_name: name };
}

// runner/local-login.ts
var record = (value) => value && typeof value === "object" && !Array.isArray(value) ? value : {};
var text2 = (value, limit = 256) => typeof value === "string" && value.trim() && value.length <= limit ? value : null;
function liveCookies(cookies, domain) {
  return cookies.filter(
    (c) => (c.domain === domain || c.domain === `.${domain}` || c.domain.endsWith(`.${domain}`)) && c.value && (c.expires === -1 || c.expires * 1e3 > Date.now())
  );
}
function kuaishouSelfIdentity(body, cookies, target) {
  const root = record(body);
  if (root.result !== 1 || root.success === false || root.code !== void 0 && root.code !== 0)
    return null;
  const active = liveCookies(cookies, "kuaishou.com");
  const cookieId = active.find((c) => c.name === "userId")?.value;
  if (target && target !== cookieId) return null;
  const data = record(root.data);
  const user2 = record(
    root.userProfile ?? data.userProfile ?? root.user ?? data.user ?? root.data ?? root
  );
  const current = record(user2.profile ?? user2.user ?? user2);
  const rawId = current.userId ?? current.user_id ?? current.id;
  const internalId = text2(rawId) ?? (Number.isSafeInteger(rawId) && Number(rawId) > 0 ? String(rawId) : null);
  if (!cookieId || !internalId || cookieId !== internalId) return null;
  const id2 = text2(current.eid);
  const name = text2(current.userName ?? current.user_name ?? current.nickname, 200);
  if (!id2 || !name || current.guest || current.is_guest) return null;
  return {
    identity: { web_id: id2, display_name: name, live_id: null, verified_same_owner: null },
    webUserId: internalId
  };
}
function readDouyinSelfPage() {
  if (location.origin !== "https://www.douyin.com" || location.pathname !== "/user/self")
    return null;
  const pace = globalThis.__pace_f;
  const raw = pace?.at(-1)?.[1];
  if (typeof raw !== "string" || raw.length > 65536) return null;
  const pick = (entry) => {
    if (!entry || typeof entry !== "object") return null;
    const user3 = entry.user;
    return user3?.user ?? user3?.info ?? null;
  };
  let user2;
  try {
    const parsed = JSON.parse(raw.replace(/^\d+:/, "").replace(/\n+/g, ""));
    user2 = Array.isArray(parsed) ? parsed.flat(1).map(pick).find(Boolean) : pick(parsed);
  } catch {
    try {
      user2 = JSON.parse(decodeURIComponent(raw))?.app?.user?.info;
    } catch {
      return null;
    }
  }
  if (!user2 || typeof user2 !== "object") return null;
  const value = user2;
  if (value.guest || value.is_guest) return null;
  return {
    uid: value.uid ?? value.user_id,
    nickname: value.nickname,
    avatar: value.avatar ?? value.avatarUrl ?? value.avatar_url
  };
}
var LocalPlatformLoginProbe = class {
  constructor(platform, page, check) {
    this.platform = platform;
    this.page = page;
    this.check = check;
    page.on("framenavigated", this.onNavigation);
    page.on("response", this.onResponse);
  }
  platform;
  page;
  check;
  diagnostic = {
    self_responses: 0,
    self_accepted: 0,
    self_rejected: 0,
    self_stale: 0,
    self_http_status: null,
    reads: 0,
    result: "not-read",
    source: "none"
  };
  /** Classification and counters only; never return URLs, account fields or cookie values. */
  diagnostics() {
    return { ...this.diagnostic };
  }
  found = null;
  revision = 0;
  responseSequence = 0;
  completedResponseSequence = 0;
  closed = false;
  loginOpened = false;
  onNavigation = (frame) => {
    if (frame === this.page.mainFrame()) {
      this.revision++;
      this.found = null;
    }
  };
  onResponse = (response) => {
    void this.capture(response).catch(() => {
      this.diagnostic.self_rejected++;
    });
  };
  invalidate() {
    this.revision++;
    this.found = null;
    this.responseSequence = 0;
    this.completedResponseSequence = 0;
  }
  async capture(response) {
    const url = new URL(response.url());
    if (!permittedPlatformUrl(this.platform, url.href)) return;
    const isSelfEndpoint = this.platform === "douyin" ? url.hostname === "www.douyin.com" && url.pathname === "/aweme/v1/web/user/profile/self/" : url.hostname === "www.kuaishou.com" && url.pathname === "/rest/v/profile/get";
    if (!isSelfEndpoint) return;
    this.diagnostic.self_responses++;
    this.diagnostic.self_http_status = response.status();
    const sequence = ++this.responseSequence;
    const revision = this.revision;
    this.found = null;
    if (response.status() !== 200 || Number(response.headers()["content-length"] ?? 0) > 65536) {
      this.diagnostic.self_rejected++;
      return;
    }
    const bytes = await response.body();
    if (bytes.length > 65536) {
      this.diagnostic.self_rejected++;
      return;
    }
    const body = JSON.parse(bytes.toString("utf8"));
    let found = null;
    if (this.platform === "kuaishou" && url.hostname === "www.kuaishou.com" && url.pathname === "/rest/v/profile/get") {
      const pageUrl = new URL(this.page.url());
      if (pageUrl.origin !== "https://www.kuaishou.com" || !["/", "/new-reco"].includes(pageUrl.pathname))
        return;
      const request2 = response.request();
      try {
        if (request2.frame() !== this.page.mainFrame()) return;
      } catch {
        return;
      }
      const raw = request2.postData();
      if (raw && raw.length > 8192) return;
      let fields = {};
      if (raw) {
        try {
          fields = record(JSON.parse(raw));
        } catch {
          fields = Object.fromEntries(new URLSearchParams(raw));
        }
      }
      const targets = ["userId", "user_id", "eid", "principalId"].flatMap(
        (key) => [url.searchParams.get(key), fields[key]].filter((v) => v !== null && v !== void 0)
      );
      if (targets.some((v) => typeof v !== "string") || new Set(targets).size > 1) return;
      found = kuaishouSelfIdentity(
        body,
        await this.page.context().cookies("https://www.kuaishou.com/"),
        targets[0] ?? null
      );
    } else {
      const identity = identityFromSelfResponse(this.platform, url.href, body);
      if (identity && response.request().frame() === this.page.mainFrame()) found = { identity };
    }
    if (this.closed || revision !== this.revision || sequence !== this.responseSequence || !permittedPlatformUrl(this.platform, this.page.url())) {
      this.diagnostic.self_stale++;
      return;
    }
    this.check();
    this.found = found;
    this.completedResponseSequence = sequence;
    if (found) this.diagnostic.self_accepted++;
    else this.diagnostic.self_rejected++;
  }
  async read() {
    this.diagnostic.reads++;
    this.diagnostic.result = "reading";
    this.diagnostic.source = "none";
    this.check();
    if (this.closed || this.page.isClosed()) {
      this.diagnostic.result = "closed";
      return null;
    }
    if (!permittedPlatformUrl(this.platform, this.page.url())) {
      this.diagnostic.result = "outside-platform";
      return null;
    }
    if (this.platform === "douyin") {
      const revision = this.revision;
      if (await this.page.locator("#trust-logout-dialog").isVisible()) return null;
      const cookies = liveCookies(
        await this.page.context().cookies("https://www.douyin.com/"),
        "douyin.com"
      );
      if (!cookies.some((c) => ["sessionid", "sessionid_ss"].includes(c.name))) {
        this.diagnostic.result = "no-session";
        return null;
      }
      const user2 = record(await this.page.evaluate(readDouyinSelfPage));
      this.check();
      const id2 = text2(user2.uid), name = text2(user2.nickname, 200);
      const observation = this.found ?? (id2 && id2 !== "0" && name ? {
        identity: {
          web_id: id2,
          display_name: name,
          live_id: null,
          verified_same_owner: null
        }
      } : null);
      if (!observation) {
        this.diagnostic.result = "no-identity";
        return null;
      }
      this.diagnostic.source = this.found ? "self-response" : "self-page";
      this.check();
      if (this.closed || this.page.isClosed() || revision !== this.revision || this.completedResponseSequence !== this.responseSequence || !permittedPlatformUrl(this.platform, this.page.url())) {
        this.diagnostic.result = "observation-invalidated";
        return null;
      }
      const current = this.responseSequence > 0 ? this.found : observation;
      if (!current) {
        this.diagnostic.result = "observation-invalidated";
        return null;
      }
      if (this.responseSequence > 0) this.diagnostic.source = "self-response";
      this.diagnostic.result = "identity-ready";
      return current;
    }
    if (this.found) {
      this.diagnostic.source = "self-response";
      this.diagnostic.result = "identity-ready";
      return this.found;
    }
    if (this.platform === "kuaishou" && !this.loginOpened) {
      const button = this.page.locator(
        "#app div.login span.sidebar-login-button span.btn-main-box.btn-primary"
      );
      if (await button.isVisible()) {
        await button.click({ timeout: 1e3 });
        this.loginOpened = true;
      }
    }
    this.diagnostic.result = "no-identity";
    return null;
  }
  dispose() {
    this.closed = true;
    this.page.off("response", this.onResponse);
    this.page.off("framenavigated", this.onNavigation);
  }
};

// runner/account.ts
async function account(host, timeoutMs, openTimeout) {
  const observation = await login(host, timeoutMs, openTimeout);
  await host.commitIdentity(observation.identity, observation.webUserId);
  return observation;
}
async function login({ page, platform, signal, report }, timeoutMs = 3e5, openTimeout = 3e4) {
  const probe = new LocalPlatformLoginProbe(platform, page, () => signal.throwIfAborted());
  const deadline = Date.now() + timeoutMs;
  const navigate = () => page.goto(authorizationUrls[platform], { waitUntil: "domcontentloaded", timeout: Math.max(1, Math.min(openTimeout, deadline - Date.now())) });
  try {
    report("\u6B63\u5728\u6253\u5F00\u5B98\u65B9\u9875\u9762");
    await navigate();
    let attempts = 0, missing = 0;
    report("\u8BF7\u5728 Chrome \u5B98\u65B9\u9875\u9762\u767B\u5F55\u5E76\u786E\u8BA4\u8BBE\u5907");
    let lastReason = "";
    while (Date.now() < deadline) {
      signal.throwIfAborted();
      if (page.isClosed()) throw Error("CLOSED");
      const account2 = await probe.read().catch((error) => {
        if (error instanceof Error && error.message.includes("Execution context was destroyed"))
          return null;
        throw error;
      });
      if (account2) return account2;
      const result = probe.diagnostics().result;
      if (result !== lastReason) {
        lastReason = result;
        if (result === "reading") report("\u8BF7\u5728 Chrome \u5B98\u65B9\u9875\u9762\u786E\u8BA4\u8BBE\u5907");
        if (result === "no-session") report("\u8BF7\u5728 Chrome \u7684\u6296\u97F3\u9875\u9762\u626B\u7801\u767B\u5F55");
        if (result === "outside-platform") report("\u8BF7\u8FD4\u56DE\u5B98\u65B9\u767B\u5F55\u9875");
        if (platform === "douyin" && ["no-identity", "observation-invalidated"].includes(result))
          report("\u6B63\u5728\u6838\u5BF9\u6296\u97F3\u672C\u4EBA\u8D44\u6599");
      }
      if (result === "no-identity" || result === "observation-invalidated") {
        if (++missing >= 10 && attempts < 2 && (platform === "douyin" || (await page.context().cookies(authorizationUrls[platform])).some(
          (c) => c.name === "userId"
        ))) {
          attempts++;
          missing = 0;
          probe.invalidate();
          await navigate();
        }
      } else missing = 0;
      await delay3(700, void 0, { signal });
    }
    throw Error("LOGIN_TIMEOUT");
  } finally {
    probe.dispose();
  }
}

// runner/kuaishou-live-owner.ts
var id = (value) => identifier(value) || (typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? String(value) : "");
function matchedLiveOwner(body, webEid, webUserId) {
  const envelope = object(body);
  if (envelope.result !== 1 || envelope.success === false || envelope.code !== void 0 && envelope.code !== 0)
    return null;
  const owner = object(envelope.ownerInfo ?? object(envelope.data).ownerInfo);
  const live = id(owner.id);
  if (!live || owner.guest || owner.isGuest || owner.is_guest || !webEid || !webUserId) return null;
  const eid = id(owner.eid);
  const user2 = id(owner.userId ?? owner.user_id);
  if (owner.eid !== void 0 && eid !== webEid || (owner.userId !== void 0 || owner.user_id !== void 0) && user2 !== webUserId)
    return null;
  return eid === webEid || user2 === webUserId || live === webUserId ? live : null;
}
async function observeLiveOwner(page, webEid, webUserId, check) {
  await check();
  const origin = "https://live.kuaishou.com";
  const before = /* @__PURE__ */ new WeakSet();
  const started = (req) => {
    before.add(req);
  };
  page.on("request", started);
  const result = page.waitForResponse(
    (res) => {
      const req = res.request(), url = new URL(res.url());
      if (url.origin !== origin || url.pathname !== "/live_api/baseuser/userinfo" || url.search || res.status() !== 200 || res.fromServiceWorker() || req.redirectedFrom() || !before.has(req) || !["fetch", "xhr"].includes(req.resourceType()) || req.frame() !== page.mainFrame() || new URL(page.url()).origin !== origin)
        return false;
      const data = req.postData()?.trim();
      return !data || data === "{}";
    },
    { timeout: 6e3 }
  );
  void result.catch(() => {
  });
  try {
    await page.goto(origin + "/", { waitUntil: "domcontentloaded", timeout: 6e3 });
    const res = await result;
    const data = await readRecoveryBody(res, 65536, 1500);
    await check();
    if (new URL(page.url()).origin !== origin || data.result !== "json") return null;
    return matchedLiveOwner(data.value, webEid, webUserId);
  } catch (error) {
    await check();
    if (!page.isClosed() && error instanceof Error && (error.name === "TimeoutError" || error.message.startsWith("page.goto: net::ERR_")))
      return null;
    throw error;
  } finally {
    page.off("request", started);
  }
}

// runner/search-recheck.ts
import { setTimeout as delay4 } from "node:timers/promises";
async function recheckSearch(page, keyword, signal, report, searchSelector, guard) {
  const input = page.locator(searchSelector).filter({ visible: true });
  const results = page.locator("#search-result-container");
  const deadline = Date.now() + 3e5;
  let submitted = false;
  let clearSince = 0;
  let revision = -1;
  let last = "";
  try {
    for (; ; ) {
      signal.throwIfAborted();
      if (Date.now() > deadline) throw Error("RECHECK_TIMEOUT");
      if (page.isClosed()) throw Error("CLOSED");
      const state = await guard.observe();
      const stage = state.present ? "\u8BF7\u5728 Chrome \u624B\u52A8\u5B8C\u6210\u6296\u97F3\u5B89\u5168\u9A8C\u8BC1" : submitted ? "\u7B49\u5F85\u6296\u97F3\u663E\u793A\u641C\u7D22\u7ED3\u679C\uFF0C\u82E5\u9875\u9762\u63D0\u793A\u91CD\u8BD5\u8BF7\u5728 Chrome \u4E2D\u64CD\u4F5C" : "\u6B63\u5728\u6838\u9A8C\u6296\u97F3\u641C\u7D22\u9875";
      if (last !== stage) {
        report(stage);
        last = stage;
      }
      if (state.revision !== revision) {
        revision = state.revision;
        clearSince = 0;
      }
      if (!state.present && new URL(page.url()).origin === "https://www.douyin.com") {
        if (!submitted && await input.count() === 1 && await input.isEditable() && await input.evaluate((element) => element instanceof HTMLInputElement && ["text", "search"].includes(element.type) && element.autocomplete !== "one-time-code" && !element.form?.querySelector("input[type=password]"))) {
          await input.fill(keyword, { timeout: 3e3 });
          if (!(await guard.observe()).present && await input.inputValue({ timeout: 1e3 }) === keyword) {
            signal.throwIfAborted();
            await input.press("Enter", { timeout: 3e3 });
            submitted = true;
          }
        } else if (submitted && await input.isVisible() && await input.inputValue({ timeout: 1e3 }) === keyword && await results.count() === 1 && await results.isVisible()) {
          clearSince ||= Date.now();
          if (Date.now() - clearSince >= 2e3 && !(await guard.observe()).present && guard.state().revision === revision)
            return;
        } else clearSince = 0;
      }
      await delay4(500, void 0, { signal });
    }
  } finally {
    await guard.dispose();
  }
}

// runner/collection.ts
async function collect(host, chain, frame) {
  const { platform, task, page, signal, report, check } = host;
  if (!task || task.mode !== chain.mode || platform !== chain.platform) throw Error("INVALID_JOB");
  const release = applyRelease(chain, frame);
  const read = () => account(host, release.timeout("account.verify"), 3e4);
  const { identity, webUserId } = await read();
  if (platform === "douyin" && task.mode === "keyword" && (host.manualStart ?? host.previousVerification())) {
    await recheckSearch(page, task.source, signal, report, release.chain.search, host.observer());
    const fresh = await read();
    if (fresh.identity.web_id !== identity.web_id) throw Error("CHANGED");
  }
  host.startGuard();
  await check();
  if (platform === "kuaishou" && task.mode === "live") {
    if (!webUserId || !await observeLiveOwner(page, identity.web_id, webUserId, check))
      throw Error("LIVE_OWNER");
  }
  const stages = {
    search: "\u6B63\u5728\u641C\u7D22",
    list: "\u6B63\u5728\u8BFB\u53D6\u4F5C\u54C1",
    comments: "\u6B63\u5728\u8BFB\u53D6\u8BC4\u8BBA",
    submit: "\u6B63\u5728\u4FDD\u5B58\u7EBF\u7D22",
    live: "\u6B63\u5728\u8BFB\u53D6\u76F4\u64AD\u95F4"
  };
  report(task.mode === "keyword" ? stages.search : "\u6B63\u5728\u6253\u5F00\u6765\u6E90");
  const result = await collectChain(
    release.chain,
    {
      page,
      signal,
      check,
      remaining: host.remaining,
      release: { timeout: release.timeout, waits: release.waits, selectors: release.chain }
    },
    task.source,
    {
      untilTarget: true,
      actions: 0,
      scans: 0,
      target: task.target,
      commentKeywords: task.keywords
    },
    { items: [], scanned: 0, confirmed: 0, events: [] },
    host.submit,
    async (progress) => report(stages[progress.stage ?? ""] ?? "\u6B63\u5728\u91C7\u96C6", progress.readCount)
  );
  if (result.confirmed !== task.target) throw Error("INSUFFICIENT");
}

// plugins/douyin-crawler/src/reply-control.ts
async function douyinReplyControl(row, chain) {
  const own = row.locator(`:scope :not(:scope :is(${chain.replyRow}) *)`);
  let candidates = row.locator(chain.replyControl);
  if (await candidates.and(own).count() === 0)
    candidates = row.getByText("\u56DE\u590D", { exact: true });
  const owned = candidates.and(own);
  const locator = owned.filter({ visible: true });
  return {
    locator,
    reply_candidates: await candidates.count(),
    reply_owned_controls: await owned.count(),
    reply_controls: await locator.count()
  };
}

// plugins/douyin-crawler/src/douyin-guide.ts
function douyinGuideWork(url, item) {
  if (!/^\d{1,32}$/.test(item) || !permittedPlatformUrl("douyin", url)) return false;
  const parsed = new URL(url);
  if (parsed.origin !== "https://www.douyin.com") return false;
  const pathItem = parsed.pathname.match(/^\/(?:video|note)\/(\d+)\/?$/)?.[1];
  const modal = parsed.searchParams.getAll("modal_id");
  if (modal.length > 1 || modal.length === 1 && modal[0] !== item) return false;
  const modalPage = /^\/(?:$|search\/[^/]+\/?$|user\/[^/]+(?:\/search\/[^/]+)?\/?$)/.test(
    parsed.pathname
  );
  return pathItem === item || modalPage && modal[0] === item;
}
async function dismissDouyinGuide(runtime, item, waitMs = 0) {
  const { page, signal } = runtime;
  const now = () => runtime.activeNow?.() ?? performance.now();
  const started = now();
  let checkElapsed = 0;
  let stage = "inspect";
  let clickAttempted = false;
  const uiElapsed = () => Math.max(0, now() - started - checkElapsed);
  const remaining = () => {
    signal.throwIfAborted();
    const budget = Math.min(3500 - uiElapsed(), runtime.remaining() - 4500);
    if (budget <= 0) throw new Error("PLATFORM_GUIDE_UNCONFIRMED");
    return budget;
  };
  const check = async () => {
    signal.throwIfAborted();
    const checkStarted = now();
    try {
      await runtime.check();
    } finally {
      checkElapsed += Math.max(0, now() - checkStarted);
    }
    signal.throwIfAborted();
    if (runtime.remaining() <= 0) throw new Error("SEND_EXPIRED");
    if (!douyinGuideWork(page.url(), item)) throw new Error("PLATFORM_SOURCE_IDENTITY_MISMATCH");
  };
  const masks = page.locator('[data-e2e="recommend-guide-mask"]').filter({ visible: true });
  const buttons = masks.getByRole("button", { name: "\u6211\u77E5\u9053\u4E86", exact: true }).filter({ visible: true });
  let maskCount = 0;
  let buttonCount = 0;
  const closed = async () => {
    signal.throwIfAborted();
    maskCount = await masks.count();
    await check();
    maskCount = await masks.count();
    if (maskCount !== 0) return false;
    buttonCount = 0;
    return true;
  };
  const observe = (phase) => {
    try {
      runtime.observeComments?.({ phase, guide_masks: maskCount, guide_buttons: buttonCount });
    } catch {
    }
  };
  const diagnostic = (phase, error) => {
    console.info(
      "PLATFORM_GUIDE_DIAGNOSTIC",
      JSON.stringify({
        at: (/* @__PURE__ */ new Date()).toISOString(),
        phase,
        stage,
        ui_elapsed_ms: Math.round(uiElapsed()),
        check_elapsed_ms: Math.round(checkElapsed),
        guide_masks: maskCount,
        guide_buttons: buttonCount,
        click_attempted: clickAttempted,
        code: error instanceof Error && /^[A-Z_]{1,80}$/.test(error.message) ? error.message : error instanceof Error && error.name === "TimeoutError" ? "UI_TIMEOUT" : error === void 0 ? void 0 : "OPERATION_FAILED"
      })
    );
  };
  try {
    signal.throwIfAborted();
    if (runtime.remaining() <= 4500 && await masks.count() === 0) return false;
    await check();
    if (waitMs > 0 && await masks.count() === 0) {
      try {
        await masks.first().waitFor({ state: "visible", timeout: Math.min(waitMs, remaining()) });
      } catch (error) {
        if (!(error instanceof Error) || error.name !== "TimeoutError") throw error;
      }
    }
    maskCount = await masks.count();
    if (maskCount === 0) return false;
    await check();
    buttonCount = await buttons.count();
    observe("guide-detected");
    stage = "button";
    if (maskCount === 1 && buttonCount === 0) {
      try {
        await buttons.first().waitFor({ state: "visible", timeout: Math.min(700, remaining()) });
      } catch (error) {
        if (!(error instanceof Error) || error.name !== "TimeoutError") throw error;
      }
      await check();
      maskCount = await masks.count();
      if (maskCount === 0) return false;
      buttonCount = await buttons.count();
    }
    if (maskCount !== 1 || buttonCount !== 1) throw new Error("PLATFORM_GUIDE_UNCONFIRMED");
    stage = "pause";
    remaining();
    await pauseInteraction({ ...runtime, check }, 500, 800);
    await check();
    if (await masks.count() === 0) return false;
    if (await masks.count() !== 1 || await buttons.count() !== 1)
      throw new Error("PLATFORM_GUIDE_UNCONFIRMED");
    try {
      stage = "click";
      const clickBudget = remaining();
      clickAttempted = true;
      await buttons.click({ timeout: Math.min(1200, clickBudget) });
    } catch (error) {
      stage = "confirm";
      if (!await closed()) throw error;
    }
    stage = "confirm";
    if (!await closed()) {
      try {
        await masks.first().waitFor({ state: "hidden", timeout: Math.min(1200, remaining()) });
      } catch (error) {
        if (!await closed()) throw error;
      }
      if (!await closed()) throw new Error("PLATFORM_GUIDE_UNCONFIRMED");
    }
    observe("guide-dismissed");
    diagnostic("dismissed");
    return true;
  } catch (error) {
    observe("guide-unavailable");
    diagnostic("unavailable", error);
    throw error;
  }
}

// plugins/douyin-crawler/src/comment-scroll.ts
async function scrollDouyinComments(runtime, item) {
  let phase = "pre-check";
  let source = null;
  try {
    await runtime.check();
    runtime.signal.throwIfAborted();
    phase = "identity";
    source = { url_parse_ok: false };
    const url = new URL(runtime.page.url());
    const pathItem = url.pathname.match(/^\/(?:video|note)\/(\d+)/)?.[1];
    const modalItems = url.searchParams.getAll("modal_id");
    source = {
      url_parse_ok: true,
      permitted: permittedPlatformUrl("douyin", url.href),
      route_kind: /^\/video(?:\/|$)/.test(url.pathname) ? "video" : /^\/note(?:\/|$)/.test(url.pathname) ? "note" : /^\/search(?:\/|$)/.test(url.pathname) ? "search" : /^\/user(?:\/|$)/.test(url.pathname) ? "user" : url.pathname === "/" ? "root" : "other",
      path_has_item: !!pathItem,
      path_matches_selected: pathItem === item,
      modal_present: modalItems.length > 0,
      modal_multiple: modalItems.length > 1,
      modal_matches_selected: modalItems.length > 0 && modalItems.every((value) => value === item),
      path_modal_agree: !!pathItem && modalItems.length > 0 && modalItems.every((value) => value === pathItem)
    };
    if (!douyinGuideWork(url.href, item)) throw new Error("PLATFORM_SOURCE_INVALID");
    phase = "evaluate";
    const observation = await runtime.page.locator('[data-e2e="comment-list"]').filter({ visible: true }).evaluateAll(async (lists, expectedItem) => {
      if (lists.length > 1) throw new Error("PLATFORM_SELECTOR_AMBIGUOUS");
      const list = lists[0];
      if (!(list instanceof HTMLElement)) return { status: "list-missing", moved: false };
      const url2 = new URL(location.href);
      const modal = url2.searchParams.getAll("modal_id");
      const pathItem2 = url2.pathname.match(/^\/(?:video|note)\/(\d+)\/?$/)?.[1];
      const modalPage = /^\/(?:$|search\/[^/]+\/?$|user\/[^/]+(?:\/search\/[^/]+)?\/?$)/.test(
        url2.pathname
      );
      if (url2.origin !== "https://www.douyin.com" || url2.username || url2.password || modal.length > 1 || modal.length === 1 && modal[0] !== expectedItem || !(pathItem2 === expectedItem || modalPage && modal[0] === expectedItem))
        throw new Error("PLATFORM_SOURCE_INVALID");
      const standalone = /^\/(?:video|note)\/\d+\/?$/.test(url2.pathname) && url2.pathname.match(/\/(\d+)\/?$/)?.[1] === expectedItem && (!url2.searchParams.has("modal_id") || url2.searchParams.get("modal_id") === expectedItem);
      const details = Array.from(
        document.querySelectorAll('[data-e2e="video-detail"], [data-e2e="note-detail"]')
      ).filter((node) => {
        const rect = node.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0 && getComputedStyle(node).visibility !== "hidden";
      });
      const detail = standalone && details.length === 1 && details[0].contains(list);
      const scrollable = (node) => node.clientHeight > 0 && node.scrollHeight > node.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(node).overflowY);
      let target = list;
      let level = 0;
      for (; target; level++, target = target.parentElement) {
        if (target === document.body || target === document.documentElement) break;
        if (target.querySelector('[data-e2e="user-post-list"], #search-result-container')) break;
        if (!detail && (target.matches('[data-e2e="feed-active-video"]') || target.querySelector('video, [data-e2e="feed-active-video"]')))
          break;
        if (scrollable(target)) {
          const before = target.scrollTop;
          const maximum = target.scrollHeight - target.clientHeight;
          const requested = Math.max(
            before,
            Math.min(
              maximum,
              target === list ? maximum : before + list.getBoundingClientRect().bottom - (target.getBoundingClientRect().top + target.clientTop + target.clientHeight) + 64
            )
          );
          target.scrollTo({ top: requested, behavior: "smooth" });
          await new Promise((resolve) => setTimeout(resolve, 1e3));
          if (location.href !== url2.href) throw new Error("PLATFORM_SOURCE_INVALID");
          const after = target.scrollTop;
          return {
            status: target.isConnected ? "observed" : "detached",
            container: target === list ? "comment-list" : detail ? "work-ancestor" : "comment-panel",
            level,
            before: Math.round(before),
            requested: Math.round(requested),
            after: Math.round(after),
            client_height: target.clientHeight,
            scroll_height: target.scrollHeight,
            moved: target.isConnected && after > before + 1
          };
        }
      }
      return { status: "container-missing", moved: false };
    }, item);
    phase = "post-check";
    runtime.signal.throwIfAborted();
    await runtime.check();
    console.info(
      "PLATFORM_COLLECTION_SCROLL_DIAGNOSTIC",
      JSON.stringify({
        at: (/* @__PURE__ */ new Date()).toISOString(),
        item,
        ...observation
      })
    );
    return observation.moved;
  } catch (error) {
    try {
      console.info(
        "PLATFORM_COLLECTION_SCROLL_FAILURE_DIAGNOSTIC",
        JSON.stringify({
          at: (/* @__PURE__ */ new Date()).toISOString(),
          phase,
          source,
          error: platformExecutionDiagnostic(error)
        })
      );
    } catch {
    }
    throw error;
  }
}

// plugins/douyin-crawler/src/work-detail-contract.ts
var object3 = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
function parseDouyinWorkDetail(body, item) {
  const fail = (reason, code = "PLATFORM_RESPONSE_READ_FAILED") => ({
    ok: false,
    reason,
    code
  });
  if (!object3(body)) return fail("body-type");
  if (typeof body.status_code !== "number") return fail("status-type");
  if (body.status_code !== 0) return fail("status-nonzero");
  if (!object3(body.aweme_detail)) return fail("detail-type");
  const detail = body.aweme_detail;
  if (typeof detail.aweme_id !== "string" || detail.aweme_id !== item)
    return fail("work", "PLATFORM_SOURCE_INVALID");
  if (detail.item_title != null && typeof detail.item_title !== "string" || detail.desc != null && typeof detail.desc !== "string" || detail.text_extra != null && !Array.isArray(detail.text_extra))
    return fail("metadata-shape");
  const title = typeof detail.item_title === "string" ? detail.item_title.trim() : "";
  const description = typeof detail.desc === "string" ? detail.desc.trim() : "";
  const extras = Array.isArray(detail.text_extra) ? detail.text_extra : [];
  if (extras.length > 1e3)
    return fail("metadata-capacity", "AI_COMMENT_CONTEXT_CAPACITY_EXCEEDED");
  const topics = [];
  for (const extra of extras) {
    if (!object3(extra) || extra.hashtag_name == null) continue;
    if (typeof extra.hashtag_name !== "string") return fail("topic-shape");
    const name = extra.hashtag_name.trim();
    if (name) topics.push(name.startsWith("#") ? name : "#" + name);
  }
  if (title.length > 2e3 || description.length > 6e3 || topics.length > 50 || topics.some((topic) => topic.length > 200))
    return fail("metadata-capacity", "AI_COMMENT_CONTEXT_CAPACITY_EXCEEDED");
  const publishedAt = published(detail.create_time);
  if (detail.create_time != null && !publishedAt)
    return fail("publication", "CONTENT_TIME_INELIGIBLE");
  return { ok: true, title, description, topics: [...new Set(topics)], publishedAt };
}
var douyinWorkDetailEndpoint = {
  path: "/aweme/v1/web/aweme/detail/",
  origins: ["https://www.douyin.com", "https://www-hj.douyin.com"]
};
function isDouyinWorkDetailUrl(value, item) {
  try {
    const url = new URL(value);
    const items = url.searchParams.getAll("aweme_id");
    return douyinWorkDetailEndpoint.origins.includes(url.origin) && !url.username && !url.password && !url.hash && url.pathname === douyinWorkDetailEndpoint.path && items.length === 1 && items[0] === item;
  } catch {
    return false;
  }
}
function retainDouyinWorkDetail(previous, next) {
  if (previous && !previous.ok) return previous;
  if (!next.ok)
    return ["CONTENT_TIME_INELIGIBLE", "PLATFORM_SOURCE_INVALID"].includes(next.code) ? next : previous;
  if (previous?.publishedAt && next.publishedAt && previous.publishedAt !== next.publishedAt)
    return { ok: false, reason: "publication-conflict", code: "CONTENT_TIME_INELIGIBLE" };
  return {
    ...next,
    title: next.title || previous?.title || "",
    description: next.description || previous?.description || "",
    topics: next.topics.length ? next.topics : previous?.topics ?? [],
    publishedAt: previous?.publishedAt ?? next.publishedAt
  };
}

// plugins/douyin-crawler/src/profile-work-contract.ts
var object4 = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
function isDouyinProfileWorksUrl(value, profile) {
  try {
    const url = new URL(value);
    const profiles = url.searchParams.getAll("sec_user_id");
    return url.origin === "https://www.douyin.com" && !url.username && !url.password && !url.hash && url.pathname === "/aweme/v1/web/aweme/post/" && profiles.length === 1 && profiles[0] === profile;
  } catch {
    return false;
  }
}
function parseDouyinProfileWorks(body, profile) {
  if (!object4(body) || body.status_code !== 0 || !Array.isArray(body.aweme_list)) return null;
  if (body.aweme_list.length > 1e3) return null;
  const works = /* @__PURE__ */ new Map();
  for (const row of body.aweme_list) {
    if (!object4(row) || typeof row.aweme_id !== "string" || !/^\d{1,32}$/.test(row.aweme_id))
      return null;
    const invalid2 = (reason, code = "PLATFORM_SOURCE_INVALID") => ({
      ok: false,
      reason,
      code
    });
    let detail;
    if (works.has(row.aweme_id)) detail = invalid2("duplicate-work");
    else if (!object4(row.author) || row.author.sec_uid !== profile)
      detail = invalid2("profile-author");
    else {
      detail = parseDouyinWorkDetail({ status_code: 0, aweme_detail: row }, row.aweme_id);
      if (detail.ok && !detail.publishedAt)
        detail = invalid2("publication-missing", "PLATFORM_RESPONSE_READ_FAILED");
    }
    works.set(row.aweme_id, detail);
  }
  return works;
}

// plugins/douyin-crawler/src/profile-work-observation.ts
var observations = /* @__PURE__ */ new WeakMap();
function observeDouyinProfileWorks(runtime, navigation) {
  runtime.signal.throwIfAborted();
  const profile = new URL(navigation).pathname.match(/^\/user\/([A-Za-z0-9_-]{1,256})\/?$/)?.[1];
  if (!profile || new URL(navigation).origin !== "https://www.douyin.com")
    throw new Error("PLATFORM_SOURCE_INVALID");
  let active = true;
  const works = /* @__PURE__ */ new Map();
  const requests = /* @__PURE__ */ new WeakSet();
  const pending = /* @__PURE__ */ new Set();
  const current = () => active && !runtime.signal.aborted && !runtime.page.isClosed() && observations.get(runtime.page) === observation;
  const request2 = (value) => {
    try {
      const page = new URL(runtime.page.url());
      if (current() && page.origin === "https://www.douyin.com" && page.pathname.replace(/\/$/, "") === "/user/" + profile && isDouyinProfileWorksUrl(value.url(), profile) && ["xhr", "fetch"].includes(value.resourceType()) && value.method() === "GET" && !value.redirectedFrom() && value.frame() === runtime.page.mainFrame())
        requests.add(value);
    } catch {
    }
  };
  const inspect = async (response2) => {
    if (!current() || !requests.has(response2.request()) || response2.fromServiceWorker() || response2.status() !== 200 || !isDouyinProfileWorksUrl(response2.url(), profile))
      return;
    const body = await readRecoveryBody(response2, 2e6, Math.min(2e3, runtime.remaining()));
    if (!current()) return;
    const parsed = body.result === "json" ? parseDouyinProfileWorks(body.value, profile) : null;
    if (parsed) {
      for (const [item, detail] of parsed) {
        if (works.size >= 500 && !works.has(item)) continue;
        works.set(item, retainDouyinWorkDetail(works.get(item), detail));
      }
    }
    console.info(
      "PLATFORM_PROFILE_WORK_DIAGNOSTIC",
      JSON.stringify({
        at: (/* @__PURE__ */ new Date()).toISOString(),
        platform: "douyin",
        stage: "response",
        result: parsed ? "parsed" : body.result === "json" ? "list-contract" : body.result,
        rows: parsed?.size ?? 0,
        accepted: parsed ? [...parsed.values()].filter((value) => value.ok).length : 0,
        cached: works.size
      })
    );
  };
  const response = (value) => {
    if (!current() || !requests.has(value.request()) || pending.size >= 4) return;
    const work = inspect(value).catch(() => {
    }).finally(() => pending.delete(work));
    pending.add(work);
  };
  const observation = {
    read: async (item) => {
      await Promise.all(pending);
      if (!current()) return void 0;
      const detail = works.get(item);
      console.info(
        "PLATFORM_PROFILE_WORK_DIAGNOSTIC",
        JSON.stringify({
          at: (/* @__PURE__ */ new Date()).toISOString(),
          platform: "douyin",
          stage: "selected",
          result: detail ? detail.ok ? "confirmed" : detail.reason : "not-observed"
        })
      );
      return detail;
    }
  };
  observations.set(runtime.page, observation);
  runtime.page.on("request", request2);
  runtime.page.on("response", response);
  const dispose = () => {
    active = false;
    works.clear();
    runtime.page.off("request", request2);
    runtime.page.off("response", response);
    runtime.signal.removeEventListener("abort", dispose);
    if (observations.get(runtime.page) === observation) observations.delete(runtime.page);
  };
  runtime.signal.addEventListener("abort", dispose, { once: true });
  return { dispose };
}
async function observedDouyinProfileWork(runtime, item) {
  return observations.get(runtime.page)?.read(item);
}

// plugins/douyin-crawler/src/work-detail-observation.ts
var observations2 = /* @__PURE__ */ new WeakMap();
function observeDouyinWorkDetail(runtime, item) {
  runtime.signal.throwIfAborted();
  let active = true;
  let evidence;
  const requests = /* @__PURE__ */ new WeakSet();
  const pending = /* @__PURE__ */ new Set();
  const current = () => active && !runtime.signal.aborted && !runtime.page.isClosed() && observations2.get(runtime.page) === observation;
  const request2 = (value) => {
    try {
      if (current() && isDouyinWorkDetailUrl(value.url(), item) && ["xhr", "fetch"].includes(value.resourceType()) && !value.redirectedFrom() && value.frame() === runtime.page.mainFrame())
        requests.add(value);
    } catch {
    }
  };
  const inspect = async (response2) => {
    const value = response2.request();
    if (!current() || !requests.has(value) || response2.fromServiceWorker() || response2.status() !== 200 || !isDouyinWorkDetailUrl(response2.url(), item))
      return;
    const body = await readRecoveryBody(response2, 1024 * 1024, Math.min(2e3, runtime.remaining()));
    if (!current()) return;
    const parsed = body.result === "json" ? parseDouyinWorkDetail(body.value, item) : null;
    if (parsed) evidence = retainDouyinWorkDetail(evidence, parsed);
    console.info(
      "PLATFORM_AI_DETAIL_DIAGNOSTIC",
      JSON.stringify({
        at: (/* @__PURE__ */ new Date()).toISOString(),
        platform: "douyin",
        source: "observed-detail-response",
        detail_response_origin: new URL(response2.url()).origin,
        status: 200,
        result: evidence && !evidence.ok ? evidence.reason : parsed ? parsed.ok ? "confirmed" : parsed.reason : body.result
      })
    );
  };
  const response = (value) => {
    if (!current() || !requests.has(value.request()) || pending.size >= 4) return;
    const work = inspect(value).catch(() => {
    }).finally(() => pending.delete(work));
    pending.add(work);
  };
  const observation = {
    item,
    read: async () => {
      await Promise.all(pending);
      const profile = await observedDouyinProfileWork(runtime, item);
      if (!current()) return void 0;
      if (profile) evidence = retainDouyinWorkDetail(evidence, profile);
      if (evidence && !evidence.ok)
        throw recordDetailSourceFailure(new Error(evidence.code), evidence.reason);
      return evidence;
    }
  };
  observations2.set(runtime.page, observation);
  runtime.page.on("request", request2);
  runtime.page.on("response", response);
  const dispose = () => {
    active = false;
    evidence = void 0;
    runtime.page.off("request", request2);
    runtime.page.off("response", response);
    runtime.signal.removeEventListener("abort", dispose);
    if (observations2.get(runtime.page) === observation) observations2.delete(runtime.page);
  };
  runtime.signal.addEventListener("abort", dispose, { once: true });
  return { dispose };
}
async function observedDouyinWorkDetail(runtime, item) {
  const observation = observations2.get(runtime.page);
  return observation?.item === item ? observation.read() : void 0;
}

// plugins/douyin-crawler/src/hosted-detail.ts
import { setTimeout as delay5 } from "node:timers/promises";
function combine(item, local, detail) {
  const search = local?.searchWork;
  if (search && search.id !== item)
    throw recordDetailSourceFailure(new Error("PLATFORM_SOURCE_INVALID"), "work");
  if (search && (!recentPublication(search.publishedAt) || detail?.publishedAt && search.publishedAt !== detail.publishedAt))
    throw recordDetailSourceFailure(new Error("CONTENT_TIME_INELIGIBLE"), "publication");
  if (!detail && !search) return void 0;
  return {
    ok: true,
    title: detail?.title || search?.title || "",
    description: detail?.description || search?.description || local?.description || "",
    topics: detail?.topics.length ? detail.topics : local?.topics ?? [],
    publishedAt: detail?.publishedAt ?? search?.publishedAt ?? null
  };
}
async function readDouyinHostedDetail(runtime, href, item, local) {
  const deadline = performance.now() + Math.min(8e3, runtime.remaining() - 1e3);
  const first = await readOnce(runtime, href, item, deadline, local);
  if (first !== null) return first;
  await delay5(250, void 0, { signal: runtime.signal });
  await runtime.check();
  return readOnce(runtime, href, item, deadline, local);
}
async function readOnce(runtime, href, item, deadline, local) {
  runtime.signal.throwIfAborted();
  const observed = await observedDouyinWorkDetail(runtime, item);
  runtime.signal.throwIfAborted();
  if (runtime.page.url() !== href)
    throw recordDetailSourceFailure(new Error("PLATFORM_SOURCE_INVALID"), "page");
  const available = combine(item, local, observed);
  if (available && (available.title || available.description || available.topics.length))
    return { ...available, source: local?.searchWork ? "search-result" : "observed-work" };
  const timeout = Math.floor(
    Math.min(4500, deadline - performance.now(), runtime.remaining() - 1e3)
  );
  if (timeout < 1) throw new Error("PLATFORM_RESPONSE_TIMEOUT");
  runtime.signal.throwIfAborted();
  const request2 = await runtime.page.evaluateHandle(
    ({ href: href2, item: item2, timeout: timeout2, detailEndpoint }) => {
      const controller = new AbortController();
      const result = (async () => {
        const fail = (code, reason, status2 = 0, responseOrigin) => ({
          ok: false,
          code,
          reason,
          status: status2,
          responseOrigin
        });
        if (location.href !== href2 || location.origin !== "https://www.douyin.com")
          return fail("PLATFORM_SOURCE_INVALID", "page");
        const endpoint = new URL(detailEndpoint.path, location.origin);
        endpoint.searchParams.set("aweme_id", item2);
        const timer = setTimeout(() => controller.abort(), timeout2);
        let status = 0;
        try {
          const response = await fetch(endpoint.href, {
            credentials: "same-origin",
            redirect: "error",
            cache: "no-store",
            signal: controller.signal
          });
          status = response.status;
          if (response.redirected)
            return fail("PLATFORM_SOURCE_INVALID", "response-redirect", status);
          let responseUrl;
          try {
            responseUrl = new URL(response.url);
          } catch {
            return fail("PLATFORM_SOURCE_INVALID", "response-url", status);
          }
          if (!detailEndpoint.origins.includes(responseUrl.origin))
            return fail("PLATFORM_SOURCE_INVALID", "response-origin", status, responseUrl.origin);
          if (responseUrl.username || responseUrl.password)
            return fail("PLATFORM_SOURCE_INVALID", "response-userinfo", status);
          if (responseUrl.hash) return fail("PLATFORM_SOURCE_INVALID", "response-fragment", status);
          if (responseUrl.pathname !== endpoint.pathname)
            return fail(
              "PLATFORM_SOURCE_INVALID",
              responseUrl.pathname + "/" === endpoint.pathname ? "response-path-trailing-slash" : "response-path",
              status
            );
          const responseItems = responseUrl.searchParams.getAll("aweme_id");
          if (responseItems.length !== 1 || responseItems[0] !== item2)
            return fail("PLATFORM_SOURCE_INVALID", "response-work", status);
          if (status !== 200) return fail("PLATFORM_RESPONSE_READ_FAILED", "http", status);
          const maximum = 1024 * 1024;
          const declared = Number(response.headers.get("content-length"));
          if (declared > maximum)
            return fail("PLATFORM_RESPONSE_TOO_LARGE", "body-capacity", status);
          const empty2 = () => fail(
            "PLATFORM_RESPONSE_READ_FAILED",
            declared > 0 ? "read" : "empty-body",
            status,
            responseUrl.origin
          );
          if (!response.body) return empty2();
          const reader = response.body.getReader();
          const chunks = [];
          let size = 0;
          try {
            while (true) {
              const chunk = await reader.read();
              if (chunk.done) break;
              size += chunk.value.byteLength;
              if (size > maximum)
                return fail("PLATFORM_RESPONSE_TOO_LARGE", "body-capacity", status);
              chunks.push(chunk.value);
            }
          } finally {
            await reader.cancel().catch(() => {
            });
            reader.releaseLock();
          }
          if (size === 0) return empty2();
          const bytes = new Uint8Array(size);
          let offset = 0;
          for (const chunk of chunks) {
            bytes.set(chunk, offset);
            offset += chunk.byteLength;
          }
          const body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
          if (location.href !== href2) return fail("PLATFORM_SOURCE_INVALID", "page", status);
          return { ok: true, body, status, responseOrigin: responseUrl.origin };
        } catch {
          return fail(
            controller.signal.aborted ? "PLATFORM_RESPONSE_TIMEOUT" : "PLATFORM_RESPONSE_READ_FAILED",
            controller.signal.aborted ? "timeout" : "read",
            status
          );
        } finally {
          clearTimeout(timer);
          controller.abort();
        }
      })();
      return { controller, result };
    },
    { href, item, timeout, detailEndpoint: douyinWorkDetailEndpoint }
  );
  const abort = () => {
    void request2.evaluate((value) => value.controller.abort()).catch(() => {
    });
  };
  runtime.signal.addEventListener("abort", abort, { once: true });
  try {
    runtime.signal.throwIfAborted();
    const result = await request2.evaluate((value) => value.result);
    runtime.signal.throwIfAborted();
    if (runtime.page.url() !== href)
      throw recordDetailSourceFailure(new Error("PLATFORM_SOURCE_INVALID"), "page", result.status);
    const parsed = result.ok ? parseDouyinWorkDetail(result.body, item) : result;
    const latest = await observedDouyinWorkDetail(runtime, item);
    runtime.signal.throwIfAborted();
    if (runtime.page.url() !== href)
      throw recordDetailSourceFailure(new Error("PLATFORM_SOURCE_INVALID"), "page", result.status);
    const retained = retainDouyinWorkDetail(latest, parsed);
    console.info(
      "PLATFORM_AI_DETAIL_DIAGNOSTIC",
      JSON.stringify({
        at: (/* @__PURE__ */ new Date()).toISOString(),
        platform: "douyin",
        source: "fallback",
        status: result.status,
        ...result.responseOrigin && douyinWorkDetailEndpoint.origins.includes(result.responseOrigin) ? { detail_response_origin: result.responseOrigin } : {},
        result: parsed.ok ? "confirmed" : parsed.reason,
        ...parsed.ok ? {
          title_length: parsed.title.length,
          description_length: parsed.description.length,
          topics_count: parsed.topics.length
        } : { code: parsed.code }
      })
    );
    if (retained && !retained.ok)
      throw recordDetailSourceFailure(
        new Error(retained.code),
        retained.reason,
        result.status,
        !result.ok ? result.responseOrigin : void 0
      );
    if (retained) return { ...combine(item, local, retained), source: "work-detail" };
    if (!result.ok && result.reason === "empty-body") return null;
    throw new Error(parsed.ok ? "PLATFORM_RESPONSE_READ_FAILED" : parsed.code);
  } finally {
    runtime.signal.removeEventListener("abort", abort);
    await request2.evaluate((value) => value.controller.abort()).catch(() => {
    });
    await request2.dispose().catch(() => {
    });
  }
}

// plugins/douyin-crawler/src/hosted-context.ts
function observeContext(input) {
  const counts = { active: 0, details: 0, descriptions: 0, lists: 0 };
  const fail = (code, reason) => ({ ok: false, code, counts, reason });
  if (location.href !== input.href) return fail("PLATFORM_SOURCE_INVALID", "url");
  const visible = (node) => {
    const rect = node.getBoundingClientRect();
    const style = getComputedStyle(node);
    return rect.width > 0 && rect.height > 0 && style.visibility !== "hidden" && style.display !== "none";
  };
  const active = Array.from(document.querySelectorAll('[data-e2e="feed-active-video"]')).filter(
    visible
  );
  const details = Array.from(
    document.querySelectorAll('[data-e2e="video-detail"], [data-e2e="note-detail"]')
  ).filter(visible);
  counts.active = active.length;
  counts.details = details.length;
  if (active.length > 1 || details.length > 1) return fail("PLATFORM_SELECTOR_AMBIGUOUS", "roots");
  if (active[0] && details[0] && !active[0].contains(details[0]) && !details[0].contains(active[0]))
    return fail("PLATFORM_SOURCE_INVALID", "relationship");
  const root = input.standalone ? details[0] ?? active[0] : active[0];
  if (!root) return fail("PLATFORM_SOURCE_INVALID", "roots");
  if (!active[0]) {
    const lists = Array.from(document.querySelectorAll('[data-e2e="comment-list"]')).filter(
      visible
    );
    counts.lists = lists.length;
    if (lists.length !== 1 || !root.contains(lists[0]))
      return fail("PLATFORM_SOURCE_INVALID", "comments");
  }
  const descriptions = input.readText ? Array.from(root.querySelectorAll('[data-e2e="video-desc"]')).filter(visible) : [];
  counts.descriptions = descriptions.length;
  if (descriptions.length > 1) return fail("PLATFORM_SELECTOR_AMBIGUOUS", "metadata");
  const descriptionNode = descriptions[0] ?? null;
  const description = descriptionNode instanceof HTMLElement ? descriptionNode.innerText.trim() : "";
  const topics = descriptionNode ? Array.from(descriptionNode.querySelectorAll('a[href*="/search/"]')).filter(visible).map((node) => node.textContent?.trim() ?? "").filter((text3) => text3.startsWith("#")) : [];
  if (description.length > 6e3 || topics.length > 50 || topics.some((topic) => topic.length > 200))
    return fail("AI_COMMENT_CONTEXT_CAPACITY_EXCEEDED", "capacity");
  if (input.previous && (!input.previous.ok || !input.previous.root.isConnected || input.previous.root.ownerDocument !== document || root !== input.previous.root || descriptionNode !== input.previous.descriptionNode || description !== input.previous.description || JSON.stringify(topics) !== JSON.stringify(input.previous.topics)))
    return fail("PLATFORM_SOURCE_INVALID", "snapshot");
  return { ok: true, counts, root, descriptionNode, description, topics };
}
async function readDouyinHostedContext(runtime, item, searchWork) {
  let stage = "identity";
  let layout = "unknown";
  let observation;
  let snapshot;
  try {
    await runtime.check();
    runtime.signal.throwIfAborted();
    const href = runtime.page.url();
    if (!douyinGuideWork(href, item)) throw new Error("PLATFORM_SOURCE_INVALID");
    const standalone = /^\/(?:video|note)\/\d+\/?$/.test(new URL(href).pathname);
    const readText = !searchWork?.title && !searchWork?.description;
    layout = standalone ? "standalone" : "modal";
    stage = "read";
    snapshot = await runtime.page.evaluateHandle(observeContext, {
      href,
      standalone,
      readText,
      previous: null
    });
    const initial = await snapshot.evaluate(
      (value) => value.ok ? {
        counts: value.counts,
        code: null,
        description: value.description,
        topics: value.topics
      } : { counts: value.counts, reason: value.reason, code: value.code }
    );
    observation = initial.code === null ? { counts: initial.counts } : { counts: initial.counts, reason: initial.reason };
    if (initial.code !== null) throw new Error(initial.code);
    stage = "detail";
    const detail = await readDouyinHostedDetail(runtime, href, item, {
      searchWork,
      description: initial.description,
      topics: initial.topics
    });
    stage = "recheck";
    await runtime.check();
    runtime.signal.throwIfAborted();
    if (runtime.page.url() !== href || !douyinGuideWork(runtime.page.url(), item))
      throw new Error("PLATFORM_SOURCE_INVALID");
    const current = await runtime.page.evaluate(observeContext, {
      href,
      standalone,
      readText,
      previous: snapshot
    });
    observation = current.ok ? { counts: current.counts } : { counts: current.counts, reason: current.reason };
    if (!current.ok) throw new Error(current.code);
    console.info(
      "PLATFORM_AI_CONTEXT_DIAGNOSTIC",
      JSON.stringify({
        at: (/* @__PURE__ */ new Date()).toISOString(),
        platform: "douyin",
        stage: detail === null ? "detail-unavailable" : "confirmed",
        layout,
        source: detail === null ? "empty-detail-body" : detail.source,
        ...observation
      })
    );
    if (detail === null) return { id: item, url: href, skipReason: "EMPTY_DETAIL_BODY" };
    return {
      id: item,
      url: href,
      title: detail.title,
      description: detail.description,
      topics: detail.topics,
      publishedAt: detail.publishedAt
    };
  } catch (error) {
    console.warn(
      "PLATFORM_AI_CONTEXT_DIAGNOSTIC",
      JSON.stringify({
        at: (/* @__PURE__ */ new Date()).toISOString(),
        platform: "douyin",
        stage,
        layout,
        ...observation,
        error: platformExecutionDiagnostic(error)
      })
    );
    throw error;
  } finally {
    await snapshot?.dispose().catch(() => {
    });
  }
}

// plugins/douyin-crawler/src/douyin-list-observation.ts
async function observeDouyinList(page, signal, remainingMs) {
  signal.throwIfAborted();
  if (remainingMs <= 4500) return { status: "skipped_budget" };
  try {
    return await boundedOperation(
      page.evaluate(() => {
        const count = (selector) => Math.min(1e4, document.querySelectorAll(selector).length);
        return {
          status: "observed",
          search_page: /^\/search(?:\/|$)/.test(location.pathname),
          document_complete: document.readyState === "complete",
          result_roots: count("#search-result-container"),
          layout_result_roots: [...document.querySelectorAll("#search-result-container")].filter(
            (element) => element.getClientRects().length > 0
          ).length,
          legacy_lists: count('#search-result-container ul[data-e2e="scroll-list"]'),
          legacy_cards: count('#search-result-container ul[data-e2e="scroll-list"] li'),
          result_lists: count("#search-result-container ul"),
          result_list_items: count("#search-result-container li"),
          waterfall_roots: count("#search-result-container #waterFallScrollContainer"),
          waterfall_cards: count(
            '#search-result-container #waterFallScrollContainer div[id^="waterfall_item_"]'
          ),
          page_waterfall_cards: count('div[id^="waterfall_item_"]'),
          result_work_links: count(
            '#search-result-container a[href*="/video/"], #search-result-container a[href*="/note/"], #search-result-container a[href*="modal_id="]'
          ),
          page_legacy_lists: count('ul[data-e2e="scroll-list"]'),
          page_work_links: count('a[href*="/video/"], a[href*="/note/"], a[href*="modal_id="]')
        };
      }),
      Math.max(1, Math.min(250, remainingMs - 4500)),
      "LIST_OBSERVATION_UNAVAILABLE",
      signal
    );
  } catch {
    signal.throwIfAborted();
    return { status: "unavailable" };
  }
}

// plugins/douyin-crawler/src/douyin-live-observation.ts
async function readDouyinLiveMessages(page, rows, textSelector) {
  return page.locator(rows ?? ".webcast-chatroom___item").evaluateAll((elements, textSelector2) => {
    const messages = [];
    let visibleRows = 0;
    for (const element of elements.slice(-200)) {
      if (!element.getClientRects().length || getComputedStyle(element).visibility === "hidden")
        continue;
      visibleRows++;
      const text3 = element.querySelector(textSelector2)?.textContent?.trim();
      if (!text3 || text3.length > 2e3) continue;
      const matches = /* @__PURE__ */ new Map();
      const seen = /* @__PURE__ */ new WeakSet();
      let nodes = 0;
      const walk = (value, depth) => {
        if (!value || typeof value !== "object" || depth > 8 || nodes++ >= 128 || seen.has(value))
          return;
        seen.add(value);
        if (Array.isArray(value)) {
          for (const child of value.slice(0, 16)) walk(child, depth + 1);
          return;
        }
        const record2 = value;
        const object6 = (v) => v && typeof v === "object" && !Array.isArray(v) ? v : {};
        if (record2.method === "WebcastChatMessage") {
          const payload = object6(record2.payload), user2 = object6(payload.user), common = object6(payload.common);
          const id2 = typeof record2.msg_id === "string" ? record2.msg_id : common.msg_id;
          if (typeof id2 === "string" && /^[A-Za-z0-9_-]{1,256}$/.test(id2) && typeof user2.sec_uid === "string" && /^[A-Za-z0-9_-]{1,256}$/.test(user2.sec_uid) && typeof user2.nickname === "string" && user2.nickname.trim() && user2.nickname.length <= 200 && typeof payload.content === "string" && payload.content.trim() === text3 && payload.content.length <= 2e3) {
            matches.set(`${id2}:${user2.sec_uid}`, {
              method: "WebcastChatMessage",
              msg_id: id2,
              payload: {
                content: payload.content,
                user: { sec_uid: user2.sec_uid, nickname: user2.nickname },
                common: {
                  msg_id: id2,
                  create_time: typeof common.create_time === "number" && Number.isSafeInteger(common.create_time) ? common.create_time : null
                }
              }
            });
          }
          return;
        }
        for (const field of ["children", "props", "message"]) walk(record2[field], depth + 1);
      };
      const own = element;
      for (const key of Object.keys(element)) {
        if (key.startsWith("__reactProps$")) walk(own[key], 0);
        if (key.startsWith("__reactFiber$")) {
          const fiber = own[key];
          walk(fiber?.memoizedProps, 0);
        }
      }
      if (matches.size === 1) messages.push([...matches.values()][0]);
    }
    return { rows: visibleRows, messages };
  }, textSelector ?? ".webcast-chatroom___content-with-emoji-text");
}

// plugins/douyin-crawler/src/douyin-peer-entry.ts
import { resolve4 } from "node:dns/promises";
import { request } from "node:https";
var invalid = () => new Error("PLATFORM_SOURCE_INVALID");
var identifier2 = /^[A-Za-z0-9_-]{1,256}$/;
var shareParameters = /* @__PURE__ */ new Set([
  "sec_uid",
  "did",
  "iid",
  "with_sec_did",
  "u_code",
  "_d",
  "share_app_id",
  "share_link_id",
  "share_author_id",
  "timestamp",
  "from",
  "from_aid",
  "from_ssr",
  "previous_page",
  "previous_page_id",
  "enter_from",
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "modal_id",
  "from_tab_name",
  "vid"
]);
function hasUnsafeUrlCharacters(value) {
  if (/[\s\\]/.test(value)) return true;
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code <= 31 || code === 127) return true;
  }
  return false;
}
function douyinPeerUrl(value) {
  const address = /^https:\/\/(v\.douyin\.com|www\.douyin\.com|www\.iesdouyin\.com)(\/[^?#]*)?(?:\?[^#]*)?$/.exec(
    value
  );
  if (value.length > 2048 || hasUnsafeUrlCharacters(value) || /%(?![A-Fa-f0-9]{2})/.test(value) || !address)
    throw invalid();
  const url = new URL(value);
  if (url.username || url.password || url.port || url.hash || url.pathname !== (address[2] ?? "/"))
    throw invalid();
  const keys = [...url.searchParams.keys()];
  if (new Set(keys).size !== keys.length || keys.some((key) => !shareParameters.has(key)))
    throw invalid();
  if (url.hostname === "v.douyin.com") {
    if (!/^\/[A-Za-z0-9_-]{1,128}\/?$/.test(url.pathname) || url.search) throw invalid();
    return { url, canonical: null };
  }
  const profile = url.hostname === "www.douyin.com" ? url.pathname.match(/^\/user\/([A-Za-z0-9_-]{1,256})\/?$/)?.[1] : url.pathname.match(/^\/share\/user\/([A-Za-z0-9_-]{1,256})\/?$/)?.[1];
  if (!profile || !identifier2.test(profile)) throw invalid();
  const queryProfile = url.searchParams.get("sec_uid");
  if (queryProfile !== null && queryProfile !== profile) throw invalid();
  const modal = url.searchParams.get("modal_id");
  if (modal !== null && (url.hostname !== "www.douyin.com" || !/^\d{1,32}$/.test(modal)))
    throw invalid();
  const video = url.searchParams.get("vid");
  if (video !== null && (url.hostname !== "www.douyin.com" || !/^\d{1,32}$/.test(video)))
    throw invalid();
  const fromTab = url.searchParams.get("from_tab_name");
  if (fromTab !== null && (url.hostname !== "www.douyin.com" || !/^[A-Za-z0-9_-]{1,128}$/.test(fromTab)))
    throw invalid();
  return { url, canonical: `https://www.douyin.com/user/${profile}` };
}
function douyinPeerEntry(value) {
  if (!value.trim() || value.length > 2048) throw invalid();
  const links = value.match(/https?:\/\/[^\s<>"'“”‘’]+/g) ?? [];
  if (links.length !== 1) throw invalid();
  return douyinPeerUrl(links[0].replace(/[.,!?;:，。！？；：、）)\]】}>]+$/, ""));
}
function publicAddress(address) {
  const parts = address.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255))
    return false;
  const [a, b, c] = parts;
  return !(a === 0 || a === 10 || a === 127 || a >= 224 || a === 100 && b >= 64 && b <= 127 || a === 169 && b === 254 || a === 172 && b >= 16 && b <= 31 || a === 192 && (b === 168 || b === 0 && (c === 0 || c === 2) || b === 88 && c === 99) || a === 198 && (b === 18 || b === 19 || b === 51 && c === 100) || a === 203 && b === 0 && c === 113);
}
async function redirectLocation(url, signal) {
  let addresses;
  try {
    addresses = await boundedOperation(resolve4(url.hostname), 3e3, "NETWORK_DNS_TIMEOUT", signal);
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof Error && error.message === "NETWORK_DNS_TIMEOUT") throw error;
    throw new Error("NETWORK_DNS_FAILURE", { cause: error });
  }
  signal.throwIfAborted();
  if (!addresses.length || addresses.some((address) => !publicAddress(address))) throw invalid();
  return new Promise((resolve, reject) => {
    const req = request(
      {
        protocol: "https:",
        hostname: addresses[0],
        servername: url.hostname,
        method: "GET",
        path: url.pathname + url.search,
        headers: { Host: url.hostname, Accept: "text/html" },
        agent: false,
        signal,
        maxHeaderSize: 16384
      },
      (response) => {
        const location2 = response.headers.location;
        response.destroy();
        if (![301, 302, 303, 307, 308].includes(response.statusCode ?? 0) || !location2 || location2.length > 2048)
          reject(invalid());
        else resolve(location2);
      }
    );
    req.once("error", reject);
    req.end();
  }).catch((error) => {
    signal.throwIfAborted();
    if (error instanceof Error && error.message === "PLATFORM_SOURCE_INVALID") throw error;
    throw new Error("NETWORK_REQUEST_FAILURE", { cause: error });
  });
}
async function resolveDouyinPeerEntry(value, runtime) {
  let current = douyinPeerEntry(value);
  if (current.canonical) return current.canonical;
  const budget = Math.floor(Math.min(1e4, runtime.remaining() - 2e3));
  if (budget <= 0) throw new Error("NETWORK_SHARE_TIMEOUT");
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), budget);
  const signal = AbortSignal.any([runtime.signal, timeout.signal]);
  const seen = /* @__PURE__ */ new Set();
  try {
    for (let hops = 0; hops < 5; hops++) {
      await boundedOperation(runtime.check(), budget, "NETWORK_SHARE_TIMEOUT", signal);
      signal.throwIfAborted();
      if (seen.has(current.url.href)) throw invalid();
      seen.add(current.url.href);
      const location2 = await redirectLocation(current.url, signal);
      signal.throwIfAborted();
      if (hasUnsafeUrlCharacters(location2)) throw invalid();
      current = douyinPeerUrl(
        location2.startsWith("https:") ? location2 : location2.startsWith("//") ? `https:${location2}` : new URL(location2, current.url).href
      );
      if (current.canonical) return current.canonical;
    }
    throw invalid();
  } catch (error) {
    runtime.signal.throwIfAborted();
    if (timeout.signal.aborted) throw new Error("NETWORK_SHARE_TIMEOUT", { cause: error });
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

// plugins/douyin-crawler/src/douyin-search-contract.ts
var douyinVideoSearchPath = "/aweme/v1/web/search/item/";
var object5 = (value) => value !== null && typeof value === "object" && !Array.isArray(value) ? value : {};
function douyinSearchQuery(request2) {
  const url = new URL(request2.url());
  const values = [...url.searchParams.getAll("keyword"), ...url.searchParams.getAll("query")];
  if (request2.method() === "POST") {
    try {
      const body = object5(request2.postDataJSON());
      if (body.keyword !== void 0) values.push(body.keyword);
      if (body.query !== void 0) values.push(body.query);
    } catch {
      return null;
    }
  } else if (request2.method() !== "GET") return null;
  return values.length === 1 && typeof values[0] === "string" && values[0].trim().length > 0 && values[0].length <= 2048 ? values[0] : null;
}
function searchFilterParameters(request2) {
  const url = new URL(request2.url());
  if (url.origin !== "https://www.douyin.com" || url.pathname !== douyinVideoSearchPath)
    return null;
  const parameters = [];
  for (const key of ["sort_type", "publish_time", "filter_selected"])
    if (url.searchParams.getAll(key).length > 1) return null;
  parameters.push(Object.fromEntries(url.searchParams));
  if (request2.method() === "POST") {
    try {
      parameters.push(object5(request2.postDataJSON()));
    } catch {
      return null;
    }
  } else if (request2.method() !== "GET") return null;
  const selected = [];
  for (const values of parameters) {
    selected.push(values);
    if (values.filter_selected !== void 0) {
      try {
        const filters = typeof values.filter_selected === "string" ? JSON.parse(values.filter_selected) : values.filter_selected;
        if (!filters || typeof filters !== "object" || Array.isArray(filters)) return null;
        selected.push(filters);
      } catch {
        return null;
      }
    }
  }
  return selected;
}
function searchFilterValues(selected, key) {
  return selected.map((row) => row[key]).filter((value) => value !== void 0);
}
function hasComprehensiveSort(selected) {
  return searchFilterValues(selected, "sort_type").every((value) => value === "0" || value === 0);
}
function comprehensiveDouyinSearch(request2) {
  const selected = searchFilterParameters(request2);
  return selected !== null && hasComprehensiveSort(selected);
}
function recentComprehensiveDouyinSearch(request2) {
  const selected = searchFilterParameters(request2);
  if (!selected || !hasComprehensiveSort(selected)) return false;
  const times = searchFilterValues(selected, "publish_time");
  return times.length > 0 && times.every((value) => value === "180" || value === 180);
}
function douyinSearchFilterObservation(request2) {
  const selected = searchFilterParameters(request2);
  const classify = (key) => {
    if (!selected) return "invalid";
    const values = searchFilterValues(selected, key);
    if (!values.length) return "missing";
    if (values.some(
      (value) => !(typeof value === "number" && Number.isSafeInteger(value) && value >= 0) && !(typeof value === "string" && /^(0|[1-9][0-9]*)$/.test(value))
    ))
      return "invalid";
    if (values.some((value) => String(value) !== String(values[0]))) return "conflicting";
    switch (String(values[0])) {
      case "0":
        return "0";
      case "1":
        return "1";
      case "2":
        return "2";
      case "7":
        return "7";
      case "180":
        return "180";
      default:
        return "other";
    }
  };
  return { search_sort_type: classify("sort_type"), search_publish_time: classify("publish_time") };
}
function successfulDouyinSearch(body) {
  const value = object5(body);
  if (value.status_code !== 0 || !Array.isArray(value.data)) return false;
  if (value.data.length === 0) return value.has_more === 0;
  return value.data.some((row) => {
    const id2 = object5(object5(row).aweme_info).aweme_id;
    return typeof id2 === "string" && /^\d{1,32}$/.test(id2);
  });
}
function successfulDouyinVideoSearch(body) {
  if (successfulDouyinSearch(body)) return true;
  const value = object5(body);
  if (value.status_code !== 0) return false;
  const data = object5(value.data);
  const rows = value.aweme_list ?? data.aweme_list;
  if (!Array.isArray(rows)) return false;
  if (rows.length === 0) return (value.has_more ?? data.has_more) === 0;
  return rows.some((row) => {
    const item = object5(row);
    const id2 = item.aweme_id ?? object5(item.aweme_info).aweme_id;
    return typeof id2 === "string" && /^\d{1,32}$/.test(id2);
  });
}

// plugins/douyin-crawler/src/douyin-search-submission.ts
var unconfirmed = () => new Error("PLATFORM_SEARCH_RESPONSE_UNCONFIRMED");
var routeOf = (path) => {
  if (path === douyinVideoSearchPath) return "item";
  if (path === "/aweme/v1/web/general/search/single/") return "general-single";
  if (path === "/aweme/v1/web/general/search/stream/") return "general-stream";
  if (path === "/aweme/v1/web/search/single/") return "search-single";
  if (["/aweme/v1/web/search/sug/", "/aweme/v1/web/search/suggest/"].includes(path))
    return "auxiliary";
  return "unknown";
};
var searchPath = (path) => path.startsWith("/aweme/v1/web/") && path.includes("/search/");
async function submitDouyinSearch(runtime, input, entry, activateResults) {
  const { page, signal } = runtime;
  const timeoutFor = (active) => (maximum) => {
    active.signal.throwIfAborted();
    const ms = Math.min(maximum, active.remaining());
    if (ms <= 0) throw unconfirmed();
    return ms;
  };
  const timeout = timeoutFor(runtime);
  const verifyQuery = async (active = runtime) => {
    const { signal: signal2 } = active;
    const timeout2 = timeoutFor(active);
    await boundedOperation(active.check(), timeout2(8e3), unconfirmed().message, signal2);
    signal2.throwIfAborted();
    if (new URL(page.url()).origin !== "https://www.douyin.com")
      throw new Error("PLATFORM_SEARCH_CONTEXT_MISMATCH");
    const budget = timeout2(3e3);
    if (await boundedOperation(input.count(), budget, unconfirmed().message, signal2) !== 1 || await boundedOperation(
      input.inputValue({ timeout: timeout2(3e3) }),
      budget,
      unconfirmed().message,
      signal2
    ) !== entry)
      throw new Error("PLATFORM_SEARCH_CONTEXT_MISMATCH");
  };
  signal.throwIfAborted();
  if (runtime.remaining() >= 2e4)
    await pauseCollectionInteraction(runtime, 2500, 3500, "\u5207\u6362\u89C6\u9891\u524D");
  activateResults?.();
  let current = await confirmDouyinVideoSearch(runtime, entry, async (active) => {
    const { signal: signal2 } = active;
    const timeout2 = timeoutFor(active);
    const submitBudget = timeout2(1e4);
    await boundedOperation(
      input.press("Enter", { timeout: submitBudget }),
      submitBudget,
      "PLATFORM_OPERATION_TIMEOUT",
      signal2
    );
    const tab = page.locator('span[data-key="video"]:visible').filter({ hasText: /^\s*视频\s*$/ });
    const tabBudget = timeout2(8e3);
    try {
      await boundedOperation(
        tab.first().waitFor({ state: "visible", timeout: tabBudget }),
        tabBudget,
        "PLATFORM_VIDEO_TAB_UNCONFIRMED",
        signal2
      );
    } catch (error) {
      await active.check();
      signal2.throwIfAborted();
      if (error instanceof Error && error.name === "TimeoutError")
        throw new Error("PLATFORM_VIDEO_TAB_UNCONFIRMED", { cause: error });
      throw error;
    }
    await verifyQuery(active);
    if (await boundedOperation(
      tab.count(),
      timeout2(3e3),
      "PLATFORM_VIDEO_TAB_UNCONFIRMED",
      signal2
    ) !== 1)
      throw new Error("PLATFORM_VIDEO_TAB_UNCONFIRMED");
    await tab.click({ timeout: timeout2(3e3) });
  });
  await verifyQuery();
  const toolbar = page.locator("#search-toolbar-container");
  const filters = toolbar.locator("span:visible").filter({ hasText: /^\s*筛选\s*$/ });
  const choose = async (label, acceptRequest) => {
    await boundedOperation(
      filters.hover({ timeout: timeout(3e3) }),
      timeout(4e3),
      unconfirmed().message,
      signal
    );
    const option = toolbar.locator("span:visible").filter({ hasText: label });
    await option.first().waitFor({ state: "visible", timeout: timeout(3e3) });
    if (await option.count() !== 1) throw unconfirmed();
    activateResults?.();
    const accepted = await confirmDouyinVideoSearch(
      runtime,
      entry,
      (active) => option.click({ timeout: timeoutFor(active)(3e3) }),
      acceptRequest
    );
    await verifyQuery();
    return accepted;
  };
  if (!comprehensiveDouyinSearch(current))
    current = await choose(/^\s*综合(?:排序)?\s*$/, comprehensiveDouyinSearch);
  if (!recentComprehensiveDouyinSearch(current))
    await choose(/^\s*半年内\s*$/, recentComprehensiveDouyinSearch);
}
async function confirmDouyinVideoSearch(runtime, entry, activate, acceptRequest) {
  const { page } = runtime;
  runtime.signal.throwIfAborted();
  const started = performance.now();
  const initialBudget = Math.min(17e3, runtime.remaining());
  if (initialBudget <= 0) throw unconfirmed();
  const deadline = started + initialBudget;
  const controller = new AbortController();
  const abort = () => controller.abort(runtime.signal.reason);
  runtime.signal.addEventListener("abort", abort, { once: true });
  if (runtime.signal.aborted) abort();
  const overallTimer = setTimeout(
    () => controller.abort(unconfirmed()),
    Math.max(1, deadline - performance.now())
  );
  const remaining = () => Math.max(1, Math.min(deadline - performance.now(), runtime.remaining()));
  let active = true;
  let accepting = true;
  let accepted = false;
  let acceptedRequest;
  let stage = "submit";
  const observed = /* @__PURE__ */ new WeakSet();
  const counts = /* @__PURE__ */ new Map();
  let requestCount = 0;
  const count = (route, reason) => {
    if (!active) return;
    const key = `${route}:${reason}`;
    const previous = counts.get(key);
    if (previous) previous.count = Math.min(1e4, previous.count + 1);
    else counts.set(key, { route, reason, count: 1 });
  };
  const emit = (value) => {
    try {
      runtime.observeSearch?.({
        ...value,
        elapsed_ms: Math.max(0, Math.round(performance.now() - started))
      });
    } catch {
    }
  };
  let resolveResponse;
  let rejectResponse;
  const confirmed = new Promise((resolve, reject) => {
    resolveResponse = resolve;
    rejectResponse = reject;
  });
  void confirmed.catch(() => {
  });
  const request2 = (value) => {
    if (!active) return;
    observed.add(value);
    const url = new URL(value.url());
    if (searchPath(url.pathname)) {
      requestCount++;
      count(routeOf(url.pathname), "request-observed");
    }
  };
  const inspect = async (response2) => {
    if (!active || !accepting || accepted || controller.signal.aborted || performance.now() >= deadline || runtime.remaining() <= 0)
      return;
    const url = new URL(response2.url());
    if (!searchPath(url.pathname)) return;
    const route = routeOf(url.pathname);
    const reject = (reason) => count(route, reason);
    if (url.pathname !== douyinVideoSearchPath) return reject("route-rejected");
    if (url.origin !== "https://www.douyin.com") return reject("origin-rejected");
    if (response2.status() !== 200) return reject("http-rejected");
    const value = response2.request();
    if (!observed.has(value)) return reject("request-unobserved");
    if (value.redirectedFrom()) return reject("redirect-rejected");
    if (response2.fromServiceWorker()) return reject("service-worker-rejected");
    if (!["fetch", "xhr"].includes(value.resourceType())) return reject("resource-rejected");
    try {
      if (value.frame() !== page.mainFrame()) return reject("frame-rejected");
    } catch {
      return reject("frame-rejected");
    }
    const query = douyinSearchQuery(value);
    if (query === null) return reject("query-invalid");
    if (query !== entry) return reject("query-mismatch");
    emit({
      search_stage: stage,
      search_route: route,
      search_reason: "filter-observation",
      count: 1,
      ...douyinSearchFilterObservation(value)
    });
    if (acceptRequest && !acceptRequest(value)) return reject("filter-mismatch");
    const body = await readRecoveryBody(response2, 2e6, Math.min(2e3, remaining()));
    if (!active || !accepting || accepted || controller.signal.aborted || performance.now() >= deadline || runtime.remaining() <= 0)
      return;
    if (body.result !== "json") {
      const reasons = {
        timeout: "body-timeout",
        "too-large": "body-too-large",
        empty: "body-empty",
        "read-failed": "body-read-failed",
        "non-json": "body-non-json"
      };
      return reject(reasons[body.result]);
    }
    if (!successfulDouyinVideoSearch(body.value)) return reject("body-contract-rejected");
    accepted = true;
    acceptedRequest = value;
    count(route, "accepted");
    resolveResponse();
  };
  const response = (value) => {
    void inspect(value).catch((error) => {
      if (active && accepting && !controller.signal.aborted) rejectResponse(error);
    });
  };
  page.on("request", request2);
  page.on("response", response);
  try {
    controller.signal.throwIfAborted();
    if (performance.now() >= deadline || runtime.remaining() <= 0) throw unconfirmed();
    await boundedOperation(
      activate({
        ...runtime,
        signal: controller.signal,
        remaining: () => Math.max(0, Math.min(deadline - performance.now(), runtime.remaining()))
      }),
      remaining(),
      "PLATFORM_OPERATION_TIMEOUT",
      controller.signal
    );
    controller.signal.throwIfAborted();
    if (performance.now() >= deadline || runtime.remaining() <= 0) throw unconfirmed();
    stage = "response";
    await boundedOperation(
      confirmed,
      Math.min(1e4, remaining()),
      "PLATFORM_SEARCH_RESPONSE_UNCONFIRMED",
      controller.signal
    );
    controller.signal.throwIfAborted();
    if (!acceptedRequest) throw unconfirmed();
    return acceptedRequest;
  } catch (error) {
    accepting = false;
    if (runtime.signal.aborted) count("none", "aborted");
    else if (controller.signal.aborted || error instanceof Error && ["PLATFORM_OPERATION_TIMEOUT", "PLATFORM_SEARCH_RESPONSE_UNCONFIRMED"].includes(
      error.message
    ) || error instanceof Error && error.name === "TimeoutError") {
      if (controller.signal.aborted) stage = "overall";
      count("none", "timeout");
      if (requestCount === 0) count("none", "no-request");
      const budget = Math.min(250, deadline - performance.now());
      let observation = { status: "skipped_budget" };
      if (budget > 0 && !controller.signal.aborted) {
        try {
          observation = await boundedOperation(
            observeDouyinList(page, controller.signal, runtime.remaining()),
            budget,
            "LIST_OBSERVATION_UNAVAILABLE",
            controller.signal
          );
        } catch {
          observation = { status: "unavailable" };
        }
      }
      emit({
        search_stage: stage,
        search_route: "none",
        search_reason: "dom-observation",
        count: 1,
        observation_status: observation.status,
        ...observation.status === "observed" ? {
          result_roots: observation.result_roots,
          layout_result_roots: observation.layout_result_roots,
          result_work_links: observation.result_work_links,
          waterfall_cards: observation.waterfall_cards,
          search_page: observation.search_page,
          document_complete: observation.document_complete
        } : {}
      });
    } else count("none", "failed");
    runtime.signal.throwIfAborted();
    throw error;
  } finally {
    active = false;
    clearTimeout(overallTimer);
    runtime.signal.removeEventListener("abort", abort);
    page.off("request", request2);
    page.off("response", response);
    controller.abort();
    for (const value of counts.values())
      emit({
        search_stage: stage,
        search_route: value.route,
        search_reason: value.reason,
        count: value.count
      });
  }
}

// plugins/douyin-crawler/src/search-freshness.ts
import { setTimeout as delay6 } from "node:timers/promises";
function observeRecentDouyinResults(runtime, entry) {
  const works = /* @__PURE__ */ new Map();
  const observed = /* @__PURE__ */ new WeakMap();
  let generation = 0;
  let active = true;
  const request2 = (value) => {
    if (active && generation > 0 && recentComprehensiveDouyinSearch(value) && douyinSearchQuery(value) === entry)
      observed.set(value, generation);
  };
  const inspect = async (response2) => {
    const value = response2.request();
    const revision = observed.get(value);
    if (!active || revision !== generation || !revision || response2.status() !== 200 || response2.url() !== value.url() || response2.fromServiceWorker() || value.redirectedFrom())
      return;
    if (!["xhr", "fetch"].includes(value.resourceType())) return;
    try {
      if (value.frame() !== runtime.page.mainFrame()) return;
    } catch {
      return;
    }
    const body = await readRecoveryBody(response2, 2e6, Math.min(2e3, runtime.remaining()));
    if (!active || revision !== generation || runtime.signal.aborted || body.result !== "json" || !successfulDouyinVideoSearch(body.value))
      return;
    const root = object(body.value), data = object(root.data);
    const rows = Array.isArray(root.data) ? root.data : root.aweme_list ?? data.aweme_list;
    if (!Array.isArray(rows)) return;
    for (const row of rows) {
      const item = object(row), work = object(item.aweme_info ?? item);
      if (typeof work.aweme_id !== "string" || !/^\d{1,32}$/.test(work.aweme_id)) continue;
      if (works.size >= 1e4 && !works.has(work.aweme_id)) continue;
      const id2 = work.aweme_id;
      const previous = works.get(id2);
      const publishedAt = published(work.create_time);
      if (previous === null || work.create_time != null && !publishedAt || previous?.publishedAt && publishedAt && previous.publishedAt !== publishedAt) {
        works.set(id2, null);
        continue;
      }
      works.set(id2, {
        id: id2,
        publishedAt: publishedAt ?? previous?.publishedAt ?? null,
        title: typeof work.item_title === "string" && work.item_title.trim().slice(0, 500) || previous?.title || "",
        description: typeof work.desc === "string" && work.desc.trim().slice(0, 2e3) || previous?.description || ""
      });
    }
  };
  const response = (value) => {
    void inspect(value).catch(() => {
    });
  };
  runtime.page.on("request", request2);
  runtime.page.on("response", response);
  return {
    activate: () => {
      generation++;
      works.clear();
    },
    selected: async (item) => {
      const deadline = performance.now() + Math.max(0, Math.min(3e3, runtime.remaining() - 1e3));
      while (active && !works.has(item) && performance.now() < deadline) {
        runtime.signal.throwIfAborted();
        await delay6(100, void 0, { signal: runtime.signal });
      }
      const work = works.get(item);
      return work === null ? { id: item, publishedAt: null, title: "", description: "" } : work;
    },
    dispose: () => {
      active = false;
      works.clear();
      runtime.page.off("request", request2);
      runtime.page.off("response", response);
    }
  };
}

// plugins/douyin-crawler/src/media-retention.ts
import { setTimeout as delay7 } from "node:timers/promises";
function retainMedia(input) {
  let root;
  let failure = null;
  let released = false;
  let pauses = 0;
  let ended = 0;
  let mediaCount = 0;
  const visible = (node) => {
    const rect = node.getBoundingClientRect();
    const style = getComputedStyle(node);
    return rect.width > 0 && rect.height > 0 && style.visibility !== "hidden" && style.display !== "none";
  };
  const matches = () => {
    const url = new URL(location.href);
    const original = new URL(input.href);
    const modal = url.searchParams.getAll("modal_id");
    return !url.username && !url.password && url.origin === original.origin && url.pathname === original.pathname && modal.length <= 1 && (!modal.length || modal[0] === input.item) && (input.standalone || modal[0] === input.item);
  };
  const observeRoot = () => {
    if (!matches()) {
      failure = "PLATFORM_SOURCE_INVALID";
      return void 0;
    }
    const active = [...document.querySelectorAll('[data-e2e="feed-active-video"]')].filter(visible);
    const details = [
      ...document.querySelectorAll('[data-e2e="video-detail"], [data-e2e="note-detail"]')
    ].filter(visible);
    if (active.length > 1 || details.length > 1) {
      failure = "PLATFORM_SELECTOR_AMBIGUOUS";
      return void 0;
    }
    if (active[0] && details[0] && !active[0].contains(details[0]) && !details[0].contains(active[0])) {
      failure = "PLATFORM_SOURCE_INVALID";
      return void 0;
    }
    if (root?.isConnected && (root === active[0] || root === details[0])) return root;
    return active[0] ?? details[0];
  };
  const pause = (media) => {
    if (!matches() || !root?.isConnected || !root.contains(media)) return;
    if (media.ended) ended++;
    if (!media.paused) {
      media.pause();
      pauses++;
    }
  };
  const observer = new MutationObserver((changes) => {
    if (released || failure) return;
    if (changes.some(
      (change) => [...change.addedNodes].some(
        (node) => node instanceof Element && (node.matches("video, audio") || node.querySelector("video, audio"))
      )
    ))
      refresh();
  });
  const refresh = () => {
    if (released || failure) return false;
    const current = observeRoot();
    if (!current) return false;
    if (root && current !== root) {
      failure = "PLATFORM_SOURCE_INVALID";
      return false;
    }
    if (!root) {
      root = current;
      observer.observe(root, { childList: true, subtree: true });
    }
    const media = [...root.querySelectorAll("video, audio")].filter(
      (node) => node instanceof HTMLMediaElement
    );
    mediaCount = media.length;
    for (const node of media) pause(node);
    return true;
  };
  const playing = (event) => {
    if (released || failure || !(event.target instanceof HTMLMediaElement)) return;
    if (!root?.contains(event.target)) return;
    if (refresh()) pause(event.target);
  };
  const dispose = () => {
    if (released) return;
    released = true;
    observer.disconnect();
    document.removeEventListener("play", playing, true);
    document.removeEventListener("playing", playing, true);
    window.removeEventListener("pagehide", dispose);
    root = void 0;
  };
  document.addEventListener("play", playing, true);
  document.addEventListener("playing", playing, true);
  window.addEventListener("pagehide", dispose, { once: true });
  refresh();
  const snapshot = () => ({ failure, released, media_count: mediaCount, pauses, ended });
  return {
    inspect() {
      const ready = refresh();
      return { ready, ...snapshot() };
    },
    dispose() {
      dispose();
      return snapshot();
    }
  };
}
async function retainDouyinItem(runtime, item) {
  const { page, signal } = runtime;
  signal.throwIfAborted();
  const href = page.url();
  if (!douyinGuideWork(href, item)) throw new Error("PLATFORM_SOURCE_INVALID");
  const installation = page.evaluateHandle(retainMedia, {
    href,
    item,
    standalone: /^\/(?:video|note)\/\d+\/?$/.test(new URL(href).pathname)
  });
  const cleanup = async (handle2) => {
    const pending = handle2.evaluate((guard) => guard.dispose()).then((state) => {
      console.info(
        "PLATFORM_COLLECTION_MEDIA_DIAGNOSTIC",
        JSON.stringify({
          at: (/* @__PURE__ */ new Date()).toISOString(),
          phase: "released",
          ...state
        })
      );
    }).catch(() => {
    }).then(() => handle2.dispose().catch(() => {
    }));
    await boundedOperation(pending, 1e3, "PLATFORM_SOURCE_INVALID").catch(() => {
    });
  };
  const budget = () => Math.max(1, Math.min(2e3, runtime.remaining()));
  const handle = await boundedOperation(
    installation,
    budget(),
    "PLATFORM_SOURCE_INVALID",
    signal
  ).catch((error) => {
    void installation.then(cleanup).catch(() => {
    });
    signal.throwIfAborted();
    if (error instanceof Error && error.message === "PLATFORM_SELECTOR_AMBIGUOUS") throw error;
    throw new Error("PLATFORM_SOURCE_INVALID");
  });
  let disposed = false;
  const dispose = async () => {
    if (disposed) return;
    disposed = true;
    await cleanup(handle);
  };
  const inspect = async () => {
    try {
      return await boundedOperation(
        handle.evaluate((guard) => guard.inspect()),
        budget(),
        "PLATFORM_SOURCE_INVALID",
        signal
      );
    } catch {
      signal.throwIfAborted();
      throw new Error("PLATFORM_SOURCE_INVALID");
    }
  };
  const check = async () => {
    signal.throwIfAborted();
    if (!douyinGuideWork(page.url(), item)) throw new Error("PLATFORM_SOURCE_INVALID");
    const state = await inspect();
    signal.throwIfAborted();
    if (state.failure) throw new Error(state.failure);
    if (disposed || state.released || !state.ready) throw new Error("PLATFORM_SOURCE_INVALID");
  };
  try {
    const deadline = performance.now() + Math.max(1, Math.min(2e3, runtime.remaining()));
    for (; ; ) {
      signal.throwIfAborted();
      const state = await inspect();
      if (!douyinGuideWork(page.url(), item) || state.released)
        throw new Error("PLATFORM_SOURCE_INVALID");
      if (state.failure) throw new Error(state.failure);
      if (state.ready) {
        signal.throwIfAborted();
        console.info(
          "PLATFORM_COLLECTION_MEDIA_DIAGNOSTIC",
          JSON.stringify({
            at: (/* @__PURE__ */ new Date()).toISOString(),
            phase: "retained",
            ...state
          })
        );
        return { check, dispose };
      }
      if (performance.now() >= deadline) throw new Error("PLATFORM_SOURCE_INVALID");
      await delay7(100, void 0, { signal });
    }
  } catch (error) {
    await dispose();
    throw error;
  }
}

// plugins/douyin-crawler/src/empty-comments.ts
var douyinCommentButton = '[data-e2e="feed-comment-icon"], [data-e2e="comment-icon"]';
var douyinCommentRows = '[data-e2e="comment-item"], [data-e2e="comment-reply-item"]';
async function standaloneEmptyCommentPanel(page, href, item) {
  if (new URL(href).pathname.match(/^\/(?:video|note)\/(\d+)\/?$/)?.[1] !== item) return false;
  const listSelector = '[data-e2e="comment-list"]';
  const list = page.locator(listSelector).filter({ visible: true });
  const detail = page.locator('[data-e2e="video-detail"], [data-e2e="note-detail"]').filter({ visible: true });
  if (await list.count() !== 1 || await detail.count() !== 1) return false;
  const ownedList = detail.locator(listSelector).filter({ visible: true });
  const heading = detail.getByText(/^全部评论(?:\s*[（(]\s*0\s*[）)])?$/).filter({ visible: true });
  if (await ownedList.count() !== 1 || await heading.count() !== 1) return false;
  const section = detail.locator('[data-scroll="comment"]').filter({ visible: true, has: list });
  const scope = await section.count() === 1 ? section : ownedList;
  return await scope.getByText("\u6682\u65E0\u8BC4\u8BBA", { exact: true }).filter({ visible: true }).count() === 1;
}
function douyinCommentTabs(page) {
  return page.locator('div:has(> div:text-is("\u76F8\u5173\u63A8\u8350")) > div').filter({ hasText: /^评论\s*[（(]\s*\d+\s*[）)]$/, visible: true });
}
function douyinCommentTabSelected(tab, requireZero = false) {
  return tab.evaluateAll((nodes, zero) => {
    if (nodes.length > 1) throw new Error("PLATFORM_SELECTOR_AMBIGUOUS");
    const node = nodes[0];
    return !!node && node.matches('[aria-selected="true"], .gIG1U3fs') && (!zero || /^评论\s*[（(]\s*0\s*[）)]$/.test(node.textContent?.trim() ?? ""));
  }, requireZero);
}
function douyinEmptyResponseCompatible(url, envelope, data) {
  const cursor = url.searchParams.getAll("cursor");
  const fields = [envelope, data];
  return url.pathname === "/aweme/v1/web/comment/list/" && cursor.length === 1 && cursor[0] === "0" && fields.every(
    (value) => (value.status_code === void 0 || value.status_code === 0) && (value.code === void 0 || value.code === 0) && (value.success === void 0 || value.success === true) && (value.comments == null || Array.isArray(value.comments) && value.comments.length === 0) && (value.total === void 0 || value.total === 0) && (value.has_more === void 0 || value.has_more === 0 || value.has_more === false)
  ) && // A successful JSON shell can coincide with a tab's initial zero placeholder.
  fields.some(
    (value) => value.comments === null || Array.isArray(value.comments) || value.total === 0 || value.has_more === 0 || value.has_more === false
  );
}
async function douyinEmptyCommentPanel(runtime, item) {
  const { page, signal } = runtime;
  signal.throwIfAborted();
  const href = page.url();
  if (!douyinGuideWork(href, item)) return false;
  const active = page.locator('[data-e2e="feed-active-video"]').filter({ visible: true });
  const players = await active.count();
  if (players > 1) return false;
  const entry = active.locator(douyinCommentButton).filter({ visible: true });
  const first = entry.getByText("\u62A2\u9996\u8BC4", { exact: true }).filter({ visible: true });
  const header = page.getByText(/^全部评论\s*[（(]\s*0\s*[）)]$/).filter({ visible: true });
  const feedEmpty = players === 1 && await entry.count() === 1 && await first.count() === 1 && await header.count() === 1;
  const tabs = douyinCommentTabs(page);
  const tabEmpty = !feedEmpty && await tabs.count() === 1 && await douyinCommentTabSelected(tabs, true);
  const detailEmpty = !feedEmpty && !tabEmpty && await standaloneEmptyCommentPanel(page, href, item);
  const noContradiction = (feedEmpty || tabEmpty || detailEmpty) && await page.getByText(/^全部评论\s*[（(]\s*[1-9]\d*\s*[）)]$/).filter({ visible: true }).count() === 0 && await page.locator(douyinCommentRows).filter({ visible: true }).count() === 0;
  signal.throwIfAborted();
  return noContradiction && page.url() === href;
}

// plugins/douyin-crawler/src/douyin.ts
import { setTimeout as delay8 } from "node:timers/promises";
function recordActionTimeout(action, confirmed, error) {
  console.warn(
    "PLATFORM_COLLECTION_ACTION_DIAGNOSTIC",
    JSON.stringify({
      at: (/* @__PURE__ */ new Date()).toISOString(),
      platform: "douyin",
      action,
      target_confirmed: confirmed,
      error: platformExecutionDiagnostic(error)
    })
  );
}
function user(value) {
  const u = object(value), subject = identifier(u.sec_uid);
  return {
    subject,
    name: string(u.nickname),
    profile: `https://www.douyin.com/user/${subject}`,
    subjectKind: "sec_uid",
    ...identifier(u.uid) ? { uid: identifier(u.uid) } : {},
    ...string(object(u.avatar_thumb).url_list && object(u.avatar_thumb).url_list[0]) ? { avatar: string(object(u.avatar_thumb).url_list[0]) } : {},
    ...string(u.signature) ? { bio: string(u.signature).slice(0, 1e3) } : {}
  };
}
function parseDouyinComments(body, item) {
  const b = object(body), rows = b.comments ?? object(b.data).comments;
  if (!Array.isArray(rows)) return [];
  return bounded(
    rows.flatMap((value) => {
      const c = object(value), u = user(c.user), itemId = identifier(c.aweme_id) || item;
      if (!u.subject || itemId !== item) return [];
      return [
        {
          ...u,
          id: identifier(c.cid),
          item: itemId,
          text: string(c.text),
          parent: identifier(c.reply_id) && c.reply_id !== "0" ? identifier(c.reply_id) : null,
          root: identifier(c.reply_to_reply_id, c.root_comment_id) && string(c.reply_to_reply_id, c.root_comment_id) !== "0" ? identifier(c.reply_to_reply_id, c.root_comment_id) : null,
          published: published(c.create_time)
        }
      ];
    })
  );
}
function parseDouyinLive(body, room) {
  const b = object(body);
  if (b.method !== "WebcastChatMessage") return [];
  const p = object(b.payload), u = user(p.user), message = identifier(b.msg_id, object(p.common).msg_id);
  if (!message || !u.subject) return [];
  return bounded([
    {
      ...u,
      id: message,
      item: room,
      text: string(p.content),
      parent: null,
      root: null,
      published: published(object(p.common).create_time)
    }
  ]);
}
var base = {
  observeItem: observeDouyinWorkDetail,
  retainItem: retainDouyinItem,
  platform: "douyin",
  subjectKind: "sec_uid",
  commentList: (envelope, data) => envelope.comments ?? data.comments,
  emptyCommentPanel: {
    compatibleResponse: douyinEmptyResponseCompatible,
    visible: douyinEmptyCommentPanel
  },
  commentPagination: { endpoint: "/aweme/v1/web/comment/list/", scroll: scrollDouyinComments },
  hostedComments: {
    ...hostedComments({
      endpoint: "/aweme/v1/web/comment/list/",
      cursor: "cursor",
      first: "0",
      scope: '[data-e2e="feed-active-video"]',
      title: "",
      description: '[data-e2e="video-desc"]',
      topics: '[data-e2e="video-desc"] a[href*="/search/"]',
      topicPrefix: "#",
      list: '[data-e2e="comment-list"]',
      scroll: scrollDouyinComments,
      item: (value) => {
        const u = new URL(value);
        return u.searchParams.get("modal_id") ?? u.pathname.match(/^\/(?:video|note)\/(\d+)/)?.[1] ?? null;
      }
    }),
    context: readDouyinHostedContext
  },
  itemStageBudgetMs: 2e4,
  requiresPrivateMessageAdapter: true,
  search: 'input[data-e2e="searchbar-input"]',
  searchEndpoint: "/aweme/v1/web/search/item/",
  commentButton: douyinCommentButton,
  async openComments(runtime, item) {
    const { page, signal } = runtime;
    await dismissDouyinGuide(runtime, item);
    const deadline = performance.now() + Math.max(0, Math.min(8e3, runtime.remaining() - 4500));
    let observation;
    let scope;
    do {
      signal.throwIfAborted();
      await runtime.check();
      if (!permittedPlatformUrl("douyin", page.url()) || base.item(page.url()) !== item)
        throw new Error("PLATFORM_SOURCE_INVALID");
      const active = page.locator('[data-e2e="feed-active-video"]').filter({ visible: true });
      const count = await active.count();
      scope = count === 1 ? "active-player" : count > 1 ? "ambiguous" : "page";
      const root = count === 1 ? active : page;
      const lists = page.locator('[data-e2e="comment-list"]').filter({ visible: true });
      const candidates = root.locator(runtime.release?.selectors.commentButton ?? base.commentButton).filter({ visible: true });
      const buttons = runtime.release ? candidates.and(root.locator('[data-e2e="feed-comment-icon"], [data-e2e="comment-icon"], [aria-label="\u8BC4\u8BBA"]')) : candidates;
      const tabs = douyinCommentTabs(page);
      observation = {
        active_players: count,
        buttons: await buttons.count(),
        lists: await lists.count(),
        tabs: await tabs.count()
      };
      if (scope === "ambiguous" || observation.lists > 1) {
        runtime.observeComments?.({ phase: "panel-unavailable", scope, ...observation });
        throw new Error("PLATFORM_SELECTOR_AMBIGUOUS");
      }
      if (observation.lists === 1 || await douyinEmptyCommentPanel(runtime, item)) {
        runtime.observeComments?.({ phase: "panel-ready", scope, ...observation });
        return false;
      }
      if (observation.buttons > 1) throw new Error("PLATFORM_SELECTOR_AMBIGUOUS");
      const useTab = observation.buttons === 0 && douyinGuideWork(page.url(), item);
      observation.entry = useTab ? "tab" : "icon";
      if (useTab) scope = "page";
      const entry = useTab ? tabs : buttons;
      const entries = await entry.count();
      if (entries > 1) throw new Error("PLATFORM_SELECTOR_AMBIGUOUS");
      if (observation.lists === 0 && entries === 1 && runtime.remaining() > 4500) {
        const tabSelected = () => douyinCommentTabSelected(entry);
        if (useTab && await tabSelected()) break;
        try {
          await entry.click({
            trial: true,
            timeout: Math.max(1, Math.min(700, runtime.remaining() - 4500))
          });
        } catch (error) {
          if (!(error instanceof Error) || error.name !== "TimeoutError") throw error;
          await dismissDouyinGuide(runtime, item);
        }
        await runtime.check();
        if (!permittedPlatformUrl("douyin", page.url()) || base.item(page.url()) !== item)
          throw new Error("PLATFORM_SOURCE_INVALID");
        const currentLists = await lists.count();
        if (await active.count() > 1 || currentLists > 1)
          throw new Error("PLATFORM_SELECTOR_AMBIGUOUS");
        if (currentLists === 1 || await douyinEmptyCommentPanel(runtime, item)) {
          runtime.observeComments?.({
            phase: "panel-ready",
            scope,
            ...observation,
            lists: currentLists
          });
          return false;
        }
        const currentEntries = await entry.count();
        if (currentEntries > 1) throw new Error("PLATFORM_SELECTOR_AMBIGUOUS");
        if (currentEntries === 0 || useTab && await buttons.count() !== 0) {
          await delay8(100, void 0, { signal });
          continue;
        }
        if (useTab && !douyinGuideWork(page.url(), item))
          throw new Error("PLATFORM_SOURCE_INVALID");
        if (useTab && await tabSelected()) break;
        signal.throwIfAborted();
        try {
          await entry.click({ timeout: Math.max(1, Math.min(1500, runtime.remaining() - 4500)) });
        } catch (error) {
          if (!(error instanceof Error) || error.name !== "TimeoutError") throw error;
          await runtime.check();
          signal.throwIfAborted();
          const current = page.locator('[data-e2e="feed-active-video"]').filter({ visible: true });
          const confirmed = runtime.remaining() > 4500 && permittedPlatformUrl("douyin", page.url()) && base.item(page.url()) === item && (!useTab || douyinGuideWork(page.url(), item)) && await current.count() <= 1 && (await lists.count() === 1 || await douyinEmptyCommentPanel(runtime, item));
          recordActionTimeout("comments-open", confirmed, error);
          if (!confirmed) throw error;
        }
        runtime.observeComments?.({ phase: "panel-clicked", scope, ...observation });
        return true;
      }
      if (performance.now() >= deadline || runtime.remaining() <= 4500) break;
      await delay8(Math.min(100, Math.max(1, deadline - performance.now())), void 0, { signal });
    } while (performance.now() < deadline);
    runtime.observeComments?.({ phase: "panel-unavailable", scope, ...observation });
    return false;
  },
  comments: ["/aweme/v1/web/comment/list/", "/aweme/v1/web/comment/list/reply/"],
  item: (value) => {
    const u = new URL(value);
    return identifier(u.pathname.match(/^\/(?:video|note)\/(\d+)/)?.[1], u.searchParams.get("modal_id"));
  },
  canonicalItem: (item) => `https://www.douyin.com/video/${item}`,
  async openItem(runtime, url, item) {
    runtime.signal.throwIfAborted();
    const previous = runtime.page.url();
    let navigationTimeout;
    try {
      await runtime.page.goto(url, { waitUntil: "domcontentloaded", timeout: 8e3 });
    } catch (error) {
      if (!(error instanceof Error) || error.name !== "TimeoutError") throw error;
      navigationTimeout = error;
    }
    await runtime.check();
    runtime.signal.throwIfAborted();
    if (navigationTimeout) {
      const confirmed = runtime.remaining() > 2e3 && !runtime.page.isClosed() && base.item(previous) !== item && permittedPlatformUrl("douyin", runtime.page.url()) && base.item(runtime.page.url()) === item;
      recordActionTimeout("item-open", confirmed, navigationTimeout);
      if (!confirmed) throw navigationTimeout;
    }
    if (!permittedPlatformUrl("douyin", runtime.page.url()) || base.item(runtime.page.url()) !== item)
      throw new Error("PLATFORM_SOURCE_INVALID");
    await dismissDouyinGuide(runtime, item, 800);
    return async () => {
      runtime.signal.throwIfAborted();
      const opened = runtime.page.url();
      let restoreTimeout;
      try {
        await runtime.page.goto(previous, { waitUntil: "domcontentloaded", timeout: 8e3 });
      } catch (error) {
        if (!(error instanceof Error) || error.name !== "TimeoutError") throw error;
        restoreTimeout = error;
      }
      await runtime.check();
      runtime.signal.throwIfAborted();
      const restored = permittedPlatformUrl("douyin", runtime.page.url()) && runtime.page.url() === previous;
      if (restoreTimeout) {
        const confirmed = runtime.remaining() > 2e3 && !runtime.page.isClosed() && opened !== previous && restored;
        recordActionTimeout("item-restore", confirmed, restoreTimeout);
        if (!confirmed) throw restoreTimeout;
      }
      if (!restored) throw new Error("PLATFORM_SOURCE_INVALID");
    };
  },
  parse: parseDouyinComments,
  liveRows: '[data-e2e="chat-message"][data-message-id], [data-msg-id]',
  liveText: '[data-e2e="chat-message-text"], .webcast-chatroom___content-with-emoji-text',
  liveUser: 'a[href*="/user/"]',
  liveIdAttributes: ["data-message-id", "data-msg-id"],
  liveEndpoints: ["/webcast/im/fetch/"],
  parseLive: parseDouyinLive,
  room: (value) => {
    const u = new URL(value);
    return u.hostname === "live.douyin.com" ? identifier(u.pathname.split("/").filter(Boolean)[0]) : null;
  },
  replyRow: douyinCommentRows,
  replyList: '[data-e2e="comment-list"]',
  resolveReplyControl: douyinReplyControl,
  replyControl: '[data-e2e="comment-reply"], [data-e2e="comment-reply-btn"]',
  replyInput: '[data-e2e="comment-input"] [contenteditable="true"], [data-e2e="comment-input"][contenteditable="true"], #merge-all-comment-container .comment-input-container [contenteditable="true"], .comment-input-inner-container .richtext-container .public-DraftEditor-content[role="combobox"][contenteditable="true"]',
  // The reference flow submits the focused reply editor with one Enter keypress.
  replySend: "",
  publishEndpoint: "/aweme/v1/web/comment/publish/",
  dmButton: 'div#user_detail_element button:has-text("\u79C1\u4FE1")',
  dmInput: 'div[data-e2e="msg-input"] [contenteditable="true"]',
  dmSend: "",
  dmEndpoint: "/v1/message/send",
  profileId: (value) => {
    const u = new URL(value);
    return u.origin === "https://www.douyin.com" ? identifier(u.pathname.match(/^\/user\/([^/]+)$/)?.[1]) : null;
  },
  accepted: (body, kind) => {
    const b = object(body);
    return kind === "comment" && b.status_code === 0 ? identifier(object(b.comment).cid) || null : null;
  }
};
var douyinKeyword = {
  observeList: observeDouyinList,
  observeCommentWait: true,
  submitSearch: submitDouyinSearch,
  observeSearchResults: observeRecentDouyinResults,
  ...base,
  id: "douyin.keyword",
  mode: "keyword",
  // Hidden layouts from another search tab must never be consumed.
  cards: '#search-result-container :is(a[href*="/video/"], a[href*="/note/"], a[href*="modal_id="], #waterFallScrollContainer div[id^="waterfall_item_"]):visible',
  async cardSource(card) {
    const waterfall = await card.getAttribute("id");
    if (waterfall?.startsWith("waterfall_item_")) {
      const item = waterfall.match(/^waterfall_item_(\d{1,32})$/)?.[1];
      return item ? base.canonicalItem(item) : null;
    }
    const links = await card.evaluate(
      (element) => (element.matches("a[href]") ? [element] : [...element.querySelectorAll("a[href]")]).map(
        (anchor) => anchor.href
      )
    );
    return links.find((url) => permittedPlatformUrl("douyin", url) && base.item(url)) ?? null;
  },
  async openItem(runtime, _url, item, card) {
    const { page } = runtime;
    const previous = page.url();
    const input = page.locator(runtime.release?.selectors.search ?? base.search);
    const query = await input.inputValue({ timeout: 2e3 });
    await runtime.check();
    runtime.signal.throwIfAborted();
    try {
      const waterfall = page.locator(
        `#search-result-container #waterFallScrollContainer [id="waterfall_item_${item}"]:visible`
      );
      const row = card.locator('xpath=ancestor::li[ancestor::*[@id="search-result-container"]][1]');
      const waterfallCount = await waterfall.count();
      if (waterfallCount > 1) throw new Error("PLATFORM_SELECTOR_AMBIGUOUS");
      const target = waterfallCount === 1 ? waterfall : await row.count() === 1 ? row : card;
      runtime.signal.throwIfAborted();
      await target.click({ timeout: Math.max(1, Math.min(4e3, runtime.remaining() - 2e3)) });
    } catch (error) {
      if (!(error instanceof Error) || error.name !== "TimeoutError") throw error;
      await runtime.check();
      runtime.signal.throwIfAborted();
      const confirmed = runtime.remaining() > 2e3 && base.item(previous) !== item && permittedPlatformUrl("douyin", page.url()) && base.item(page.url()) === item;
      recordActionTimeout("item-open", confirmed, error);
      if (!confirmed) throw new Error("PLATFORM_ITEM_OPEN_TIMEOUT", { cause: error });
    }
    try {
      await page.waitForURL(
        (opened) => permittedPlatformUrl("douyin", opened.href) && base.item(opened.href) === item,
        // Opening the viewer updates history in the same document. The comment
        // panel has its own readiness check; a new document load isn't required.
        { waitUntil: "commit", timeout: Math.max(1, Math.min(1e4, runtime.remaining() - 2e3)) }
      );
    } catch (error) {
      if (!(error instanceof Error) || error.name !== "TimeoutError") throw error;
      await runtime.check();
      runtime.signal.throwIfAborted();
      recordActionTimeout("item-open", false, error);
      throw new Error("PLATFORM_ITEM_OPEN_TIMEOUT", { cause: error });
    }
    await runtime.check();
    await dismissDouyinGuide(runtime, item, 800);
    return async () => {
      await runtime.check();
      runtime.signal.throwIfAborted();
      await page.keyboard.press("Escape");
      try {
        await page.waitForURL(previous, {
          waitUntil: "commit",
          timeout: Math.max(1, Math.min(1e4, runtime.remaining() - 2e3))
        });
        await input.waitFor({ state: "visible", timeout: 2e3 });
        await page.locator("#search-result-container:visible").first().waitFor({
          state: "visible",
          timeout: 2e3
        });
      } catch (error) {
        if (!(error instanceof Error) || error.name !== "TimeoutError") throw error;
        await runtime.check();
        runtime.signal.throwIfAborted();
        recordActionTimeout("item-restore", false, error);
        throw new Error("PLATFORM_ITEM_RESTORE_TIMEOUT", { cause: error });
      }
      await runtime.check();
      runtime.signal.throwIfAborted();
      if (!permittedPlatformUrl("douyin", page.url())) throw new Error("PLATFORM_SOURCE_INVALID");
      const results = page.locator("#search-result-container:visible");
      if (page.url() !== previous || await input.count() !== 1 || await input.inputValue({ timeout: 2e3 }) !== query || await results.count() !== 1)
        throw new Error("PLATFORM_SEARCH_CONTEXT_MISMATCH");
    };
  }
};
var douyinPeer = {
  resolveEntry: resolveDouyinPeerEntry,
  validatePeerEntry: douyinPeerEntry,
  ...base,
  id: "douyin.peer",
  mode: "peer",
  observePeerWorks: observeDouyinProfileWorks,
  observeCommentWait: true,
  cards: '[data-e2e="user-post-list"] li'
};
var douyinLive = {
  renderedLive: readDouyinLiveMessages,
  normalizeLiveEntry: (url) => {
    if (url.hostname === "live.douyin.com")
      for (const key of ["enter_from_merge", "enter_method", "action_type", "from"])
        url.searchParams.delete(key);
  },
  ...base,
  id: "douyin.live",
  mode: "live",
  cards: ""
};

// douyin.keyword.ts
async function douyin_keyword(host) {
  return collect(host, douyinKeyword, { "op": "start", "scriptVersion": 3, "scripts": { "flow": { "mode": "keyword", "steps": [{ "op": "account.verify", "timeoutMs": 3e5 }, { "op": "wait.visible", "selector": "search", "timeoutMs": 6e3 }, { "op": "search.submit", "timeoutMs": 3e4 }, { "op": "works.list", "timeoutMs": 3e4 }, { "op": "work.open", "timeoutMs": 3e4 }, { "op": "comments.read", "timeoutMs": 3e4 }, { "op": "filter.local", "timeoutMs": 3e4 }, { "op": "lead.save", "timeoutMs": 3e4 }] }, "selectors": { "search": 'input[data-e2e="searchbar-input"]', "cards": '#search-result-container :is(a[href*="/video/"], a[href*="/note/"], a[href*="modal_id="], #waterFallScrollContainer div[id^="waterfall_item_"]):visible', "commentButton": '[data-e2e="feed-comment-icon"], [data-e2e="comment-icon"]' } } });
}
export {
  douyin_keyword as default
};
