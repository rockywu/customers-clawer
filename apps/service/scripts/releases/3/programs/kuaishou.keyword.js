// Customers Clawer v3 kuaishou.keyword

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
      const remaining2 = Math.max(0, state.deadline - now());
      if (!host.isConnected || collection && location.href !== state.collectionUrl || !remaining2 && (collection || state.removeAtDeadline)) {
        host.cleanup?.();
        return;
      }
      count.textContent = `\u5269\u4F59 ${(remaining2 / 1e3).toFixed(1)} \u79D2`;
      progress.style.transform = `scaleX(${Math.min(1, remaining2 / total)})`;
      if (!remaining2 && timer !== void 0) clearInterval(timer);
    };
    timer = setInterval(update, 100);
    update();
  }
}

// plugins/playwright-tools/src/collection-countdown.ts
function showCollectionCountdown(page, until, phase) {
  const id3 = `aaas-collection-wait-${randomUUID()}`;
  const url = page.url();
  const render = Promise.resolve().then(
    () => page.evaluate(renderBrowserWaiting, {
      id: id3,
      hostId: id3,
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
        (id4) => document.getElementById(id4)?.dispatchEvent(new Event("aaas-wait-ended")),
        id3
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
var detailSourceFailures = /* @__PURE__ */ new WeakMap();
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
  const object3 = value !== null && typeof value === "object" && !Array.isArray(value) ? value : {};
  return { status_type: valueType(object3.status_code), data_type: valueType(object3.data) };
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
  const request = (req) => {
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
  page.on("request", request);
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
      const observeSearch = (request2) => {
        currentSearch.add(request2);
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
        request(first.request());
        if (next) request(next.request);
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
          comments: skipReason ? [] : [...hosted.comments].map(([id3, { text: text3, publishedAt }]) => ({
            id: id3,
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
            facts: [...hosted.comments].map(([id3, { subject, text: text3 }]) => ({ id: id3, subject, text: text3 }))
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
    page.off("request", request);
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
  let id3, name;
  if (platform === "douyin" && url.hostname === "www.douyin.com" && url.pathname === "/aweme/v1/web/user/profile/self/" && payload.status_code === 0) {
    const user2 = object2(payload.user);
    if (user2?.guest || user2?.is_guest) return null;
    id3 = user2?.uid;
    name = user2?.nickname;
  }
  if (id3 === "0" || !text(id3, 256) || !text(name, 200)) return null;
  return { web_id: id3, live_id: null, verified_same_owner: null, display_name: name };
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
  const id3 = text2(current.eid);
  const name = text2(current.userName ?? current.user_name ?? current.nickname, 200);
  if (!id3 || !name || current.guest || current.is_guest) return null;
  return {
    identity: { web_id: id3, display_name: name, live_id: null, verified_same_owner: null },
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
      const request = response.request();
      try {
        if (request.frame() !== this.page.mainFrame()) return;
      } catch {
        return;
      }
      const raw = request.postData();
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
      const id3 = text2(user2.uid), name = text2(user2.nickname, 200);
      const observation = this.found ?? (id3 && id3 !== "0" && name ? {
        identity: {
          web_id: id3,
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
  const origin2 = "https://live.kuaishou.com";
  const before = /* @__PURE__ */ new WeakSet();
  const started = (req) => {
    before.add(req);
  };
  page.on("request", started);
  const result = page.waitForResponse(
    (res) => {
      const req = res.request(), url = new URL(res.url());
      if (url.origin !== origin2 || url.pathname !== "/live_api/baseuser/userinfo" || url.search || res.status() !== 200 || res.fromServiceWorker() || req.redirectedFrom() || !before.has(req) || !["fetch", "xhr"].includes(req.resourceType()) || req.frame() !== page.mainFrame() || new URL(page.url()).origin !== origin2)
        return false;
      const data = req.postData()?.trim();
      return !data || data === "{}";
    },
    { timeout: 6e3 }
  );
  void result.catch(() => {
  });
  try {
    await page.goto(origin2 + "/", { waitUntil: "domcontentloaded", timeout: 6e3 });
    const res = await result;
    const data = await readRecoveryBody(res, 65536, 1500);
    await check();
    if (new URL(page.url()).origin !== origin2 || data.result !== "json") return null;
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

// plugins/kuaishou-crawler/src/keyword-player.ts
import { setTimeout as delay5 } from "node:timers/promises";
var activeSlide = ".player-pop-mask .player-pop .swiper-wrapper .swiper-slide-active";
var origin = "https://www.kuaishou.com";
var validId = /^[A-Za-z0-9_-]{1,256}$/;
var parseUrl = (href) => URL.canParse(href) ? new URL(href) : null;
var commentEndpoint = "/rest/v/photo/comment/list";
var commentList = ".comment-list";
var commentControl = ".main-area .video-container .photo-btns .commentPanel";
var invalid = () => new Error("PLATFORM_SOURCE_INVALID");
var remaining = (runtime, max) => Math.max(1, Math.min(max, runtime.remaining()));
function detailItem(href) {
  const url = parseUrl(href);
  if (url?.origin !== origin || url.username || url.password) return null;
  return url.pathname.match(/^\/short-video\/([A-Za-z0-9_-]{1,256})\/?$/)?.[1] ?? null;
}
function playerItem(href, slides) {
  const url = parseUrl(href);
  if (url?.origin !== origin || url.username || url.password || slides.length !== 1) return null;
  const ids = /* @__PURE__ */ new Set();
  const route = detailItem(href);
  if (route) ids.add(route);
  for (const value of slides[0]) {
    if (value === null) continue;
    if (!validId.test(value)) return null;
    ids.add(value);
  }
  return ids.size === 1 ? [...ids][0] : null;
}
var canonicalVideo = (item) => `${origin}/short-video/${item}`;
function keywordVideoContext(video, openedUrl, cardText) {
  if (detailItem(openedUrl) !== video.id || video.url !== canonicalVideo(video.id)) throw invalid();
  if ([video.title, video.description, ...video.topics].some((text3) => text3.trim())) return video;
  const description = [...cardText.trim()].slice(0, 1e3).join("");
  return new RegExp("\\p{L}", "u").test(description) ? { ...video, description } : video;
}
var visibleSlides = (runtime) => runtime.page.locator(activeSlide).filter({ visible: true });
var feedBodies = /* @__PURE__ */ new WeakMap();
var mediaFields = ["mainMvUrls", "photoUrls", "playUrls", "playUrl", "videoUrl", "src"];
var posterFields = ["coverUrls", "coverUrl", "cover"];
var mediaAddress = (value) => {
  if (typeof value !== "string" || value.length > 4096) return null;
  const url = parseUrl(value);
  return url?.protocol === "https:" && !url.username && !url.password && !url.hash ? url.href : null;
};
function feedMedia(body, source, covers) {
  const envelope = object(body);
  const data = object(envelope.data);
  const key = ["feeds", "items", "results"].find(
    (name) => Array.isArray(envelope[name]) || Array.isArray(data[name])
  );
  const rows = key && (envelope[key] ?? data[key]);
  const mediaMatches = [];
  const coverMatches = [];
  const foundFields = /* @__PURE__ */ new Set();
  const identityFields = /* @__PURE__ */ new Set();
  const valid = Array.isArray(rows) && rows.length <= 500 && (envelope.result === void 0 || envelope.result === 1) && (envelope.status_code === void 0 || envelope.status_code === 0) && envelope.success !== false && (typeof envelope.code !== "number" || envelope.code === 0);
  if (valid) {
    for (const row of rows) {
      const record2 = object(row);
      const photo = object(record2.photo);
      const address = (fields, observed) => fields.some((field) => {
        const entry = photo[field];
        if (entry !== void 0) foundFields.add(field);
        return observed.length > 0 && (Array.isArray(entry) ? entry.slice(0, 32) : [entry]).some((value) => {
          const url = mediaAddress(typeof value === "string" ? value : object(value).url);
          return url !== null && observed.includes(url);
        });
      });
      for (const field of ["photoId", "photo_id", "id"])
        if (photo[field] !== void 0) identityFields.add(field);
      const item2 = commentRequestItem(new URL(origin), {
        photoId: photo.photoId ?? photo.id ?? photo.photo_id,
        ..."photo_id" in photo ? { photo_id: photo.photo_id } : {}
      });
      const matchingId = "id" in photo && commentRequestItem(new URL(origin), { photoId: photo.id }) !== item2 ? null : item2;
      if (address(mediaFields, source ? [source] : [])) mediaMatches.push(matchingId);
      if (address(posterFields, covers)) coverMatches.push(matchingId);
    }
  }
  const matches = [...mediaMatches, ...coverMatches];
  const item = matches.length && mediaMatches.length <= 1 && coverMatches.length <= 1 && matches[0] && matches.every((id3) => id3 === matches[0]) ? matches[0] : null;
  return {
    item,
    shape: {
      list: key ?? "unrecognized",
      rows: Array.isArray(rows) ? Math.min(500, rows.length) : null,
      photo_fields: [...foundFields].sort(),
      photo_ids: [...identityFields].sort(),
      source_hits: Math.min(mediaMatches.length, 2),
      cover_hits: Math.min(coverMatches.length, 2),
      card_addresses: covers.length
    }
  };
}
async function readPlayer(runtime) {
  const href = runtime.page.url();
  const slides = await visibleSlides(runtime).evaluateAll(
    (elements) => elements.map((element) => [
      element.getAttribute("data-photo-id"),
      ...[
        ...element.querySelectorAll(
          ".main-area .video-container[data-photo-id], video[data-photo-id]"
        )
      ].filter(
        (media) => media.getClientRects().length && getComputedStyle(media).visibility === "visible"
      ).map((media) => media.getAttribute("data-photo-id"))
    ])
  );
  return {
    href,
    count: slides.length,
    item: href === runtime.page.url() ? playerItem(href, slides) : null,
    anonymous: href === runtime.page.url() && slides.length === 1 && slides[0].every((value) => value === null)
  };
}
function commentRequestItem(url, post) {
  const ids = /* @__PURE__ */ new Set();
  for (const key of ["photoId", "photo_id"]) {
    const values = [...url.searchParams.getAll(key), ...key in post ? [post[key]] : []];
    for (const value of values) {
      const id3 = typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? String(value) : value;
      if (typeof id3 !== "string" || !validId.test(id3)) return null;
      ids.add(id3);
    }
  }
  return ids.size === 1 ? [...ids][0] : null;
}
function commentPage(item, body) {
  const envelope = object(body);
  const data = object(envelope.data);
  const rows = envelope.rootCommentsV2 ?? data.rootCommentsV2 ?? envelope.rootComments ?? data.rootComments ?? envelope.comments;
  if (!Array.isArray(rows) || envelope.result !== void 0 && envelope.result !== 1 || envelope.status_code !== void 0 && envelope.status_code !== 0 || envelope.success === false || typeof envelope.code === "number" && envelope.code !== 0)
    return null;
  const records = rows.map(object);
  for (const row of [envelope, data, ...records]) {
    for (const key of ["photoId", "photo_id"]) {
      if (key in row && commentRequestItem(new URL(origin), { [key]: row[key] }) !== item)
        return null;
    }
  }
  return { envelope, data, records };
}
function commentId(row) {
  const id3 = row.commentId ?? row.comment_id ?? row.id;
  if (typeof id3 === "string" && validId.test(id3)) return id3;
  if (typeof id3 === "number" && Number.isSafeInteger(id3) && id3 > 0) return String(id3);
  return null;
}
function visibleCommentProof(item, body, visibleIds) {
  const page = commentPage(item, body);
  if (!page) return false;
  const seen = new Set(page.records.map(commentId));
  return new Set(visibleIds).size >= 2 && visibleIds.every((id3) => seen.has(id3));
}
var liveCursor = (value) => typeof value === "string" && value.length <= 4096 && value.trim() !== "" && value !== "no_more";
function commentRequestCursor(url, post) {
  if (url.origin !== origin || url.username || url.password || url.pathname !== commentEndpoint)
    return null;
  const cursors = [
    ...url.searchParams.getAll("pcursor"),
    ..."pcursor" in post ? [post.pcursor] : []
  ];
  if (cursors.every((value) => value === "")) return "";
  const cursor = cursors[0];
  return liveCursor(cursor) && cursors.every((value) => value === cursor) ? cursor : null;
}
function commentNextCursor(item, body) {
  const page = commentPage(item, body);
  if (!page?.records.some(commentId)) return null;
  const cursor = commentResponseCursor(page.envelope, page.data);
  return liveCursor(cursor) ? cursor : null;
}
function commentResponseCursor(envelope, data) {
  const cursors = [envelope, data].flatMap(
    (value) => ["pcursorV2", "pcursor", "cursor"].filter((key) => key in value).map((key) => value[key])
  );
  const cursor = cursors[0];
  return typeof cursor === "string" && (cursor === "" || cursor === "no_more" || liveCursor(cursor)) && cursors.every((value) => value === cursor) ? cursor : null;
}
function isPanelContinuation(first, later, independentlyBound = false) {
  return (independentlyBound || later.afterControl) && later.order > first.responseOrder && later.item === first.item && later.cursor === first.cursor;
}
function requestFields(request) {
  const raw = request.postData();
  if (raw === null) return {};
  if (Buffer.byteLength(raw) > 16384) return null;
  try {
    const parsed = request.postDataJSON();
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
  } catch {
  }
  return null;
}
var buttons = (runtime) => {
  const scope = visibleSlides(runtime);
  const entries = scope.locator(runtime.release?.selectors.commentButton ?? commentControl).filter({ visible: true });
  return runtime.release ? entries.and(scope.locator('.photo-btns .commentPanel, [aria-label="\u8BC4\u8BBA"]')) : entries;
};
async function restoreList(runtime, list, check) {
  const { page } = runtime;
  const slides = visibleSlides(runtime);
  await check();
  const close = slides.locator(".close.circle-btn").filter({ visible: true });
  if (await close.count() !== 1) throw invalid();
  runtime.signal.throwIfAborted();
  await close.click({ timeout: remaining(runtime, 2500) });
  await page.waitForURL((url) => url.href === list, { timeout: remaining(runtime, 2500) });
  await slides.first().waitFor({ state: "hidden", timeout: remaining(runtime, 2500) });
  await runtime.check();
  if (page.url() !== list || await slides.count() !== 0) throw invalid();
}
async function retainPlayerMedia(runtime, slide, href) {
  runtime.signal.throwIfAborted();
  const install = slide.evaluateHandle(
    (element, { active, href: href2, comments }) => {
      if (!(element instanceof Element)) return null;
      const visible = (node) => node.getClientRects().length && getComputedStyle(node).visibility === "visible";
      const videos = () => [...element.querySelectorAll(".main-area .video-container video")].filter(
        visible
      );
      const activePlayer = () => {
        const slides = [...document.querySelectorAll(active)].filter(visible);
        return location.href === href2 && slides.length === 1 && slides[0] === element;
      };
      const players = videos();
      const media = players.length === 1 ? players[0] : void 0;
      const source = media?.currentSrc;
      if (!activePlayer() || !media || !source || media.ended) return null;
      let pauses = 0;
      let disposed = false;
      const inspect = () => {
        const current = videos();
        const valid = !disposed && activePlayer() && current.length === 1 && current[0] === media && media.currentSrc === source && !media.ended;
        if (valid && !media.paused) {
          media.pause();
          pauses++;
        }
        return { valid, pauses };
      };
      const keepPaused = () => {
        inspect();
      };
      const scrollComments = () => {
        if (!inspect().valid) return null;
        const lists = [...element.querySelectorAll(comments)].filter(visible);
        if (lists.length !== 1) return null;
        let depth = 0;
        for (let node = lists[0]; node && node !== element; ) {
          if (node.contains(media)) break;
          const overflow = getComputedStyle(node).overflowY;
          const top = node.scrollTop;
          const bottom = node.scrollHeight - node.clientHeight;
          if (["auto", "scroll", "overlay"].includes(overflow) && bottom > 1) {
            node.scrollTo({ top: bottom, behavior: "instant" });
            return { depth, top, bottom, after: node.scrollTop };
          }
          depth++;
          node = node.parentElement;
        }
        return { depth: -1, top: 0, bottom: 0, after: 0 };
      };
      const dispose = () => {
        if (disposed) return;
        disposed = true;
        media.removeEventListener("play", keepPaused);
        media.removeEventListener("playing", keepPaused);
        window.removeEventListener("pagehide", dispose);
      };
      media.addEventListener("play", keepPaused);
      media.addEventListener("playing", keepPaused);
      window.addEventListener("pagehide", dispose, { once: true });
      return { inspect, scrollComments, dispose, initial: inspect(), source, poster: media.poster };
    },
    { active: activeSlide, href, comments: commentList }
  );
  const cleanup = async (guard) => {
    const done = guard.evaluate((state) => state?.dispose()).catch(() => {
    }).then(() => guard.dispose().catch(() => {
    }));
    await boundedOperation(done, 1e3, "PLATFORM_SOURCE_INVALID").catch(() => {
    });
  };
  const handle = await boundedOperation(
    install,
    remaining(runtime, 2e3),
    "PLATFORM_SOURCE_INVALID",
    runtime.signal
  ).catch((error) => {
    void install.then(cleanup).catch(() => {
    });
    throw error;
  });
  try {
    const initial = await boundedOperation(
      handle.evaluate(
        (state) => state ? { ...state.initial, source: state.source, poster: state.poster } : null
      ),
      remaining(runtime, 2e3),
      "PLATFORM_SOURCE_INVALID",
      runtime.signal
    );
    if (!initial?.valid) {
      await cleanup(handle);
      return null;
    }
    console.info(
      "PLATFORM_KUAISHOU_KEYWORD_MEDIA_RETAINED",
      JSON.stringify({
        at: (/* @__PURE__ */ new Date()).toISOString(),
        pauses: initial.pauses
      })
    );
    return {
      source: mediaAddress(initial.source) ?? "",
      poster: mediaAddress(initial.poster) ?? "",
      check: async () => {
        const status = await boundedOperation(
          handle.evaluate((state) => state?.inspect() ?? null),
          remaining(runtime, 2e3),
          "PLATFORM_SOURCE_INVALID",
          runtime.signal
        );
        return status?.valid === true;
      },
      scrollComments: async () => {
        const status = await boundedOperation(
          handle.evaluate((state) => state?.scrollComments() ?? null),
          remaining(runtime, 2e3),
          "PLATFORM_COMMENT_UNCONFIRMED",
          runtime.signal
        );
        if (!status) throw new Error("PLATFORM_COMMENT_UNCONFIRMED");
        console.info(
          "PLATFORM_KUAISHOU_KEYWORD_COMMENT_SCROLL",
          JSON.stringify({ at: (/* @__PURE__ */ new Date()).toISOString(), ...status })
        );
        return status.after > status.top;
      },
      dispose: () => cleanup(handle)
    };
  } catch (error) {
    await cleanup(handle);
    throw error;
  }
}
function watchFirstComments(runtime) {
  const { page } = runtime;
  const requests = /* @__PURE__ */ new Map();
  const counts = {
    early: 0,
    after_control: 0,
    native_rejected: 0,
    different_comment_path: 0,
    later_page: 0,
    later_after_control: 0,
    invalid_cursor: 0,
    invalid_identity: 0,
    response_rejected: 0
  };
  let panelIds = 0;
  let prefetchBody = "not-read";
  let continuationProof = false;
  let responseShapes;
  let afterControl = false;
  let order = 0;
  const start = (request) => {
    const url = parseUrl(request.url());
    if (!url || url.origin !== origin || !url.pathname.startsWith("/rest/v/photo/comment/")) return;
    if (url.pathname !== commentEndpoint) {
      counts.different_comment_path++;
      return;
    }
    if (request.serviceWorker() || request.redirectedFrom() || !["fetch", "xhr"].includes(request.resourceType()) || request.frame() !== page.mainFrame()) {
      counts.native_rejected++;
      return;
    }
    const fields = requestFields(request);
    const item = fields && commentRequestItem(url, fields);
    if (!item || !fields || requests.size >= 12) {
      counts.invalid_identity++;
      return;
    }
    const cursor = commentRequestCursor(url, fields);
    if (cursor === null) {
      counts.invalid_cursor++;
      return;
    }
    if (cursor === "") counts[afterControl ? "after_control" : "early"]++;
    else {
      counts.later_page++;
      if (afterControl) counts.later_after_control++;
    }
    requests.set(request, { item, cursor, afterControl, order: ++order });
  };
  const receive = (response) => {
    const observed = requests.get(response.request());
    if (!observed) return;
    if (response.fromServiceWorker() || response.status() !== 200) {
      counts.response_rejected++;
      requests.delete(response.request());
      return;
    }
    observed.response = response;
    observed.responseOrder = ++order;
    observed.readyAt = performance.now() + 350;
  };
  const stop = () => {
    page.off("request", start);
    page.off("response", receive);
  };
  const distinctItems = () => new Set([...requests.values()].map(({ item }) => item)).size;
  const unambiguous = () => counts.invalid_identity === 0 && distinctItems() === 1;
  page.on("request", start);
  page.on("response", receive);
  return {
    beginControl: () => {
      afterControl = true;
    },
    stop,
    unambiguous,
    takeContinuation: (request) => {
      stop();
      if (!unambiguous() || request && !requests.has(request)) throw invalid();
      return request ? { request, response: requests.get(request)?.response } : void 0;
    },
    diagnostic: () => ({
      ...counts,
      responses: [...requests.values()].filter((value) => value.cursor === "" && value.response).length,
      distinct_items: Math.min(2, distinctItems()),
      panel_ids: panelIds,
      prefetch_body: prefetchBody,
      continuation_proof: continuationProof,
      comment_responses: responseShapes
    }),
    inspect: async () => {
      responseShapes = await Promise.all(
        [...requests.values()].filter((entry) => entry.response).slice(0, 4).map(async (entry) => {
          entry.body ??= readRecoveryBody(entry.response, 2e6, remaining(runtime, 1200));
          const body = await entry.body;
          const envelope = object(body.value);
          const data = object(envelope.data);
          const rows = commentPage(entry.item, body.value)?.records;
          return {
            request_cursor: entry.cursor === "" ? "empty" : entry.cursor === "0" ? "zero" : "other",
            status: body.result,
            success: envelope.result === 1,
            root: Object.fromEntries(
              [
                "rootCommentsV2",
                "rootComments",
                "pcursor",
                "cursor",
                "hasMore",
                "has_more",
                "pageInfo"
              ].map((key) => [
                key,
                Array.isArray(envelope[key]) ? "array" : typeof envelope[key]
              ])
            ),
            nested: Object.fromEntries(
              [
                "rootCommentsV2",
                "rootComments",
                "pcursor",
                "cursor",
                "hasMore",
                "has_more",
                "pageInfo"
              ].map((key) => [key, Array.isArray(data[key]) ? "array" : typeof data[key]])
            ),
            rows: rows ? Math.min(rows.length, 500) : null,
            ids: rows?.slice(0, 100).filter(commentId).length ?? 0,
            envelope_fields: Object.fromEntries(
              Object.entries(envelope).filter(([key]) => /^[a-z_][a-z_0-9]{0,31}$/i.test(key)).slice(0, 25).map(([key, value]) => [key, Array.isArray(value) ? "array" : typeof value])
            ),
            request_cursor_kind: ["", "0", "1", "2", "hot", "un_hot", "normal", "new", "latest"].find(
              (known) => known === entry.cursor
            ) ?? (entry.cursor.startsWith("{") ? "object-string" : "opaque"),
            request_cursor_size: entry.cursor.length,
            next_cursor_link: [...requests.values()].filter(
              (next) => next.item === entry.item && next.order > entry.order && next.cursor
            ).map((next) => ({
              id_match: rows?.some((row) => commentId(row) === next.cursor) ?? false,
              fields: [envelope, data, ...rows?.slice(-2) ?? []].flatMap(
                (record2) => Object.entries(record2).filter(
                  ([key, value]) => /^[a-z_][a-z_0-9]{0,31}$/i.test(key) && (typeof value === "string" || typeof value === "number") && String(value) === next.cursor
                ).map(([key]) => key)
              )
            })),
            pagination_fields: Object.keys(envelope).filter((key) => /^[a-z_]{1,32}$/i.test(key) && /cursor|more|page|next/i.test(key)).slice(0, 16),
            native_cursor_match: [...requests.values()].some(
              (next) => next.item === entry.item && next.order > entry.order && next.cursor !== "" && commentResponseCursor(envelope, data) === next.cursor
            ),
            cursor: commentNextCursor(entry.item, body.value) !== null ? "next" : commentResponseCursor(envelope, data) === "no_more" ? "terminal" : "other"
          };
        })
      );
    },
    confirmed: async (playerItem2, visibleIds) => {
      panelIds = new Set(visibleIds.filter(Boolean)).size;
      if (!unambiguous()) return null;
      const observed = [...requests.values()];
      const candidates = observed.filter(
        (value) => value.cursor === "" && value.response && (value.readyAt ?? Infinity) <= performance.now() && (!playerItem2 || value.item === playerItem2)
      );
      for (const value of candidates) {
        const response = value.response;
        value.body ??= readRecoveryBody(response, 2e6, remaining(runtime, 1500));
        const body = await value.body;
        if (body.result !== "json") {
          prefetchBody = body.result;
          continue;
        }
        if (!commentPage(value.item, body.value)) continue;
        const source = playerItem2 === value.item ? "player-prefetch" : value.afterControl ? "comment-click" : visibleCommentProof(value.item, body.value, visibleIds) ? "panel-prefetch" : null;
        const cursor = commentNextCursor(value.item, body.value);
        prefetchBody = cursor ? "next-cursor" : "no-usable-cursor";
        if (cursor && value.responseOrder !== void 0) {
          const first = { item: value.item, cursor, responseOrder: value.responseOrder };
          const next = [...requests].find(
            ([, later]) => isPanelContinuation(first, later, source !== null)
          );
          if (next) {
            continuationProof = true;
            return {
              response,
              item: value.item,
              source: source ?? "panel-continuation",
              next: next[0]
            };
          }
        }
        if (source) return { response, item: value.item, source };
      }
      return null;
    }
  };
}
async function readPanel(runtime) {
  return visibleSlides(runtime).locator(commentList).filter({ visible: true }).evaluateAll((lists) => ({
    count: Math.min(lists.length, 2),
    ids: lists.length === 1 ? [...lists[0].querySelectorAll("[data-comment-id]")].filter(
      (row) => row.getClientRects().length && getComputedStyle(row).visibility === "visible"
    ).slice(0, 12).map((row) => row.getAttribute("data-comment-id") ?? "").filter(Boolean) : []
  }));
}
async function ensureCommentPanel(runtime, slide, check, watch) {
  if ((await readPanel(runtime)).count === 1) return false;
  const control = buttons(runtime);
  await control.first().waitFor({ state: "visible", timeout: remaining(runtime, 4e3) });
  if (await control.count() !== 1) throw new Error("PLATFORM_SELECTOR_AMBIGUOUS");
  const handle = await control.elementHandle({ timeout: remaining(runtime, 1500) });
  try {
    await handle.click({ trial: true, timeout: remaining(runtime, 2e3) });
    await check();
    if (!await handle.evaluate((element, owner) => owner.contains(element), slide))
      throw invalid();
    const expanded = await handle.getAttribute("aria-expanded");
    const panel = await readPanel(runtime);
    if (panel.count > 1) throw new Error("PLATFORM_SELECTOR_AMBIGUOUS");
    if (panel.count === 1 || expanded === "true") return false;
    runtime.signal.throwIfAborted();
    watch.beginControl();
    await handle.click({ timeout: remaining(runtime, 2e3) });
    return true;
  } finally {
    await handle.dispose().catch(() => {
    });
  }
}
async function openPlayerComments(runtime, list, snapshot, watch, searchResponse, covers = []) {
  const slide = await visibleSlides(runtime).elementHandle({ timeout: remaining(runtime, 1500) });
  let media;
  const dispose = async () => {
    watch.stop();
    await media?.dispose();
    await slide.dispose().catch(() => {
    });
  };
  let panelCount = 0;
  let panelSeen = false;
  let clicked = false;
  let phase = "player-media";
  try {
    media = await retainPlayerMedia(runtime, slide, snapshot.href);
    if (!media) {
      await dispose();
      return null;
    }
    let feedItem = null;
    if (searchResponse && !snapshot.item) {
      if (!feedBodies.has(searchResponse))
        feedBodies.set(
          searchResponse,
          readRecoveryBody(searchResponse, 2e6, remaining(runtime, 1500))
        );
      const body = await feedBodies.get(searchResponse);
      const feed = feedMedia(
        body.value,
        media.source,
        media.poster ? [...covers, media.poster] : covers
      );
      feedItem = feed.item;
      console.info(
        "PLATFORM_KUAISHOU_KEYWORD_FEED_MEDIA",
        JSON.stringify({ at: (/* @__PURE__ */ new Date()).toISOString(), format: body.result, ...feed.shape })
      );
    }
    const retainedMedia = media;
    const checkPlayer = async (item) => {
      await runtime.check();
      const player = await readPlayer(runtime);
      phase = "player-route";
      if (player.href !== list && (!player.item || detailItem(player.href) !== player.item))
        throw invalid();
      phase = "player-identity";
      const required = item ?? snapshot.item ?? feedItem;
      if (player.count !== 1 || !player.anonymous && !player.item || player.item && required && player.item !== required || snapshot.item && !player.item)
        throw invalid();
      phase = "player-media";
      if (!await retainedMedia.check() || runtime.page.url() !== player.href) throw invalid();
      return player.item ?? feedItem;
    };
    await checkPlayer();
    phase = "comment-control";
    clicked = await ensureCommentPanel(runtime, slide, checkPlayer, watch);
    const deadline = performance.now() + remaining(runtime, 6500);
    while (performance.now() < deadline && runtime.remaining() > 0) {
      const player = await checkPlayer();
      phase = "comment-panel";
      const panel = await readPanel(runtime);
      panelCount = panel.count;
      panelSeen ||= panelCount === 1;
      if (panelCount > 1) throw new Error("PLATFORM_SELECTOR_AMBIGUOUS");
      if (panelCount === 1) {
        const first = await watch.confirmed(player, panel.ids);
        if (first) {
          await watch.inspect();
          console.info(
            "PLATFORM_KUAISHOU_KEYWORD_COMMENT_SOURCE",
            JSON.stringify({ at: (/* @__PURE__ */ new Date()).toISOString(), ...watch.diagnostic() })
          );
          const item = first.item;
          const check = async () => {
            await checkPlayer(item);
            if ((await readPanel(runtime)).count !== 1)
              throw new Error("PLATFORM_COMMENT_UNCONFIRMED");
          };
          await check();
          if (!watch.unambiguous()) throw invalid();
          return {
            url: canonicalVideo(item),
            initialComments: first.response,
            takeCommentContinuation: () => watch.takeContinuation(first.next),
            source: first.source,
            retainedContinuation: first.next !== void 0,
            check,
            scrollComments: async () => {
              await check();
              runtime.signal.throwIfAborted();
              return retainedMedia.scrollComments();
            },
            openComments: async () => false,
            restore: () => restoreList(runtime, list, async () => {
              await checkPlayer(item);
            }),
            dispose
          };
        }
      }
      await delay5(120, void 0, { signal: runtime.signal });
    }
    await watch.inspect();
    throw new Error("PLATFORM_COMMENT_UNCONFIRMED");
  } catch (error) {
    console.info(
      "PLATFORM_KUAISHOU_KEYWORD_COMMENT_UNCONFIRMED",
      JSON.stringify({
        at: (/* @__PURE__ */ new Date()).toISOString(),
        phase,
        panel_clicked: clicked,
        panel_seen: panelSeen,
        panel_count: panelCount,
        ...watch.diagnostic()
      })
    );
    await dispose();
    throw error;
  }
}
async function openUnlinkedKeywordCard(runtime, card, searchResponse) {
  const { page, signal } = runtime;
  const list = page.url();
  const slides = visibleSlides(runtime);
  await runtime.check();
  const listUrl = parseUrl(list);
  if (listUrl?.origin !== origin || listUrl.username || listUrl.password || detailItem(list) || await slides.count() !== 0)
    throw invalid();
  const handle = await card.elementHandle({ timeout: remaining(runtime, 1500) });
  let watch;
  let handedOff = false;
  try {
    let title;
    let covers;
    try {
      title = (await handle.innerText()).trim();
      await handle.click({ trial: true, timeout: remaining(runtime, 2e3) });
      await runtime.check();
      if (page.url() !== list || await slides.count() !== 0) throw invalid();
      covers = (await handle.evaluate((element) => {
        const urls = /* @__PURE__ */ new Set();
        for (const node of [element, ...[...element.querySelectorAll("*")].slice(0, 80)]) {
          const { width, height } = node.getBoundingClientRect();
          const style = getComputedStyle(node);
          if (width < 80 || height < 60 || style.visibility !== "visible") continue;
          if (node instanceof HTMLImageElement && node.complete && node.naturalWidth > 0)
            urls.add(node.currentSrc);
          const background = style.backgroundImage.match(/^url\("([^"]+)"\)$/)?.[1];
          if (background) urls.add(background);
        }
        return [...urls].slice(0, 12);
      })).map(mediaAddress).filter((url) => url !== null);
      signal.throwIfAborted();
      watch = watchFirstComments(runtime);
      await handle.click({ timeout: remaining(runtime, 3e3) });
    } finally {
      await handle.dispose().catch(() => {
      });
    }
    const deadline = performance.now() + remaining(runtime, 5e3);
    let previous;
    while (performance.now() < deadline && runtime.remaining() > 0) {
      await runtime.check();
      const snapshot = await readPlayer(runtime);
      const route = detailItem(snapshot.href);
      const allowed = snapshot.count === 1 && (snapshot.href === list ? snapshot.item || snapshot.anonymous : route && snapshot.item === route);
      if (allowed && previous?.count === 1 && snapshot.href === previous.href && snapshot.item === previous.item && snapshot.anonymous === previous.anonymous) {
        const opened = await openPlayerComments(
          runtime,
          list,
          snapshot,
          watch,
          searchResponse,
          covers
        );
        if (opened) {
          console.info(
            "PLATFORM_KUAISHOU_KEYWORD_PLAYER_CONFIRMED",
            JSON.stringify({
              at: (/* @__PURE__ */ new Date()).toISOString(),
              detail_route: route !== null,
              source: opened.source,
              retained_continuation: opened.retainedContinuation
            })
          );
          handedOff = true;
          return { ...opened, title };
        }
      }
      previous = snapshot;
      await delay5(150, void 0, { signal });
    }
    console.info(
      "PLATFORM_KUAISHOU_KEYWORD_PLAYER_UNCONFIRMED",
      JSON.stringify({
        at: (/* @__PURE__ */ new Date()).toISOString(),
        active_players: Math.min(previous?.count ?? 0, 2),
        detail_route: previous ? detailItem(previous.href) !== null : false,
        ...watch.diagnostic()
      })
    );
    throw invalid();
  } finally {
    if (!handedOff) watch?.stop();
  }
}

// plugins/kuaishou-crawler/src/kuaishou.ts
var id2 = (...values) => identifier(
  ...values.map(
    (value) => typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? String(value) : value
  )
);
function user(value, fallback = "") {
  const u = object(value), subject = id2(u.user_id, u.userId, u.principalId, fallback);
  return {
    subject,
    name: string(u.user_name, u.userName, u.nickname, u.name),
    profile: `https://www.kuaishou.com/profile/${subject}`,
    subjectKind: "user_id",
    ...string(u.headurl, u.avatar) ? { avatar: string(u.headurl, u.avatar) } : {}
  };
}
function parseKuaishouComments(body, item) {
  const b = object(body), d = object(b.data), rows = b.rootCommentsV2 ?? d.rootCommentsV2 ?? b.rootComments ?? d.rootComments ?? b.comments;
  if (!Array.isArray(rows)) return [];
  const out = [];
  const add = (value, root) => {
    const c = object(value), u = user(c.author ?? c.user, c.authorId ?? c.author_id), itemId = id2(c.photoId, c.photo_id) || item;
    const name = u.name || string(c.authorName, c.author_name);
    const cid = id2(c.commentId, c.comment_id, c.id);
    if (u.subject && itemId === item)
      out.push({
        ...u,
        name,
        id: cid,
        item: itemId,
        text: string(c.content),
        parent: id2(c.replyToCommentId, c.parentCommentId) || root,
        root,
        published: published(c.timestamp)
      });
    return cid;
  };
  for (const row of rows) {
    const root = add(row, null), children = object(row).subComments ?? object(row).subCommentsV2;
    if (Array.isArray(children)) for (const child of children) add(child, root || null);
  }
  return bounded(out);
}
function parseKuaishouLive(body, room) {
  const b = object(body), p = object(b.payload), rows = p.commentFeeds ?? b.commentFeeds;
  if (b.type !== void 0 && b.type !== "SC_FEED_PUSH" || !Array.isArray(rows)) return [];
  return bounded(
    rows.flatMap((value) => {
      const c = object(value), u = user(c.user), uid = id2(object(c.user).principalId), message = id2(c.id, c.commentId);
      if (!message || !uid) return [];
      return [
        {
          ...u,
          subject: uid,
          subjectKind: "principal_id",
          profile: `https://live.kuaishou.com/profile/${uid}`,
          id: message,
          item: room,
          text: string(c.content),
          parent: null,
          root: null,
          published: published(c.time)
        }
      ];
    })
  );
}
var hostedOptions = {
  endpoint: "/rest/v/photo/comment/list",
  cursor: "pcursor",
  first: "",
  title: ".short-video-info .title",
  description: ".short-video-info .caption",
  topics: '.short-video-info a[href*="tag"]',
  list: commentList,
  item: detailItem
};
var base = {
  platform: "kuaishou",
  hostedComments: hostedComments(hostedOptions),
  subjectKind: "user_id",
  requestHosts: ["www.kuaishou.com"],
  commentList: (envelope, data) => envelope.rootCommentsV2 ?? data.rootCommentsV2 ?? envelope.rootComments ?? data.rootComments ?? envelope.comments,
  acceptCommentEnvelope: (envelope) => envelope.result === void 0 || envelope.result === 1,
  observeCommentWait: true,
  search: 'input[placeholder="\u641C\u7D22\u4F60\u611F\u5174\u8DA3\u7684\u5185\u5BB9"].input',
  searchEndpoint: "/rest/v/search/feed",
  commentButton: ".photo-btns .commentPanel",
  comments: ["/rest/v/photo/comment/list", "/rest/v/photo/comment/sublist"],
  item: (value) => id2(new URL(value).pathname.match(/^\/short-video\/([A-Za-z0-9_-]+)/)?.[1]),
  canonicalItem: (item) => `https://www.kuaishou.com/short-video/${item}`,
  // The rendered card can be a clickable div with no anchor. Never pair cards
  // and feed responses by index: virtualised lists can reorder during a click.
  cardSource: async (card) => {
    const inspection = await card.evaluate((element) => {
      const ids = /* @__PURE__ */ new Set();
      let linkCount = 0;
      const add = (value) => {
        if (typeof value === "string" && /^[A-Za-z0-9_-]{1,256}$/.test(value)) ids.add(value);
      };
      for (const link of element.querySelectorAll("a[href]")) {
        linkCount++;
        const url = new URL(link.href);
        if (url.origin === "https://www.kuaishou.com" && !url.username && !url.password) {
          add(url.pathname.match(/^\/short-video\/([A-Za-z0-9_-]+)\/?$/)?.[1]);
        }
      }
      const linkCandidates = ids.size;
      const dataPhoto = element.getAttribute("data-photo-id");
      add(dataPhoto);
      const own = element;
      const props = own.__vue__?.$el === element ? own.__vue__.$props : own.__vueParentComponent?.vnode?.el === element ? own.__vueParentComponent.props : null;
      const propShape = {};
      if (props) {
        propShape.photo_id_present = props.photoId !== void 0;
        add(props.photoId);
        for (const key of ["photo", "feed", "photoInfo", "video"]) {
          const value = props[key];
          propShape[key + "_present"] = value !== void 0 && value !== null;
          propShape[key + "_photo_id_present"] = value?.photoId !== void 0;
          propShape[key + "_id_present"] = value?.id !== void 0;
          add(value?.photoId ?? value?.id);
        }
      }
      const descendantShape = {};
      if (ids.size !== 1) {
        const descendants = element.querySelectorAll("*");
        const limit = 200;
        const descendantIds = /* @__PURE__ */ new Set();
        const descendantDataIds = /* @__PURE__ */ new Set();
        const descendantPropsIds = /* @__PURE__ */ new Set();
        const addDescendant = (value, source) => {
          if (typeof value === "string" && /^[A-Za-z0-9_-]{1,256}$/.test(value)) {
            descendantIds.add(value);
            source.add(value);
          }
        };
        const increment = (key) => {
          descendantShape[key] = Number(descendantShape[key] ?? 0) + 1;
        };
        descendantShape.card_tag = ["DIV", "A", "ARTICLE", "LI", "SECTION"].includes(
          element.tagName
        ) ? element.tagName.toLowerCase() : "other";
        descendantShape.card_anchor = element.matches("a[href]");
        descendantShape.descendant_count = Math.min(descendants.length, 1e3);
        descendantShape.descendant_inspected = Math.min(descendants.length, limit);
        descendantShape.descendant_truncated = descendants.length > limit;
        for (const key of [
          "data_photo_present",
          "vue2_present",
          "vue2_owned",
          "vue2_owned_visible",
          "vue3_present",
          "vue3_owned",
          "vue3_owned_visible",
          "props_present",
          "photo_id_present"
        ])
          descendantShape["descendant_" + key] = 0;
        for (const key of ["photo", "feed", "photoInfo", "video"]) {
          descendantShape["descendant_" + key + "_present"] = 0;
          descendantShape["descendant_" + key + "_photo_id_present"] = 0;
          descendantShape["descendant_" + key + "_id_present"] = 0;
        }
        for (let index = 0; index < Math.min(descendants.length, limit); index++) {
          const descendant = descendants[index];
          const data = descendant.getAttribute("data-photo-id");
          if (data !== null) increment("descendant_data_photo_present");
          addDescendant(data, descendantDataIds);
          if (descendant.__vue__) increment("descendant_vue2_present");
          if (descendant.__vueParentComponent) increment("descendant_vue3_present");
          const vue2Owned = descendant.__vue__?.$el === descendant;
          const vue3Owned = descendant.__vueParentComponent?.vnode?.el === descendant;
          if (vue2Owned) increment("descendant_vue2_owned");
          if (vue3Owned) increment("descendant_vue3_owned");
          const visible = descendant.getClientRects().length > 0 && getComputedStyle(descendant).visibility !== "hidden";
          if (vue2Owned && visible) increment("descendant_vue2_owned_visible");
          if (vue3Owned && visible) increment("descendant_vue3_owned_visible");
          const descendantProps = vue2Owned ? descendant.__vue__?.$props : vue3Owned ? descendant.__vueParentComponent?.props : null;
          if (!descendantProps) continue;
          increment("descendant_props_present");
          if (descendantProps.photoId !== void 0) increment("descendant_photo_id_present");
          addDescendant(descendantProps.photoId, descendantPropsIds);
          for (const key of ["photo", "feed", "photoInfo", "video"]) {
            const value = descendantProps[key];
            if (value !== void 0 && value !== null) increment("descendant_" + key + "_present");
            if (value?.photoId !== void 0) increment("descendant_" + key + "_photo_id_present");
            if (value?.id !== void 0) increment("descendant_" + key + "_id_present");
            addDescendant(value?.photoId ?? value?.id, descendantPropsIds);
          }
        }
        descendantShape.descendant_candidate_count = Math.min(descendantIds.size, 1e3);
        descendantShape.descendant_data_candidate_count = Math.min(descendantDataIds.size, 1e3);
        descendantShape.descendant_props_candidate_count = Math.min(descendantPropsIds.size, 1e3);
      }
      return {
        photo: ids.size === 1 ? [...ids][0] : null,
        diagnostic: {
          connected: element.isConnected,
          visible: element.getClientRects().length > 0,
          link_count: Math.min(linkCount, 1e3),
          link_candidates: Math.min(linkCandidates, 1e3),
          data_photo_present: dataPhoto !== null,
          vue2_present: !!own.__vue__,
          vue2_owned: own.__vue__?.$el === element,
          vue3_present: !!own.__vueParentComponent,
          vue3_owned: own.__vueParentComponent?.vnode?.el === element,
          props_present: !!props,
          ...propShape,
          ...descendantShape,
          candidate_count: Math.min(ids.size, 1e3)
        }
      };
    });
    if (!inspection.photo)
      console.info(
        "PLATFORM_KUAISHOU_CARD_SOURCE_DIAGNOSTIC",
        JSON.stringify({ at: (/* @__PURE__ */ new Date()).toISOString(), ...inspection.diagnostic })
      );
    if (inspection.diagnostic.candidate_count > 1) throw new Error("PLATFORM_SOURCE_INVALID");
    return inspection.photo ? "https://www.kuaishou.com/short-video/" + inspection.photo : null;
  },
  openItem: async (runtime, _url, _item, card) => {
    await runtime.check();
    await card.click({ timeout: 4e3 });
    return async () => {
      const close = runtime.page.locator(".player-pop-mask .swiper-slide-active .close.circle-btn").filter({ visible: true });
      await runtime.check();
      if (await close.count() === 1) await close.click({ timeout: 3e3 });
      else await runtime.page.keyboard.press("Escape");
      await runtime.check();
    };
  },
  openComments: async (runtime) => {
    const buttons2 = runtime.page.locator(".photo-btns .commentPanel").filter({ visible: true });
    await buttons2.first().waitFor({ state: "visible", timeout: 4e3 });
    await runtime.check();
    if (await buttons2.count() !== 1) throw new Error("PLATFORM_SELECTOR_AMBIGUOUS");
    await buttons2.click({ timeout: 2e3 });
    return true;
  },
  parse: parseKuaishouComments,
  liveRows: "[data-comment-id], [data-feed-id]",
  liveText: ".comment-content, .content",
  liveUser: 'a[href*="/profile/"]',
  liveIdAttributes: ["data-comment-id", "data-feed-id"],
  liveEndpoints: ["/live_api/"],
  // Read a decoded feed only when attached to its own rendered chat row.
  // The binary socket protocol and the reference's remote script are not needed.
  renderedLive: async (page, rows) => page.locator(
    rows ?? "[data-comment-id], [data-feed-id], .chat-info, .chat-item, .comment-item, .chat-message"
  ).evaluateAll((elements) => {
    const messages = [];
    let rows2 = 0;
    for (const element of elements.slice(-200)) {
      if (!element.getClientRects().length || getComputedStyle(element).visibility === "hidden")
        continue;
      rows2++;
      const own = element;
      const props = own.__vue__?.$el === element ? own.__vue__.$props : own.__vueParentComponent?.vnode?.el === element ? own.__vueParentComponent.props : null;
      if (!props) continue;
      const text3 = element.textContent ?? "";
      const valid = (v) => typeof v === "string" && /^[A-Za-z0-9_-]{1,256}$/.test(v);
      const found = /* @__PURE__ */ new Map();
      for (const raw of [props, props.feed, props.comment, props.message, props.item]) {
        if (!raw || typeof raw !== "object") continue;
        const feed = raw;
        const user2 = feed.user;
        const message = feed.id ?? feed.commentId, subject = user2?.principalId, name = user2?.userName ?? user2?.name, content = feed.content;
        if (!valid(message) || !valid(subject) || typeof name !== "string" || !name.trim() || name.length > 200 || typeof content !== "string" || !content.trim() || content.length > 2e3 || !text3.includes(name.trim()) || !text3.includes(content.trim()))
          continue;
        found.set(message + ":" + subject, {
          type: "SC_FEED_PUSH",
          payload: {
            commentFeeds: [
              { id: message, content, user: { principalId: subject, userName: name } }
            ]
          }
        });
      }
      if (found.size === 1) messages.push([...found.values()][0]);
    }
    return { rows: rows2, messages };
  }),
  parseLive: parseKuaishouLive,
  room: (value) => {
    const u = new URL(value);
    return u.hostname === "live.kuaishou.com" ? id2(u.pathname.match(/^\/u\/([^/]+)$/)?.[1], u.searchParams.get("liveStreamId")) : null;
  },
  replyRow: ".comment-root, .comment-list-item",
  replyControl: ".comment-item-reply, .reply-btn",
  replyInput: '.comment-input textarea, .comment-input [contenteditable="true"]',
  replySend: '.comment-input button:has-text("\u53D1\u9001")',
  publishEndpoint: "/rest/v/photo/comment/add",
  dmButton: 'button:has-text("\u79C1\u4FE1")',
  dmInput: '.message-input textarea, .message-input [contenteditable="true"]',
  dmSend: 'button:has-text("\u53D1\u9001")',
  dmEndpoint: "/rest/v/im/message/send",
  profileId: (value) => {
    const u = new URL(value);
    return ["www.kuaishou.com", "live.kuaishou.com"].includes(u.hostname) ? id2(u.pathname.match(/^\/profile\/([^/]+)$/)?.[1]) : null;
  },
  accepted: (body, kind) => {
    const b = object(body), d = object(b.data);
    return b.result === 1 ? id2(
      kind === "comment" ? b.commentId : b.messageId,
      kind === "comment" ? d.commentId : d.messageId
    ) || null : null;
  }
};
var kuaishouKeyword = {
  ...base,
  id: "kuaishou.keyword",
  mode: "keyword",
  cards: ".search-content .video-list .cards > .card-container",
  commentRequestItem,
  openUnlinkedItem: async (runtime, card, searchResponse) => {
    const opened = await openUnlinkedKeywordCard(runtime, card, searchResponse);
    const comments = hostedComments({
      ...hostedOptions,
      scope: activeSlide,
      scroll: opened.scrollComments,
      currentItem: async () => {
        await opened.check();
        return detailItem(opened.url);
      },
      canonicalItem: canonicalVideo
    });
    return {
      ...opened,
      hostedComments: {
        ...comments,
        context: async (current, item, work) => {
          const video = await comments.context(current, item, work);
          if ("skipReason" in video) return video;
          return keywordVideoContext(video, opened.url, opened.title);
        },
        cursor: (url, post) => commentRequestCursor(url, post) ?? "__invalid_cursor__",
        next: (envelope, data) => {
          const cursor = commentResponseCursor(envelope, data);
          return cursor === null ? null : { cursor, more: cursor !== "no_more" && cursor !== "" };
        }
      }
    };
  }
};
var kuaishouPeer = {
  ...base,
  id: "kuaishou.peer",
  mode: "peer",
  cards: ".profile-view .cards > .card-container"
};
var kuaishouLive = {
  ...base,
  subjectKind: "principal_id",
  liveProfileOrigin: "https://live.kuaishou.com",
  id: "kuaishou.live",
  mode: "live",
  cards: ""
};

// kuaishou.keyword.ts
async function kuaishou_keyword(host) {
  return collect(host, kuaishouKeyword, { "op": "start", "scriptVersion": 3, "scripts": { "flow": { "mode": "keyword", "steps": [{ "op": "account.verify", "timeoutMs": 3e5 }, { "op": "wait.visible", "selector": "search", "timeoutMs": 6e3 }, { "op": "search.submit", "timeoutMs": 3e4 }, { "op": "works.list", "timeoutMs": 3e4 }, { "op": "work.open", "timeoutMs": 3e4 }, { "op": "comments.read", "timeoutMs": 3e4 }, { "op": "filter.local", "timeoutMs": 3e4 }, { "op": "lead.save", "timeoutMs": 3e4 }] }, "selectors": { "search": 'input[placeholder="\u641C\u7D22\u4F60\u611F\u5174\u8DA3\u7684\u5185\u5BB9"].input', "cards": ".search-content .video-list .cards > .card-container", "commentButton": ".photo-btns .commentPanel" } } });
}
export {
  kuaishou_keyword as default
};
