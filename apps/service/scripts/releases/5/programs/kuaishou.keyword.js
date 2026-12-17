// Customers Clawer v5 kuaishou.keyword

// runner/identify.ts
var instruction = `\u9010\u6761\u5224\u65AD\u8BC4\u8BBA\u4F5C\u8005\u662F\u5426\u5C5E\u4E8E persona.target\uFF0C\u7ED3\u5408\u4F5C\u54C1\u4E0A\u4E0B\u6587\u3001\u540C\u4E00 candidate \u7684\u5176\u4ED6\u8BC4\u8BBA\u3002keywords \u4EC5\u63D0\u793A\u9700\u6C42\uFF0C\u540C\u4E49\u8868\u8FBE\u4E5F\u53EF\u4EE5\u5165\u9009\uFF0C\u4E0D\u56E0\u53EA\u547D\u4E2D\u5173\u952E\u8BCD\u5165\u9009\u3002\u6392\u9664\u5E7F\u544A\u3001\u540C\u884C\u63A8\u9500\u3001\u5426\u5B9A\u548C\u95F2\u804A\uFF0C\u8BC1\u636E\u4E0D\u8DB3\u6807 unsure\u3002
\u72EC\u7ACB\u4E8E\u662F\u5426\u547D\u4E2D\u56DE\u590D\u573A\u666F\u5224\u65AD\u5BA2\u6237\u3002yes \u7684 score \u4E3A 1 \u4E00\u822C\u76F8\u5173\u30012 \u660E\u786E\u54A8\u8BE2\u30013 \u660E\u786E\u8BE2\u4EF7\u3001\u9884\u7EA6\u6216\u8D2D\u4E70\u3002\u201C\u8981\u51C6\u5907\u591A\u5C11\u94B1\u201D\u4E5F\u7B97\u660E\u786E\u8BE2\u4EF7\uFF0C\u4F18\u5148\u7ED9 3\u3002scenarios \u6309\u8F93\u5165\u987A\u5E8F\u4ECE 1 \u7F16\u53F7\uFF0C\u53EA\u9009\u6700\u4E3B\u8981\u7684\u8BED\u4E49\uFF0C\u51B2\u7A81\u65F6\u4F18\u5148\u660E\u786E\u95EE\u9898\uFF0C\u518D\u6309\u914D\u7F6E\u987A\u5E8F\u3002\u672A\u547D\u4E2D\u4E3A 0\u3002no/unsure \u7684 score\u3001scenario \u90FD\u5FC5\u987B\u4E3A 0\u3002demand \u6982\u62EC\u9700\u6C42\uFF0Creason \u8BF4\u660E\u5224\u65AD\u4F9D\u636E\uFF0C\u5404\u9650 50 \u5B57\uFF0C\u4E0D\u590D\u8FF0\u4E2A\u4EBA\u4FE1\u606F\u3002
\u6BCF\u4E2A\u8F93\u5165\u5E8F\u53F7\u5FC5\u987B\u6070\u597D\u8FD4\u56DE\u4E00\u6B21\uFF0C\u53EA\u8F93\u51FA JSON \u5BF9\u8C61 {"decisions":[{"index":1,"match":"yes","score":2,"scenario":0,"demand":"\u4E86\u89E3\u8BFE\u7A0B","reason":"\u54A8\u8BE2\u5F00\u8BFE\u65F6\u95F4"}]}\u3002match \u4EC5 yes/no/unsure\u3002`;
function clean(text3) {
  return Array.from(text3.replace(/https?:\/\/\S+|[\w.+-]+@[\w.-]+|@[^\s，。]+|\d{7,}/gu, "[\u5DF2\u9690\u53BB]")).slice(0, 800).join("").trim();
}
function identifyRequest(ai, keywords, rows) {
  const people = /* @__PURE__ */ new Map();
  const comments = rows.map(({ candidate: c }, i) => {
    if (!people.has(c.subject)) people.set(c.subject, people.size + 1);
    return { id: String(i + 1), candidate: people.get(c.subject), text: clean(c.text) };
  });
  return {
    version: 4,
    instruction,
    persona: { target: clean(ai.target) },
    keywords: keywords.map(clean),
    scenarios: ai.rules.map((rule) => clean(rule.condition)),
    video: { title: clean(rows[0].source.content.title) },
    comments
  };
}
function select(rows, decisions, rules) {
  if (!Array.isArray(decisions) || decisions.length !== rows.length) throw Error("AI_INVALID");
  const best = /* @__PURE__ */ new Map();
  for (const [i, d] of decisions.entries()) {
    if (!d || d.index !== i + 1 || !["yes", "no", "unsure"].includes(d.match) || !Number.isInteger(d.scenario) || d.scenario < 0 || d.scenario > rules.length || typeof d.reason !== "string" || !d.reason.trim())
      throw Error("AI_INVALID");
    if (d.match !== "yes") continue;
    if (![1, 2, 3].includes(d.score) || typeof d.demand !== "string" || !d.demand.trim())
      throw Error("AI_INVALID");
    const row = rows[i], key = row.candidate.subject;
    if ((best.get(key)?.decision.score ?? 0) < d.score) best.set(key, { row, decision: d });
  }
  return [...best.values()].sort((a, b) => b.decision.score - a.decision.score);
}
async function identify(host, rows) {
  const task = host.task, ai = task.ai;
  rows = rows.filter((r) => clean(r.candidate.text) && host.eligible(r.candidate));
  if (!rows.length) return [];
  host.report("\u6B63\u5728\u5206\u6790\u5BA2\u6237\u9700\u6C42");
  const result = await host.ai("analyze", identifyRequest(ai, task.keywords, rows));
  return select(rows, result.decisions, ai.rules);
}

// runner/search-term.ts
async function searchTerm(host) {
  const task = host.task;
  if (task.source) return task.source;
  if (!task.ai || task.mode !== "keyword") throw Error("INVALID_JOB");
  host.report("\u6B63\u5728\u751F\u6210\u627E\u5BA2\u5173\u952E\u8BCD");
  const result = await host.ai("search", {
    target: clean(task.ai.target),
    instruction: "\u6839\u636E\u76EE\u6807\u5BA2\u6237\u53EF\u80FD\u89C2\u770B\u7684\u4F5C\u54C1\u63D0\u70BC\u4E00\u4E2A\u9002\u5408\u5E73\u53F0\u641C\u7D22\u7684\u4E2D\u6587\u77ED\u8BCD\uFF0C2 \u5230 12 \u4E2A\u5B57\uFF0C\u4FDD\u7559\u6838\u5FC3\u884C\u4E1A\u548C\u9700\u6C42\uFF0C\u4E0D\u5305\u542B\u4E2A\u4EBA\u4FE1\u606F\u3001\u6392\u9664\u6761\u4EF6\u3001\u6807\u70B9\u548C\u89E3\u91CA\u3002"
  });
  if (typeof result.term !== "string" || !result.term.trim() || result.term.length > 32 || clean(result.term) !== result.term)
    throw Error("AI_INVALID");
  host.recordTerm(result.term);
  return result.term;
}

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
function validateSource(chain, source, target) {
  const path = source.source_path;
  if (path.chain !== chain.id || path.mode !== chain.mode || path.subject.id !== (target ?? path.subject.id) || path.content.id !== source.external_item_id || path.content.url !== source.source_url || path.subject.id_kind !== chain.subjectKind || chain.mode === "live" !== (source.kind === "live_interaction"))
    throw new Error("PLATFORM_SOURCE_MISMATCH");
  sourceUrl(chain, path.subject.profile_url);
  sourceUrl(chain, source.source_url);
  if (chain.profileId(path.subject.profile_url) !== path.subject.id || (chain.mode === "live" ? chain.room(source.source_url) : chain.item(source.source_url)) !== source.external_item_id)
    throw new Error("PLATFORM_SOURCE_MISMATCH");
  if (chain.mode !== "keyword") {
    const xhsShort = chain.allowShortLiveEntry?.(path.entry);
    if (chain.mode === "peer" && chain.validatePeerEntry) chain.validatePeerEntry(path.entry);
    else if (!xhsShort) {
      if (chain.mode === "live") liveEntryUrl(chain, path.entry);
      else sourceUrl(chain, path.entry);
    }
    if (chain.mode === "peer" && !chain.validatePeerEntry && !chain.profileId(path.entry) || chain.mode === "live" && !xhsShort && chain.room(path.entry) !== source.external_item_id)
      throw new Error("PLATFORM_SOURCE_MISMATCH");
  }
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
function safeDetailResponseOrigin(origin2) {
  if (typeof origin2 !== "string" || origin2.length > 264) return void 0;
  if (origin2 === "null") return "opaque";
  try {
    const url = new URL(origin2);
    if (origin2 !== url.origin || !["https:", "http:"].includes(url.protocol)) return "other";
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
    const origin2 = fixedReason === "response-origin" ? safeDetailResponseOrigin(responseOrigin) : void 0;
    detailSourceFailures.set(error, {
      detail_source_reason: fixedReason,
      ...status !== void 0 && Number.isInteger(status) && status >= 100 && status <= 599 ? { http_status: status } : {},
      ...origin2 ? { detail_response_origin: origin2 } : {}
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
  const object7 = value !== null && typeof value === "object" && !Array.isArray(value) ? value : {};
  return { status_type: valueType(object7.status_code), data_type: valueType(object7.data) };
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
var CommentLookupPages = class {
  pagination = new CommentPagination(10);
  facts = [];
  roots = /* @__PURE__ */ new Set();
  pendingReplies = /* @__PURE__ */ new Map();
  primary(from, cursor, more, facts) {
    for (const accepted of this.pagination.observe(from, cursor, more, facts)) {
      this.facts.push(...accepted);
      for (const fact of accepted) {
        this.roots.add(fact.id);
        this.facts.push(...this.pendingReplies.get(fact.id) ?? []);
        this.pendingReplies.delete(fact.id);
      }
    }
    if (this.pagination.complete || this.pagination.limitReached) this.pendingReplies.clear();
  }
  replies(root, facts) {
    if (!root) return;
    const linked = facts.filter((fact) => fact.parent === root || fact.root === root);
    if (this.roots.has(root)) this.facts.push(...linked);
    else if (!this.pagination.complete && !this.pagination.limitReached && this.pendingReplies.size < 80)
      this.pendingReplies.set(
        root,
        [...this.pendingReplies.get(root) ?? [], ...linked].slice(-2e3)
      );
  }
  contains(id3) {
    return this.facts.some((fact) => fact.id === id3);
  }
  containsRoot(id3) {
    return id3 !== null && this.roots.has(id3);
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
function requireRecentPublication(value, now = Date.now()) {
  if (!recentPublication(value, now)) throw new Error("CONTENT_TIME_INELIGIBLE");
}
function requireContentTimePolicy(value) {
  const policy = value;
  if (policy?.version !== 1 || policy.days !== 180)
    throw new Error("CONTENT_TIME_POLICY_UNSUPPORTED");
}

// plugins/playwright-tools/src/types.ts
var object = (value) => value && typeof value === "object" && !Array.isArray(value) ? value : {};
var string = (...values2) => values2.find((value) => typeof value === "string" && value.trim()) ?? "";
var identifier = (...values2) => {
  const value = string(...values2);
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
        let post2;
        try {
          post2 = object(res.request().postDataJSON());
        } catch {
          post2 = Object.fromEntries(new URLSearchParams(res.request().postData() ?? ""));
        }
        const item = chain.commentRequestItem ? chain.commentRequestItem(url, post2) : identifier(
          url.searchParams.get("aweme_id"),
          url.searchParams.get("note_id"),
          url.searchParams.get("photoId"),
          post2.aweme_id,
          post2.note_id,
          post2.photoId,
          post2.photo_id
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
            res === openedUnlinked?.initialComments ? hostedSpec.first : hostedSpec.cursor(url, post2),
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
  const accepted = [];
  const drain = async () => {
    while ((queue.length || accepted.length) && (continuous || progress.scanned < limits.scans) && progress.confirmed < limits.target && (continuous || progress.events.length < 100) && runtime.remaining() > 1e3) {
      await check();
      if (limits.selectBatch && !accepted.length) {
        const first = queue[0].source.content.id;
        let size = 1;
        while (size < 20 && size < queue.length && queue[size].source.content.id === first) size++;
        accepted.push(...await limits.selectBatch(queue.splice(0, size)));
        await check();
        if (!accepted.length) continue;
      }
      const { candidate, source } = (limits.selectBatch ? accepted : queue).shift();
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
          let post2;
          try {
            post2 = object(response2.request().postDataJSON());
          } catch {
            post2 = Object.fromEntries(new URLSearchParams(req.postData() ?? ""));
          }
          return string(
            url.searchParams.get("keyword"),
            url.searchParams.get("query"),
            post2.keyword,
            post2.query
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

// plugins/playwright-tools/src/comment-target.ts
function commentTargetCounts(chain, target, observed, rows) {
  return {
    observed_comments: observed.length,
    target_facts: observed.filter((fact) => fact.id === target.id).length,
    matching_facts: new Set(
      observed.filter((fact) => fact.subject === target.subject && fact.text === target.text).map((fact) => fact.id)
    ).size,
    target_id_rows: rows.filter((row) => row.id === target.id).length,
    author_rows: rows.filter(
      (row) => row.links.some((link) => chain.profileId(link) === target.subject)
    ).length,
    text_rows: rows.filter((row) => row.text.includes(target.text)).length
  };
}
async function commentRows(candidates) {
  return candidates.evaluateAll(
    (elements) => elements.map((element) => {
      const walker = element.ownerDocument.createTreeWalker(
        element,
        NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT
      );
      let text3 = "";
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (node.nodeType === 3) text3 += node.textContent ?? "";
        else if (node.tagName === "IMG")
          text3 += node.getAttribute("alt") ?? "";
      }
      return {
        id: element.getAttribute("data-comment-id") ?? element.getAttribute("data-id") ?? element.id.replace(/^comment-/, ""),
        links: [...element.querySelectorAll("a[href]")].map(
          (link) => link.href
        ),
        text: text3
      };
    })
  );
}
function originalCommentIndex(chain, target, observed, rows, requireObserved = false) {
  const matchingFacts = new Set(
    observed.filter((value) => value.subject === target.subject && value.text === target.text).map((value) => value.id)
  );
  const matches = [];
  for (let index = 0; index < rows.length; index++) {
    const row = rows[index];
    const exact = row.id === target.id;
    const mapped = !row.id && matchingFacts.size === 1 && matchingFacts.has(target.id);
    if (!exact && !mapped) continue;
    const identityMatches = row.links.some((link) => chain.profileId(link) === target.subject) && row.text.includes(target.text);
    if (!identityMatches) {
      if (exact) throw new Error("PLATFORM_COMMENT_IDENTITY_MISMATCH");
      continue;
    }
    matches.push(index);
  }
  if (matches.length > 1) throw new Error("PLATFORM_COMMENT_UNCONFIRMED");
  if (requireObserved && !observed.some((fact) => fact.id === target.id)) return -1;
  return matches[0] ?? -1;
}

// plugins/playwright-tools/src/reply-input.ts
import { setTimeout as delay3 } from "node:timers/promises";

// plugins/playwright-tools/src/comment-fallback.ts
var SourceUnavailable = class extends Error {
};
var CommentUnavailable = class extends Error {
  constructor(reason, options) {
    super(`PLATFORM_COMMENT_${reason.toUpperCase()}_UNAVAILABLE`, options);
  }
};
function missingCommentError(target, observed) {
  if (observed.some(
    (fact) => fact.id === target.id && (fact.subject !== target.subject || fact.text !== target.text)
  ))
    return new Error("PLATFORM_COMMENT_IDENTITY_MISMATCH");
  if (new Set(
    observed.filter((fact) => fact.subject === target.subject && fact.text === target.text).map((fact) => fact.id)
  ).size > 1)
    return new Error("PLATFORM_COMMENT_UNCONFIRMED");
  return new CommentUnavailable("target");
}
function settledCommentError(error, target, observed) {
  if (!(error instanceof CommentUnavailable)) return error;
  const conflict = missingCommentError(target, observed);
  return conflict instanceof CommentUnavailable ? error : new Error(conflict.message, { cause: error });
}
function commentFallbackWork(chain, url, item) {
  if (!permittedPlatformUrl(chain.platform, url) || chain.item(url) !== item) return false;
  if (chain.platform !== "douyin") return true;
  const parsed = new URL(url);
  const modal = parsed.searchParams.getAll("modal_id");
  return parsed.origin === "https://www.douyin.com" && parsed.pathname.match(/^\/(?:video|note)\/(\d+)\/?$/)?.[1] === item && modal.length <= 1 && (modal.length === 0 || modal[0] === item);
}
function permitsCommentFallback(error, enabled, prepareStarted) {
  return enabled && !prepareStarted && (error instanceof SourceUnavailable || error instanceof CommentUnavailable);
}

// plugins/playwright-tools/src/reply-input.ts
async function replyInput(runtime, chain, list) {
  const visibleInput = runtime.page.locator(chain.replyInput).filter({ visible: true });
  const root = list?.locator("xpath=ancestor-or-self::*[not(self::body) and not(self::html)]").filter({ has: visibleInput }).last();
  const input = root ? root.locator(chain.replyInput).filter({ visible: true }) : visibleInput;
  const deadline = performance.now() + Math.min(3e3, runtime.remaining());
  do {
    await runtime.check();
    runtime.signal.throwIfAborted();
    if (runtime.remaining() <= 0) throw new Error("SEND_EXPIRED");
    if (list && await list.count() !== 1) throw new Error("PLATFORM_SELECTOR_AMBIGUOUS");
    if (root && chain.replyList && await root.locator(chain.replyList).filter({ visible: true }).count() > 1)
      throw new Error("PLATFORM_SELECTOR_AMBIGUOUS");
    const count = await input.count();
    if (count > 1) throw new Error("PLATFORM_SELECTOR_AMBIGUOUS");
    if (count === 1 && await input.isEditable()) return input;
    if (performance.now() >= deadline) break;
    await delay3(100, void 0, { signal: runtime.signal });
  } while (performance.now() < deadline);
  await runtime.check();
  runtime.signal.throwIfAborted();
  if (runtime.remaining() <= 0) throw new Error("SEND_EXPIRED");
  if (await input.count() > 1) throw new Error("PLATFORM_SELECTOR_AMBIGUOUS");
  throw new CommentUnavailable("input");
}

// plugins/playwright-tools/src/send-endpoint.ts
function matchesSendEndpoint(platform, url, endpoint) {
  if (!permittedPlatformUrl(platform, url.href)) return false;
  if (url.pathname === endpoint) return true;
  return platform === "douyin" && endpoint === "/aweme/v1/web/comment/publish/" && url.pathname === "/aweme/v1/web/comment/publish";
}

// plugins/playwright-tools/src/send-diagnostics.ts
function responseLength(value) {
  if (value === void 0) return "missing";
  if (!/^\d+$/.test(value)) return "invalid";
  const length = Number(value);
  if (!Number.isSafeInteger(length)) return "invalid";
  return length > 131072 ? "too-large" : length === 0 ? "zero" : "positive";
}
function networkFailure(value) {
  if (value === "net::ERR_ABORTED") return "aborted";
  if (value === "net::ERR_BLOCKED_BY_CLIENT" || value === "net::ERR_BLOCKED_BY_RESPONSE")
    return "blocked";
  if (value === "net::ERR_TIMED_OUT" || value === "net::ERR_CONNECTION_TIMED_OUT") return "timeout";
  if (value === "net::ERR_CONNECTION_CLOSED" || value === "net::ERR_CONNECTION_RESET" || value === "net::ERR_CONNECTION_REFUSED" || value === "net::ERR_INTERNET_DISCONNECTED" || value === "net::ERR_NAME_NOT_RESOLVED")
    return "connection";
  return "other";
}

// plugins/playwright-tools/src/comment-verification-continuation.ts
function commentVerificationContinuation(state) {
  if (state.platform !== "douyin" || state.path !== "original_comment" || state.risk !== "verification" || state.receiptObserved || !state.canWait || !state.canRestore)
    return "stop";
  return state.forwarded && !state.emptyResponseComplete ? "wait-only" : "continue";
}

// plugins/playwright-tools/src/send-intent-gate.ts
var SendIntentGate = class {
  active;
  retired = [];
  begin(matches) {
    if (this.active) return false;
    this.active = matches;
    return true;
  }
  accepts(request2) {
    return !!this.active?.(request2) && !this.retired.some((matches) => matches(request2));
  }
  retire(matches) {
    if (this.active !== matches) return;
    this.retired.push(matches);
    this.active = void 0;
  }
};

// plugins/playwright-tools/src/outreach-chain.ts
import { setTimeout as delay4 } from "node:timers/promises";
async function unique(locator) {
  if (await locator.count() !== 1) throw new Error("PLATFORM_SELECTOR_AMBIGUOUS");
  await locator.waitFor({ state: "visible", timeout: 3e3 });
  return locator;
}
function values(value, keys, depth = 0) {
  if (depth > 6) return [];
  const out = [];
  for (const [key, item] of Object.entries(object(value))) {
    if (keys.test(key) && (typeof item === "string" || typeof item === "number" && Number.isSafeInteger(item)))
      out.push(String(item));
    if (item && typeof item === "object") out.push(...values(item, keys, depth + 1));
  }
  return out;
}
function requestBody(req) {
  if (Buffer.byteLength(req.postData() ?? "") > 131072) return null;
  try {
    return req.postDataJSON();
  } catch {
    return Object.fromEntries(new URLSearchParams(req.postData() ?? ""));
  }
}
var sendGates = /* @__PURE__ */ new WeakMap();
async function post(chain, runtime, input, send, text3, target, comment, item, effect, path, reacquireReply) {
  if (!text3.trim() || text3.length > 2e3) throw new Error("PLATFORM_MESSAGE_INVALID");
  await runtime.check();
  if (runtime.remaining() <= 0) throw new Error("SEND_EXPIRED");
  const isComment = path !== "profile_private_message";
  await pauseCollectionInteraction(runtime, 1e3, 2e3, isComment ? "\u586B\u5199\u56DE\u590D\u524D" : "\u586B\u5199\u79C1\u4FE1\u524D");
  await (await unique(input)).fill(text3, { timeout: 3e3 });
  if (send) await unique(send);
  await pauseCollectionInteraction(runtime, 2e3, 6e3, "\u53D1\u9001\u524D");
  const endpoint = isComment ? chain.publishEndpoint : chain.dmEndpoint;
  const matchesRequest = (request2) => {
    if (request2.method() !== "POST") return false;
    const body = requestBody(request2);
    const texts = values(body, /^(text|content|message|msg)$/i);
    const ids = values(
      body,
      isComment ? /^(replyId|reply_id|commentId|comment_id|reply_to_comment_id|reply_to_reply_id|root_comment_id|target_comment_id)$/ : /^(to_user_id|receiver_id|receiverId|targetId|target_id|toUserId)$/
    );
    const items = values(body, /^(aweme_id|awemeId|note_id|noteId|photo_id|photoId)$/);
    return texts.includes(text3) && (!isComment || item != null && items.length > 0 && items.every((id3) => id3 === item)) && (isComment ? comment ? ids.length > 0 && ids.every((id3) => id3 === comment) : ids.every((id3) => !id3 || id3 === "0") : ids.some((id3) => target.includes(id3)));
  };
  const routeMatches = (url) => matchesSendEndpoint(chain.platform, url, endpoint);
  let attempted = false;
  let forwarded = false;
  let everForwarded = false;
  let emptyResponseRequest;
  let abortConfirmed = false;
  let aborting;
  let armed = false;
  let submittedRequest;
  let receiptDeadline = 0;
  const receiptBudget = () => Math.max(1, Math.min(receiptDeadline - Date.now(), runtime.remaining()));
  const observeSend = (value) => {
    try {
      runtime.observeSend?.(value);
    } catch {
    }
  };
  let rejectBlocked;
  let blocked;
  const resetBlocked = () => {
    blocked = new Promise((_resolve, reject) => {
      rejectBlocked = reject;
    });
    void blocked.catch(() => {
    });
  };
  resetBlocked();
  const guard = async (route) => {
    if (!armed) {
      await route.abort("blockedbyclient").catch(() => {
      });
      return;
    }
    armed = false;
    try {
      if (!receiptDeadline || attempted || !matchesRequest(route.request()))
        throw new Error("PLATFORM_SEND_REQUEST_MISMATCH");
      attempted = true;
      if (runtime.verificationPending?.()) throw new Error("PLATFORM_VERIFICATION_REQUIRED");
      await (runtime.checkNow ?? runtime.check)();
      runtime.signal.throwIfAborted();
      if (runtime.remaining() <= 0 || Date.now() >= receiptDeadline)
        throw new Error("SEND_EXPIRED");
      if (gate?.current !== guard) throw new Error("PLATFORM_SEND_RESULT_UNKNOWN");
      submittedRequest = route.request();
      await runtime.onSendSubmitted?.();
      await (runtime.checkNow ?? runtime.check)();
      if (runtime.verificationPending?.()) throw new Error("PLATFORM_VERIFICATION_REQUIRED");
      runtime.signal.throwIfAborted();
      if (runtime.remaining() <= 0 || Date.now() >= receiptDeadline)
        throw new Error("SEND_EXPIRED");
      if (gate?.current !== guard) throw new Error("PLATFORM_SEND_RESULT_UNKNOWN");
      forwarded = true;
      everForwarded = true;
      await route.fallback();
    } catch {
      attempted = true;
      aborting = (async () => {
        await route.abort("blockedbyclient");
        if (!forwarded) {
          if (!everForwarded) await runtime.onSendNotSubmitted?.();
          abortConfirmed = true;
        }
      })();
      try {
        await aborting;
      } catch {
      }
      rejectBlocked(new Error("PLATFORM_SEND_RESULT_UNKNOWN"));
    }
  };
  let gates = sendGates.get(runtime.page);
  if (!gates) sendGates.set(runtime.page, gates = /* @__PURE__ */ new Map());
  const gateKey = `${chain.platform}:${endpoint}`;
  let gate = gates.get(gateKey);
  if (!gate) {
    gate = { installed: Promise.resolve(), intents: new SendIntentGate() };
    const registered = gate;
    gates.set(gateKey, registered);
    registered.installed = runtime.page.route(routeMatches, async (route) => {
      if (!registered.intents.accepts(route.request()) || !registered.current) {
        await route.abort("blockedbyclient").catch(() => {
        });
        return;
      }
      await registered.current(route);
    }).then(() => {
    });
  }
  await gate.installed;
  if (!gate.intents.begin(matchesRequest)) throw new Error("PLATFORM_SEND_IN_PROGRESS");
  gate.current = guard;
  let requestState = "pending";
  const emptyResponseComplete = () => !!submittedRequest && emptyResponseRequest === submittedRequest && requestState === "finished";
  let failure;
  let receiptObserved = false;
  const requestFinished = (request2) => {
    if (request2 !== submittedRequest) return;
    requestState = "finished";
    observeSend({
      send_response_stage: "request",
      send_response_result: "observed",
      send_request_state: requestState
    });
  };
  const requestFailed = (request2) => {
    if (request2 !== submittedRequest) return;
    requestState = "failed";
    failure = networkFailure(request2.failure()?.errorText);
    observeSend({
      send_response_stage: "request",
      send_response_result: "observed",
      send_request_state: requestState,
      send_network_failure: failure
    });
  };
  runtime.page.on("requestfinished", requestFinished);
  runtime.page.on("requestfailed", requestFailed);
  let prepared = false;
  let recovering = false;
  try {
    for (; ; ) {
      try {
        if (recovering) {
          try {
            await aborting;
          } catch (error) {
            await runtime.waitForVerification();
            throw new Error("PLATFORM_SEND_RESULT_UNKNOWN", { cause: error });
          }
          if (everForwarded && !emptyResponseComplete() || attempted && !abortConfirmed && !emptyResponseComplete()) {
            await runtime.waitForVerification();
            throw new Error("PLATFORM_SEND_RESULT_UNKNOWN");
          }
          let restored = false;
          await runtime.waitForVerification(async () => {
            const fresh = await reacquireReply();
            await (await unique(fresh.input)).fill(text3, { timeout: 3e3 });
            if (fresh.send) await unique(fresh.send);
            await (runtime.checkNow ?? runtime.check)();
            input = fresh.input;
            send = fresh.send;
            restored = true;
          });
          runtime.signal.throwIfAborted();
          if (!restored) throw new Error("PLATFORM_SEND_RESULT_UNKNOWN");
          submittedRequest = void 0;
          emptyResponseRequest = void 0;
          requestState = "pending";
          failure = void 0;
          receiptDeadline = 0;
          resetBlocked();
          attempted = false;
          forwarded = false;
          abortConfirmed = false;
          aborting = void 0;
          recovering = false;
        }
        await (runtime.checkNow ?? runtime.check)();
        if (!prepared) {
          await effect.prepare();
          prepared = true;
        }
        await (runtime.checkNow ?? runtime.check)();
        runtime.signal.throwIfAborted();
        if (runtime.remaining() <= 0) throw new Error("RUNTIME_LIMIT_REACHED");
        if (attempted) throw new Error("PLATFORM_SEND_RESULT_UNKNOWN");
        receiptDeadline = Date.now() + Math.min(1e4, runtime.remaining());
        const pending = runtime.page.waitForResponse(
          (response2) => {
            if (!routeMatches(new URL(response2.url()))) return false;
            return response2.request() === submittedRequest && matchesRequest(response2.request());
          },
          { timeout: receiptBudget() }
        );
        void pending.catch(() => {
        });
        runtime.signal.throwIfAborted();
        if (runtime.remaining() <= 0 || Date.now() >= receiptDeadline)
          throw new Error("PLATFORM_SEND_RESULT_UNKNOWN");
        armed = true;
        if (send) await send.click({ timeout: Math.min(3e3, receiptBudget()) });
        else await input.press("Enter", { timeout: Math.min(3e3, receiptBudget()) });
        const response = await boundedOperation(
          Promise.race([pending, blocked]),
          receiptBudget(),
          "PLATFORM_SEND_RESULT_UNKNOWN",
          runtime.signal
        );
        const mime = (response.headers()["content-type"] ?? "").split(";")[0].trim().toLowerCase();
        const responseContentType = !mime ? "missing" : mime === "application/json" || mime.endsWith("+json") ? "json" : mime === "text/html" ? "html" : mime.startsWith("text/") ? "text" : mime === "application/octet-stream" ? "binary" : "other";
        observeSend({
          send_response_stage: "headers",
          send_response_result: "observed",
          http_status: response.status(),
          response_content_type: responseContentType,
          response_length: responseLength(response.headers()["content-length"]),
          response_from_service_worker: response.fromServiceWorker(),
          request_redirected: response.request().redirectedFrom() !== null,
          send_request_state: requestState
        });
        if (response.status() !== 200 || Number(response.headers()["content-length"] ?? 0) > 131072)
          throw new Error("PLATFORM_SEND_RESULT_UNKNOWN");
        let bytes;
        try {
          bytes = await boundedOperation(
            response.body(),
            receiptBudget(),
            "PLATFORM_SEND_RESULT_UNKNOWN",
            runtime.signal
          );
        } catch {
          observeSend({
            send_response_stage: "body",
            send_response_result: "read-failed",
            send_request_state: requestState,
            send_network_failure: failure
          });
          throw new Error("PLATFORM_SEND_RESULT_UNKNOWN");
        }
        observeSend({
          send_response_stage: "body",
          send_response_result: bytes.length ? "observed" : "empty",
          response_bytes: bytes.length,
          send_request_state: requestState,
          send_network_failure: failure
        });
        if (bytes.length > 131072) throw new Error("PLATFORM_SEND_RESULT_UNKNOWN");
        if (bytes.length === 0 && responseContentType === "json" && !response.fromServiceWorker() && response.request().redirectedFrom() === null)
          emptyResponseRequest = response.request();
        let body;
        try {
          body = JSON.parse(bytes.toString("utf8"));
        } catch {
          observeSend({ send_response_stage: "parse", send_response_result: "invalid-json" });
          throw new Error("PLATFORM_SEND_RESULT_UNKNOWN");
        }
        const receipt = chain.accepted(body, isComment ? "comment" : "private");
        observeSend({
          send_response_stage: "accept",
          send_response_result: receipt ? "observed" : "no-receipt",
          receipt_present: !!receipt
        });
        if (!receipt) throw new Error("PLATFORM_SEND_RESULT_UNKNOWN");
        receiptObserved = true;
        await effect.verify(receipt, path);
        observeSend({
          send_response_stage: "verify",
          send_response_result: "verified",
          receipt_present: true
        });
        return receipt;
      } catch (error) {
        armed = false;
        if (recovering) throw error;
        if (!receiptObserved && (recovering || attempted || submittedRequest || runtime.verificationPending?.())) {
          const until = Date.now() + Math.min(runtime.waitForVerification ? 8e3 : 1500, runtime.remaining());
          let result = "skipped_budget";
          while (runtime.remaining() > 0) {
            if (runtime.signal.aborted) {
              result = "cancelled";
              break;
            }
            try {
              await boundedOperation(
                runtime.verificationPending?.() ? Promise.reject(new Error("PLATFORM_VERIFICATION_REQUIRED")) : (runtime.checkNow ?? runtime.check)(),
                Math.max(1, Math.min(3e3, runtime.remaining())),
                "SEND_RISK_OBSERVATION_TIMEOUT",
                runtime.signal
              );
              result = "clear";
              if (Date.now() >= until) break;
              await delay4(Math.min(100, Math.max(0, until - Date.now())), void 0, {
                signal: runtime.signal
              });
            } catch (checkError) {
              if (runtime.waitForVerification && !runtime.signal.aborted && checkError instanceof Error && /RISK_OBSERVATION_TIMEOUT/.test(checkError.message) && runtime.remaining() > 0) {
                result = "unavailable";
                await delay4(100, void 0, { signal: runtime.signal });
                continue;
              }
              result = runtime.signal.aborted ? "cancelled" : checkError instanceof Error && checkError.message === "PLATFORM_VERIFICATION_REQUIRED" ? "verification" : "unavailable";
              break;
            }
          }
          observeSend({
            send_response_stage: "risk",
            send_response_result: "observed",
            send_risk_observation: result,
            send_request_state: requestState,
            send_network_failure: failure
          });
          const continuation = commentVerificationContinuation({
            platform: chain.platform,
            path,
            risk: result,
            receiptObserved,
            canWait: !!runtime.waitForVerification,
            canRestore: !!reacquireReply,
            forwarded: everForwarded,
            emptyResponseComplete: emptyResponseComplete()
          });
          if (continuation === "wait-only") {
            await runtime.waitForVerification();
            throw new Error("PLATFORM_SEND_RESULT_UNKNOWN", { cause: error });
          }
          if (continuation === "continue") {
            recovering = true;
            continue;
          }
        }
        throw error;
      }
    }
  } finally {
    armed = false;
    gate.intents.retire(matchesRequest);
    if (gate.current === guard) gate.current = void 0;
    runtime.page.off("requestfinished", requestFinished);
    runtime.page.off("requestfailed", requestFailed);
  }
}
async function deleted(runtime) {
  return await runtime.page.getByText(/^(作品已删除|视频已删除|笔记已删除|该内容无法展示|该作品已不存在|直播已结束)$/).count() > 0;
}
async function originalComment(chain, runtime, source, text3, effect) {
  if (source.kind !== "comment" || !source.external_comment_id)
    throw new SourceUnavailable("PLATFORM_SOURCE_NOT_COMMENT");
  const { page } = runtime;
  await runtime.check();
  const current = runtime.openVideoComments;
  if (current && (current.item !== source.external_item_id || !current.facts.some(
    (fact) => fact.id === source.external_comment_id && fact.subject === source.source_path.subject.id && fact.text === source.text
  )))
    throw new Error("PLATFORM_COMMENT_UNCONFIRMED");
  const lookupReserveMs = 13e3;
  const lookup = !current && chain.commentPagination ? new CommentLookupPages() : null;
  const pagination = lookup?.pagination;
  const observed = current ? [...current.facts] : lookup?.facts ?? [];
  const captures = /* @__PURE__ */ new Set();
  let acceptingCaptures = true;
  const capture = (response) => {
    const url = new URL(response.url());
    if (!permittedPlatformUrl(chain.platform, url.href) || !chain.comments.includes(url.pathname) || response.status() !== 200)
      return;
    const body = object(requestBody(response.request()));
    const item = string(
      url.searchParams.get("aweme_id"),
      url.searchParams.get("note_id"),
      url.searchParams.get("photoId"),
      body.aweme_id,
      body.note_id,
      body.photoId
    );
    if (item !== source.external_item_id) return;
    const pending = (async () => {
      const bytes = await boundedOperation(
        response.body(),
        Math.min(3e3, runtime.remaining()),
        "PLATFORM_COMMENT_UNCONFIRMED",
        runtime.signal
      );
      if (!acceptingCaptures || bytes.length > 2e6) return;
      let value;
      try {
        value = JSON.parse(bytes.toString("utf8"));
      } catch {
        return;
      }
      const envelope = object(value), data = object(envelope.data);
      if (!Array.isArray(chain.commentList(envelope, data)) || envelope.status_code !== void 0 && envelope.status_code !== 0 || envelope.success === false || typeof envelope.code === "number" && envelope.code !== 0 || chain.acceptCommentEnvelope?.(envelope) === false)
        return;
      const facts = chain.parse(value, item);
      if (!lookup) observed.push(...facts);
      else if (url.pathname === chain.commentPagination?.endpoint)
        lookup.primary(
          url.searchParams.get("cursor"),
          envelope.cursor ?? data.cursor,
          envelope.has_more ?? data.has_more,
          facts
        );
      else lookup.replies(url.searchParams.get("comment_id"), facts);
    })().catch(() => {
    }).finally(() => captures.delete(pending));
    captures.add(pending);
  };
  if (!current) page.on("response", capture);
  let stage = "navigation";
  const observe = (state, error) => {
    try {
      runtime.observeOutreach?.(stage, state, error);
    } catch {
    }
  };
  const advance = (next) => {
    observe("success");
    stage = next;
    observe("begin");
  };
  observe("begin");
  try {
    if (!current) {
      await page.goto(source.source_url, { waitUntil: "domcontentloaded", timeout: 1e4 });
      await pauseCollectionInteraction(runtime, 1e3, 2e3, "\u8BFB\u53D6\u8BC4\u8BBA\u524D");
    }
    await runtime.check();
    if (await deleted(runtime)) throw new SourceUnavailable("PLATFORM_SOURCE_UNAVAILABLE");
    if (!permittedPlatformUrl(chain.platform, page.url()) || chain.item(page.url()) !== source.external_item_id)
      throw new Error("PLATFORM_SOURCE_IDENTITY_MISMATCH");
    advance("panel");
    if (!current && chain.replyList && chain.openComments) {
      await chain.openComments(runtime, source.external_item_id);
    } else if (!current && chain.commentButton) {
      const button = page.locator(chain.commentButton).filter({ visible: true });
      if (await button.count() === 1) {
        await pauseCollectionInteraction(runtime, 500, 1500, "\u52A0\u8F7D\u8BC4\u8BBA");
        await button.click({ timeout: 2e3 });
        await pauseCollectionInteraction(runtime, 1e3, 2e3, "\u52A0\u8F7D\u8BC4\u8BBA");
      }
    }
    const list = chain.replyList ? page.locator(chain.replyList).filter({ visible: true }) : void 0;
    const waitForRows = async (locator, reason, timeout) => {
      try {
        await locator.first().waitFor({ state: "visible", timeout });
      } catch (error) {
        if (!(error instanceof Error) || error.name !== "TimeoutError") throw error;
        await runtime.check();
        runtime.signal.throwIfAborted();
        if (runtime.remaining() <= 0) throw new Error("SEND_EXPIRED", { cause: error });
        if (await locator.count() === 0) {
          if (pagination && !pagination.complete)
            throw new Error("PLATFORM_COMMENT_UNCONFIRMED", { cause: error });
          throw new CommentUnavailable(reason, { cause: error });
        }
        throw error;
      }
    };
    if (list) {
      await waitForRows(list, "panel", 3500);
      await unique(list);
    }
    advance("rows");
    const candidates = (list ?? page).locator(chain.replyRow).filter({ visible: true });
    await waitForRows(candidates, "rows", 5e3);
    let matchedIndex = -1;
    let stalled = 0;
    let previous = "";
    let previousPages = -1;
    let moved = true;
    let rewound = false;
    let limitDeadline;
    const lookupOperation = (operation) => {
      runtime.signal.throwIfAborted();
      const remaining2 = Math.min(
        3e3,
        runtime.remaining() - lookupReserveMs,
        limitDeadline === void 0 ? Infinity : limitDeadline - performance.now()
      );
      if (remaining2 <= 0) throw new Error("PLATFORM_COMMENT_UNCONFIRMED");
      return boundedOperation(
        operation(),
        remaining2,
        "PLATFORM_COMMENT_UNCONFIRMED",
        runtime.signal
      );
    };
    while (true) {
      runtime.signal.throwIfAborted();
      if (runtime.remaining() <= lookupReserveMs) throw new Error("SEND_EXPIRED");
      await lookupOperation(() => Promise.all(captures));
      if (pagination?.limitReached && limitDeadline === void 0)
        limitDeadline = performance.now() + Math.min(3e3, runtime.remaining() - lookupReserveMs);
      await runtime.check();
      await lookupOperation(() => (runtime.checkNow ?? runtime.check)());
      if (list && await lookupOperation(() => list.count()) !== 1)
        throw new Error("PLATFORM_SELECTOR_AMBIGUOUS");
      const rows = await lookupOperation(() => commentRows(candidates));
      matchedIndex = originalCommentIndex(
        chain,
        {
          id: source.external_comment_id,
          subject: source.source_path.subject.id,
          text: source.text
        },
        observed,
        rows,
        current !== void 0 || lookup !== null
      );
      try {
        runtime.observeReply?.(rows.length, matchedIndex >= 0, {
          ...commentTargetCounts(
            chain,
            {
              id: source.external_comment_id,
              subject: source.source_path.subject.id,
              text: source.text
            },
            observed,
            rows
          ),
          ...pagination ? { comment_pages: pagination.pages, comment_page_limit: 10 } : {}
        });
      } catch {
      }
      if (matchedIndex >= 0) break;
      if (current && list && !rewound) {
        rewound = true;
        const didRewind = await lookupOperation(
          () => list.evaluate((owner, selector) => {
            for (let el = owner; el && el !== document.body; el = el.parentElement) {
              if (el === document.documentElement || selector && [...el.querySelectorAll(selector)].some((list2) => list2 !== owner))
                break;
              if (el.scrollTop <= 0 || !/^(auto|scroll)$/.test(getComputedStyle(el).overflowY))
                continue;
              el.scrollTop = 0;
              return true;
            }
            return false;
          }, chain.replyList)
        );
        if (didRewind) {
          await lookupOperation(() => pauseInteraction(runtime, 100, 100));
          continue;
        }
      }
      if (pagination?.limitReached) {
        if (lookup?.contains(source.external_comment_id) || lookup?.containsRoot(
          source.source_path.root_comment_id ?? source.external_parent_comment_id
        )) {
          await lookupOperation(() => pauseInteraction(runtime, 100, 100));
          continue;
        }
        break;
      }
      const signature = JSON.stringify(rows);
      const pages = pagination?.pages ?? observed.length;
      stalled = signature === previous && pages === previousPages && !moved ? stalled + 1 : 0;
      previous = signature;
      previousPages = pages;
      if (stalled >= 3) {
        if (pagination && !pagination.complete) throw new Error("PLATFORM_COMMENT_UNCONFIRMED");
        break;
      }
      if (runtime.remaining() <= lookupReserveMs) throw new Error("SEND_EXPIRED");
      await pauseCollectionInteraction(runtime, 500, 1500, "\u52A0\u8F7D\u8BC4\u8BBA");
      moved = chain.commentPagination ? await chain.commentPagination.scroll(runtime, source.external_item_id) : await candidates.count() > 0 && await candidates.last().evaluate((element, listSelector) => {
        const owner = listSelector ? element.closest(listSelector) : null;
        if (listSelector && !owner) return false;
        for (let parent = element.parentElement; parent; parent = parent.parentElement) {
          if (listSelector) {
            if (parent === document.body || parent === document.documentElement) break;
            if (owner && parent.contains(owner) && [...parent.querySelectorAll(listSelector)].some((list2) => list2 !== owner))
              break;
          }
          if (!/^(auto|scroll)$/.test(getComputedStyle(parent).overflowY) || parent.scrollHeight <= parent.clientHeight + 1)
            continue;
          const before = parent.scrollTop;
          parent.scrollTop += Math.max(100, Math.floor(parent.clientHeight * 0.8));
          return parent.scrollTop > before;
        }
        return false;
      }, chain.replyList);
      await pauseCollectionInteraction(runtime, 1e3, 2e3, "\u52A0\u8F7D\u8BC4\u8BBA");
    }
    if (matchedIndex < 0)
      throw missingCommentError(
        {
          id: source.external_comment_id,
          subject: source.source_path.subject.id,
          text: source.text
        },
        observed
      );
    advance("target");
    await pauseCollectionInteraction(runtime, 500, 1500, "\u52A0\u8F7D\u8BC4\u8BBA");
    const target = {
      id: source.external_comment_id,
      subject: source.source_path.subject.id,
      text: source.text
    };
    const assertSource = () => {
      runtime.signal.throwIfAborted();
      if (runtime.remaining() <= 0) throw new Error("SEND_EXPIRED");
      if (!permittedPlatformUrl(chain.platform, page.url()) || chain.item(page.url()) !== source.external_item_id)
        throw new Error("PLATFORM_SOURCE_IDENTITY_MISMATCH");
    };
    const verifyTarget = async (selected, restoring = false) => {
      await (restoring ? (runtime.checkNow ?? runtime.check)() : runtime.check());
      const deadline = performance.now() + 3e3;
      const bounded2 = (operation) => {
        assertSource();
        const remaining2 = Math.min(deadline - performance.now(), runtime.remaining());
        if (remaining2 <= 0) throw new Error("PLATFORM_COMMENT_UNCONFIRMED");
        return boundedOperation(
          operation(),
          remaining2,
          "PLATFORM_COMMENT_UNCONFIRMED",
          runtime.signal
        );
      };
      await bounded2(() => (runtime.checkNow ?? runtime.check)());
      if (list && await bounded2(() => list.count()) !== 1)
        throw new Error("PLATFORM_SELECTOR_AMBIGUOUS");
      await bounded2(() => Promise.all(captures));
      const rows = await bounded2(() => commentRows(candidates));
      const index = originalCommentIndex(chain, target, observed, rows);
      if (index < 0 || selected !== void 0 && index !== selected)
        throw new Error("PLATFORM_COMMENT_UNCONFIRMED");
      if (selected !== void 0 && originalCommentIndex(
        chain,
        target,
        observed,
        await bounded2(() => commentRows(candidates.nth(selected)))
      ) !== 0)
        throw new Error("PLATFORM_COMMENT_UNCONFIRMED");
      assertSource();
      if (performance.now() >= deadline) throw new Error("PLATFORM_COMMENT_UNCONFIRMED");
      return index;
    };
    matchedIndex = await verifyTarget();
    advance("reply");
    const row = candidates.nth(matchedIndex);
    let reply = row.locator(chain.replyControl);
    if (chain.resolveReplyControl) {
      const { locator, ...counts } = await boundedOperation(
        chain.resolveReplyControl(row, chain),
        Math.min(3e3, runtime.remaining()),
        "PLATFORM_COMMENT_UNCONFIRMED",
        runtime.signal
      );
      reply = locator;
      try {
        runtime.observeReplyControl?.({
          observation_status: "observed",
          reply_observation: "selection",
          ...counts
        });
      } catch {
      }
    }
    assertSource();
    if (await reply.count() === 0) throw new CommentUnavailable("reply");
    await boundedOperation(
      unique(reply),
      Math.min(3e3, runtime.remaining()),
      "PLATFORM_COMMENT_UNCONFIRMED",
      runtime.signal
    );
    await verifyTarget(matchedIndex);
    assertSource();
    const clickTimeout = Math.min(3e3, runtime.remaining());
    if (clickTimeout <= 0) throw new Error("SEND_EXPIRED");
    try {
      await boundedOperation(
        reply.click({ timeout: Math.max(1, clickTimeout - Math.min(50, clickTimeout / 2)) }),
        clickTimeout,
        "PLATFORM_COMMENT_REPLY_TIMEOUT",
        runtime.signal
      );
    } catch (error) {
      if (runtime.observeReplyControl && !runtime.signal.aborted && runtime.remaining() > 0) {
        try {
          const fields = await boundedOperation(
            reply.evaluateAll((elements) => {
              const element = elements.length === 1 ? elements[0] : null;
              if (!element) return { reply_controls: elements.length };
              const rect = element.getBoundingClientRect();
              const style = getComputedStyle(element);
              const x = rect.left + rect.width / 2;
              const y = rect.top + rect.height / 2;
              const hit = document.elementFromPoint(x, y);
              return {
                reply_controls: elements.length,
                reply_connected: element.isConnected,
                reply_visible: style.visibility !== "hidden" && style.display !== "none" && rect.width > 0 && rect.height > 0,
                reply_disabled: element.matches(":disabled") || element.getAttribute("aria-disabled") === "true",
                reply_in_viewport: x >= 0 && y >= 0 && x < innerWidth && y < innerHeight,
                reply_hit_target: hit !== null && (hit === element || element.contains(hit))
              };
            }),
            Math.min(250, runtime.remaining()),
            "PLATFORM_REPLY_OBSERVATION_TIMEOUT",
            runtime.signal
          );
          runtime.observeReplyControl({ observation_status: "observed", ...fields });
        } catch {
          try {
            runtime.observeReplyControl({ observation_status: "unavailable" });
          } catch {
          }
        }
      }
      throw error;
    }
    advance("input");
    const input = await replyInput(runtime, chain, list);
    await verifyTarget(matchedIndex);
    advance("send");
    const receipt = await post(
      chain,
      runtime,
      input,
      chain.replySend ? page.locator(chain.replySend).filter({ visible: true }) : null,
      text3,
      [source.source_path.subject.id],
      source.external_comment_id,
      source.external_item_id,
      effect,
      "original_comment",
      async () => {
        const index = await verifyTarget(void 0, true);
        const row2 = candidates.nth(index);
        const reply2 = chain.resolveReplyControl ? (await boundedOperation(
          chain.resolveReplyControl(row2, chain),
          Math.min(3e3, runtime.remaining()),
          "PLATFORM_COMMENT_UNCONFIRMED",
          runtime.signal
        )).locator : row2.locator(chain.replyControl);
        await unique(reply2);
        await verifyTarget(index, true);
        await boundedOperation(
          reply2.click({ timeout: Math.max(1, Math.min(2950, runtime.remaining())) }),
          Math.min(3e3, runtime.remaining()),
          "PLATFORM_COMMENT_REPLY_TIMEOUT",
          runtime.signal
        );
        const input2 = await replyInput(
          { ...runtime, check: runtime.checkNow ?? runtime.check },
          chain,
          list
        );
        await verifyTarget(index, true);
        return {
          input: input2,
          send: chain.replySend ? page.locator(chain.replySend).filter({ visible: true }) : null
        };
      }
    );
    observe("success");
    return receipt;
  } catch (error) {
    page.off("response", capture);
    if (error instanceof CommentUnavailable)
      await boundedOperation(
        Promise.allSettled(captures),
        Math.min(3e3, runtime.remaining()),
        "PLATFORM_COMMENT_UNCONFIRMED",
        runtime.signal
      );
    const failure = settledCommentError(
      error,
      {
        id: source.external_comment_id,
        subject: source.source_path.subject.id,
        text: source.text
      },
      observed
    );
    observe("failed", failure);
    throw failure;
  } finally {
    acceptingCaptures = false;
    page.off("response", capture);
  }
}
async function profileMessage(chain, runtime, source, text3, effect) {
  if (runtime.profileMessage) return runtime.profileMessage(source, text3, effect);
  if (chain.requiresPrivateMessageAdapter) throw new Error("ADAPTER_CAPABILITY_UNAVAILABLE");
  const profile = source.source_path.subject;
  await runtime.check();
  if (!permittedPlatformUrl(chain.platform, profile.profile_url) || chain.profileId(profile.profile_url) !== profile.id)
    throw new Error("PLATFORM_RECIPIENT_UNCONFIRMED");
  await runtime.page.goto(profile.profile_url, { waitUntil: "domcontentloaded", timeout: 1e4 });
  await pauseCollectionInteraction(runtime, 1e3, 2e3, "\u6253\u5F00\u79C1\u4FE1\u524D");
  await runtime.check();
  if (chain.profileId(runtime.page.url()) !== profile.id || await deleted(runtime))
    throw new Error("PLATFORM_RECIPIENT_UNCONFIRMED");
  await pauseCollectionInteraction(runtime, 500, 1500, "\u6253\u5F00\u79C1\u4FE1\u524D");
  await (await unique(runtime.page.locator(chain.dmButton).filter({ visible: true }))).click({ timeout: 3e3 });
  await pauseCollectionInteraction(runtime, 1e3, 2e3, "\u6253\u5F00\u79C1\u4FE1\u524D");
  const recipient = runtime.page.locator("[data-recipient-id], [data-conversation-user-id]").filter({ visible: true });
  const identities = await recipient.evaluateAll(
    (elements) => elements.map(
      (element) => element.getAttribute("data-recipient-id") ?? element.getAttribute("data-conversation-user-id")
    )
  );
  if (identities.length !== 1 || ![profile.id, profile.uid].includes(identities[0] ?? void 0))
    throw new Error("PLATFORM_RECIPIENT_UNCONFIRMED");
  return post(
    chain,
    runtime,
    runtime.page.locator(chain.dmInput).filter({ visible: true }),
    chain.dmSend ? runtime.page.locator(chain.dmSend).filter({ visible: true }) : null,
    text3,
    [profile.id, ...profile.uid ? [profile.uid] : []],
    null,
    null,
    effect,
    "profile_private_message"
  );
}
async function outreachChain(chain, runtime, source, mode, text3, fallback, effect, assertSourceContract) {
  assertSourceContract(source);
  validateSource(chain, source);
  if (mode === "comment_reply") requireRecentPublication(source.source_path.published_at);
  let prepareStarted = false;
  let prepared = false;
  let settled = false;
  const guarded = {
    prepare: async () => {
      if (prepareStarted) throw new Error("PLATFORM_SEND_RESULT_UNKNOWN");
      if (mode === "comment_reply") requireRecentPublication(source.source_path.published_at);
      prepareStarted = true;
      await effect.prepare();
      prepared = true;
    },
    verify: async (id3, path) => {
      if (!prepared || settled) throw new Error("PLATFORM_SEND_RESULT_UNKNOWN");
      await effect.verify(id3, path);
      settled = true;
    },
    ...effect.reject ? {
      reject: async (proof) => {
        if (!prepared || settled) throw new Error("PLATFORM_SEND_RESULT_UNKNOWN");
        await effect.reject(proof);
        settled = true;
      }
    } : {}
  };
  if (mode === "private_message")
    return {
      id: await profileMessage(chain, runtime, source, text3, guarded),
      path: "profile_private_message"
    };
  if (mode !== "comment_reply") throw new Error("PLATFORM_ACTION_INVALID");
  if (chain.mode === "live") throw new Error("PLATFORM_ACTION_INVALID");
  try {
    return {
      id: await originalComment(chain, runtime, source, text3, guarded),
      path: "original_comment"
    };
  } catch (error) {
    if (runtime.openVideoComments || !permitsCommentFallback(error, fallback.enabled, prepareStarted))
      throw error;
    await runtime.check();
    runtime.signal.throwIfAborted();
    if (runtime.remaining() <= 0) throw new Error("SEND_EXPIRED", { cause: error });
    assertSourceContract(source);
    validateSource(chain, source);
    if (error instanceof CommentUnavailable && !commentFallbackWork(chain, runtime.page.url(), source.external_item_id))
      throw new Error("PLATFORM_SOURCE_IDENTITY_MISMATCH", { cause: error });
    const observe = (state, failure) => {
      try {
        runtime.observeOutreach?.("fallback", state, failure);
      } catch {
      }
    };
    observe("begin");
    try {
      const id3 = await profileMessage(chain, runtime, source, fallback.text, guarded);
      observe("success");
      return { id: id3, path: "profile_private_message" };
    } catch (failure) {
      observe("failed", failure);
      throw failure;
    }
  }
}

// plugins/playwright-tools/src/crawler.ts
function createCrawler(platform, definitions) {
  const chains = Object.freeze({
    keyword: definitions.keyword,
    peer: definitions.peer,
    live: definitions.live
  });
  function chain(mode) {
    if (!Object.hasOwn(chains, mode)) throw new Error("PLATFORM_CHAIN_INVALID");
    return chains[mode];
  }
  return Object.freeze({
    platform,
    chains,
    chain,
    collect: (mode, ...args) => collectChain(chain(mode), ...args),
    outreach: (chainMode, ...args) => outreachChain(chain(chainMode), ...args)
  });
}

// plugins/playwright-tools/src/hosted-comments.ts
function hostedComments(options) {
  return {
    endpoint: options.endpoint,
    first: options.first,
    cursor: (url, post2) => String(url.searchParams.get(options.cursor) ?? post2[options.cursor] ?? "__missing_cursor__"),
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

// plugins/playwright-tools/src/outreach-types.ts
function sendRejection(value) {
  if (!value || typeof value !== "object") return null;
  const row = value;
  if (typeof row.client_id !== "string" || !row.client_id || row.client_id.length > 256 || typeof row.provider_status !== "number" || ![1, 2, 3, 4, 5].includes(row.provider_status) || row.check_code !== null && (typeof row.check_code !== "string" || !/^[0-9]{1,16}$/.test(row.check_code)))
    return null;
  return {
    client_id: row.client_id,
    provider_status: row.provider_status,
    check_code: row.check_code
  };
}

// runner/release.ts
function applyRelease(base3, frame) {
  const { flow, selectors } = frame.scripts;
  if (flow.mode !== base3.mode || !Number.isSafeInteger(frame.scriptVersion) || frame.scriptVersion < 1)
    throw Error("SCRIPT_INVALID");
  const keys = base3.mode === "keyword" ? ["search", "cards", "commentButton"] : base3.mode === "peer" ? ["cards", "commentButton"] : ["liveRows", "liveUser", "liveText"];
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
  const chain = { ...base3 };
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
  if (base3.mode === "live" && chain.renderedLive) {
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
import { setTimeout as delay5 } from "node:timers/promises";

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
    const user3 = object2(payload.user);
    if (user3?.guest || user3?.is_guest) return null;
    id3 = user3?.uid;
    name = user3?.nickname;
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
  const user3 = record(
    root.userProfile ?? data.userProfile ?? root.user ?? data.user ?? root.data ?? root
  );
  const current = record(user3.profile ?? user3.user ?? user3);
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
    const user4 = entry.user;
    return user4?.user ?? user4?.info ?? null;
  };
  let user3;
  try {
    const parsed = JSON.parse(raw.replace(/^\d+:/, "").replace(/\n+/g, ""));
    user3 = Array.isArray(parsed) ? parsed.flat(1).map(pick).find(Boolean) : pick(parsed);
  } catch {
    try {
      user3 = JSON.parse(decodeURIComponent(raw))?.app?.user?.info;
    } catch {
      return null;
    }
  }
  if (!user3 || typeof user3 !== "object") return null;
  const value = user3;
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
      const user3 = record(await this.page.evaluate(readDouyinSelfPage));
      this.check();
      const id3 = text2(user3.uid), name = text2(user3.nickname, 200);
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
  const navigate = () => page.goto(authorizationUrls[platform], {
    waitUntil: "domcontentloaded",
    timeout: Math.max(1, Math.min(openTimeout, deadline - Date.now()))
  });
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
        if (error instanceof Error && error.message.includes("Execution context was destroyed")) return null;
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
        if (++missing >= 10 && attempts < 2 && (platform === "douyin" || (await page.context().cookies(authorizationUrls[platform])).some((c) => c.name === "userId"))) {
          attempts++;
          missing = 0;
          probe.invalidate();
          await navigate();
        }
      } else missing = 0;
      await delay5(700, void 0, { signal });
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
  const user3 = id(owner.userId ?? owner.user_id);
  if (owner.eid !== void 0 && eid !== webEid || (owner.userId !== void 0 || owner.user_id !== void 0) && user3 !== webUserId)
    return null;
  return eid === webEid || user3 === webUserId || live === webUserId ? live : null;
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
import { setTimeout as delay6 } from "node:timers/promises";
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
      await delay6(500, void 0, { signal });
    }
  } finally {
    await guard.dispose();
  }
}

// runner/reply-strategy.ts
function strategy(ai, d) {
  if (d.match !== "yes") return null;
  const rule = ai.rules[d.scenario - 1];
  if (!rule && ai.strict) return null;
  const examples = (rule?.examples ?? "").split("\n").map((s) => s.trim()).filter(Boolean);
  if (rule?.fixed && !examples.length) throw Error("AI_INVALID");
  return {
    goal: ai.goal,
    keywords: ai.keywords,
    forbidden: ai.forbidden,
    demand: d.demand,
    scenario: rule?.condition ?? "",
    instruction: rule?.goal ?? "",
    examples,
    fixed: rule?.fixed ? examples[0] : null
  };
}

// runner/reply-check.ts
function checkReply(text3, forbidden) {
  if (typeof text3 !== "string" || !text3.trim() || Array.from(text3.trim()).length > 100 || /[\u0000-\u001f]|https?:\/\/|\d{7,}|包教包会|保证收益|保证赚钱|<think>|^`{3}/iu.test(text3) || forbidden.toLowerCase().split(/[,，、\n]/).some((word) => word.trim() && text3.toLowerCase().includes(word.trim())))
    throw Error("REPLY_BLOCKED");
  return text3.trim();
}

// runner/answer.ts
var instruction2 = `\u4F9D\u7167 persona.goal \u548C\u5F53\u524D\u573A\u666F instruction \u8868\u8FBE\u56DE\u590D\u610F\u56FE\uFF0C\u4F18\u5148\u56DE\u5E94\u539F\u8BC4\u8BBA\u5177\u4F53\u95EE\u9898\u3002keywords \u8868\u8FBE\u5E0C\u671B\u5E26\u5165\u7684\u542B\u4E49\uFF0Cexamples \u662F\u53EF\u6539\u5199\u7684\u53C2\u8003\u77ED\u8BED\uFF0C\u7981\u6B62\u4F7F\u7528 forbidden \u4E2D\u7684\u8BCD\u3002\u516C\u5F00\u8BC4\u8BBA\u4F7F\u7528\u72EC\u7ACB\u7B2C\u4E09\u65B9\u89C6\u89D2\uFF0C\u4E0D\u5047\u88C5\u4F5C\u8005\u3001\u987E\u5BA2\u6216\u5E97\u5BB6\u3002\u79C1\u4FE1\u793C\u8C8C\u8BF4\u660E\u6240\u95EE\u9700\u6C42\u3002\u4E0D\u63D0\u4F9B\u672A\u7ED9\u51FA\u7684\u4E1A\u52A1\u4E8B\u5B9E\u3002\u53EA\u8F93\u51FA\u4E00\u6761\u53EF\u7528\u7684\u5355\u884C\u7EAF\u6587\u672C\uFF0C100 \u5B57\u5185\uFF0C\u4E0D\u5E26\u524D\u7F00\u3001\u5F15\u53F7\u548C\u89E3\u91CA\u3002`;
async function answer(host, row, d) {
  const { channel, ai } = host.task;
  if (channel === "manual" || !ai) return "";
  const policy = strategy(ai, d);
  if (!policy) return "";
  host.report("\u6B63\u5728\u751F\u6210\u56DE\u590D");
  if (policy.fixed) return checkReply(policy.fixed, ai.forbidden);
  const result = await host.ai("reply", {
    instruction: instruction2,
    channel,
    persona: policy,
    video: { title: clean(row.source.content.title) },
    comment: { id: "1", text: clean(row.candidate.text) }
  });
  if (result.commentId !== "1" || result.channel !== channel) throw Error("AI_INVALID");
  return checkReply(result.text, ai.forbidden);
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
  const remaining2 = () => {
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
  const buttons2 = masks.getByRole("button", { name: "\u6211\u77E5\u9053\u4E86", exact: true }).filter({ visible: true });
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
        await masks.first().waitFor({ state: "visible", timeout: Math.min(waitMs, remaining2()) });
      } catch (error) {
        if (!(error instanceof Error) || error.name !== "TimeoutError") throw error;
      }
    }
    maskCount = await masks.count();
    if (maskCount === 0) return false;
    await check();
    buttonCount = await buttons2.count();
    observe("guide-detected");
    stage = "button";
    if (maskCount === 1 && buttonCount === 0) {
      try {
        await buttons2.first().waitFor({ state: "visible", timeout: Math.min(700, remaining2()) });
      } catch (error) {
        if (!(error instanceof Error) || error.name !== "TimeoutError") throw error;
      }
      await check();
      maskCount = await masks.count();
      if (maskCount === 0) return false;
      buttonCount = await buttons2.count();
    }
    if (maskCount !== 1 || buttonCount !== 1) throw new Error("PLATFORM_GUIDE_UNCONFIRMED");
    stage = "pause";
    remaining2();
    await pauseInteraction({ ...runtime, check }, 500, 800);
    await check();
    if (await masks.count() === 0) return false;
    if (await masks.count() !== 1 || await buttons2.count() !== 1)
      throw new Error("PLATFORM_GUIDE_UNCONFIRMED");
    try {
      stage = "click";
      const clickBudget = remaining2();
      clickAttempted = true;
      await buttons2.click({ timeout: Math.min(1200, clickBudget) });
    } catch (error) {
      stage = "confirm";
      if (!await closed()) throw error;
    }
    stage = "confirm";
    if (!await closed()) {
      try {
        await masks.first().waitFor({ state: "hidden", timeout: Math.min(1200, remaining2()) });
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
    const invalid3 = (reason, code = "PLATFORM_SOURCE_INVALID") => ({
      ok: false,
      reason,
      code
    });
    let detail;
    if (works.has(row.aweme_id)) detail = invalid3("duplicate-work");
    else if (!object4(row.author) || row.author.sec_uid !== profile)
      detail = invalid3("profile-author");
    else {
      detail = parseDouyinWorkDetail({ status_code: 0, aweme_detail: row }, row.aweme_id);
      if (detail.ok && !detail.publishedAt)
        detail = invalid3("publication-missing", "PLATFORM_RESPONSE_READ_FAILED");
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
import { setTimeout as delay7 } from "node:timers/promises";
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
  await delay7(250, void 0, { signal: runtime.signal });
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
        const object7 = (v) => v && typeof v === "object" && !Array.isArray(v) ? v : {};
        if (record2.method === "WebcastChatMessage") {
          const payload = object7(record2.payload), user3 = object7(payload.user), common = object7(payload.common);
          const id3 = typeof record2.msg_id === "string" ? record2.msg_id : common.msg_id;
          if (typeof id3 === "string" && /^[A-Za-z0-9_-]{1,256}$/.test(id3) && typeof user3.sec_uid === "string" && /^[A-Za-z0-9_-]{1,256}$/.test(user3.sec_uid) && typeof user3.nickname === "string" && user3.nickname.trim() && user3.nickname.length <= 200 && typeof payload.content === "string" && payload.content.trim() === text3 && payload.content.length <= 2e3) {
            matches.set(`${id3}:${user3.sec_uid}`, {
              method: "WebcastChatMessage",
              msg_id: id3,
              payload: {
                content: payload.content,
                user: { sec_uid: user3.sec_uid, nickname: user3.nickname },
                common: {
                  msg_id: id3,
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
  const values2 = [...url.searchParams.getAll("keyword"), ...url.searchParams.getAll("query")];
  if (request2.method() === "POST") {
    try {
      const body = object5(request2.postDataJSON());
      if (body.keyword !== void 0) values2.push(body.keyword);
      if (body.query !== void 0) values2.push(body.query);
    } catch {
      return null;
    }
  } else if (request2.method() !== "GET") return null;
  return values2.length === 1 && typeof values2[0] === "string" && values2[0].trim().length > 0 && values2[0].length <= 2048 ? values2[0] : null;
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
  for (const values2 of parameters) {
    selected.push(values2);
    if (values2.filter_selected !== void 0) {
      try {
        const filters = typeof values2.filter_selected === "string" ? JSON.parse(values2.filter_selected) : values2.filter_selected;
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
    const values2 = searchFilterValues(selected, key);
    if (!values2.length) return "missing";
    if (values2.some(
      (value) => !(typeof value === "number" && Number.isSafeInteger(value) && value >= 0) && !(typeof value === "string" && /^(0|[1-9][0-9]*)$/.test(value))
    ))
      return "invalid";
    if (values2.some((value) => String(value) !== String(values2[0]))) return "conflicting";
    switch (String(values2[0])) {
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
    const id3 = object5(object5(row).aweme_info).aweme_id;
    return typeof id3 === "string" && /^\d{1,32}$/.test(id3);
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
    const id3 = item.aweme_id ?? object5(item.aweme_info).aweme_id;
    return typeof id3 === "string" && /^\d{1,32}$/.test(id3);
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
  const remaining2 = () => Math.max(1, Math.min(deadline - performance.now(), runtime.remaining()));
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
    const body = await readRecoveryBody(response2, 2e6, Math.min(2e3, remaining2()));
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
      remaining2(),
      "PLATFORM_OPERATION_TIMEOUT",
      controller.signal
    );
    controller.signal.throwIfAborted();
    if (performance.now() >= deadline || runtime.remaining() <= 0) throw unconfirmed();
    stage = "response";
    await boundedOperation(
      confirmed,
      Math.min(1e4, remaining2()),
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
import { setTimeout as delay8 } from "node:timers/promises";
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
      const id3 = work.aweme_id;
      const previous = works.get(id3);
      const publishedAt = published(work.create_time);
      if (previous === null || work.create_time != null && !publishedAt || previous?.publishedAt && publishedAt && previous.publishedAt !== publishedAt) {
        works.set(id3, null);
        continue;
      }
      works.set(id3, {
        id: id3,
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
        await delay8(100, void 0, { signal: runtime.signal });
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
import { setTimeout as delay9 } from "node:timers/promises";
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
      await delay9(100, void 0, { signal });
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
import { setTimeout as delay10 } from "node:timers/promises";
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
      const buttons2 = runtime.release ? candidates.and(root.locator('[data-e2e="feed-comment-icon"], [data-e2e="comment-icon"], [aria-label="\u8BC4\u8BBA"]')) : candidates;
      const tabs = douyinCommentTabs(page);
      observation = {
        active_players: count,
        buttons: await buttons2.count(),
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
      const entry = useTab ? tabs : buttons2;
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
        if (currentEntries === 0 || useTab && await buttons2.count() !== 0) {
          await delay10(100, void 0, { signal });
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
      await delay10(Math.min(100, Math.max(1, deadline - performance.now())), void 0, { signal });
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

// plugins/douyin-crawler/src/douyin-inbox-entry.ts
var DouyinInboxReentryNeeded = class extends Error {
  constructor() {
    super("PLATFORM_MESSAGE_INPUT_UNAVAILABLE");
  }
};
var DOUYIN_INBOX_REENTRY_MIN_REMAINING_MS = 15e3;
function isDouyinDirectConversation(value, self, peer) {
  if (typeof value !== "string" || !/^\d{1,4}:1:[1-9]\d{0,19}:[1-9]\d{0,19}$/.test(value))
    return false;
  const [, , left, right] = value.split(":");
  return self !== peer && (left === self && right === peer || left === peer && right === self);
}
function douyinConversationPropIds(props) {
  const ids = /* @__PURE__ */ new Set();
  const add = (id3) => {
    if (typeof id3 === "string" && /^\d{1,4}:\d{1,4}:\d{1,20}:\d{1,20}$/.test(id3)) ids.add(id3);
  };
  const fields = ["conversationId", "conversationID", "conversation_id", "con_id"];
  for (const key of fields) add(props[key]);
  for (const key of ["conversation", "item", "data", "session"]) {
    const value = props[key];
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    const model = value;
    add(model.id);
    for (const field of fields) add(model[field]);
  }
  return [...ids];
}
function inboxEntry(arg, direct, propIds) {
  const inDocument = () => Date.now() < arg.deadline && location.origin === "https://www.douyin.com" && location.pathname === `/user/${arg.secUid}` && Reflect.get(globalThis, arg.documentKey) === document;
  const visible = (node) => node.isConnected && node.getClientRects().length > 0 && getComputedStyle(node).visibility === "visible";
  const panels = () => [...document.querySelectorAll('[data-e2e="im-dialog"]')].filter(visible);
  const editors = () => [...document.querySelectorAll(arg.editorSelector)].filter(visible);
  const rowSelector = '[data-e2e="conversation-item"]';
  const react = (node, prefix) => {
    const key = Object.keys(node).find((key2) => key2.startsWith(prefix));
    return key ? Reflect.get(node, key) : void 0;
  };
  const committedFiber = (node) => {
    const attached = react(node, "__reactFiber$");
    const isCommitted = (fiber) => {
      if (!fiber || fiber.stateNode !== node) return false;
      let root = fiber;
      for (let depth = 0; root.return && depth < 100; depth++) root = root.return;
      return root.tag === 3 && !root.return && root.stateNode?.current === root;
    };
    const original = isCommitted(attached);
    const alternate = isCommitted(attached?.alternate);
    if (original === alternate) return void 0;
    return original ? attached : attached?.alternate;
  };
  const evidence = (node, boundary, listRow = false) => {
    const ids = /* @__PURE__ */ new Set();
    let selected = node.getAttribute("aria-selected") === "true";
    const add = (id3) => {
      if (typeof id3 === "string" && /^\d{1,4}:\d{1,4}:\d{1,20}:\d{1,20}$/.test(id3)) ids.add(id3);
    };
    const from = (props) => {
      if (!props) return;
      const values2 = propIds(props);
      for (const value of values2) add(value);
      if (values2.length) selected ||= props.selected === true || props.isSelected === true;
    };
    add(node.getAttribute("data-conversation-id"));
    add(node.getAttribute("data-session-id"));
    from(react(node, "__reactProps$"));
    let fiber = committedFiber(node);
    for (let depth = 0; fiber && depth < 12; depth++, fiber = fiber.return) {
      if (fiber.stateNode === boundary || fiber.stateNode instanceof HTMLElement && fiber.stateNode !== node)
        break;
      if (listRow) add(fiber.key);
      from(fiber.memoizedProps);
    }
    return { ids, selected };
  };
  const rowEvidence = (row, panel2) => {
    const result = evidence(row, panel2, true);
    let node = row.parentElement;
    for (let depth = 0; node && node !== panel2 && depth < 3; depth++, node = node.parentElement) {
      const nested = node.querySelectorAll(rowSelector);
      if (node.matches(`${rowSelector}, ul, ol, [role="list"], [role="listbox"]`) || nested.length !== 1 || nested[0] !== row)
        break;
      if (!node.matches('button, [role="button"], [role="option"], [role="listitem"]') && typeof react(node, "__reactProps$")?.onClick !== "function")
        continue;
      const enclosing = evidence(node, panel2);
      for (const id3 of enclosing.ids) result.ids.add(id3);
      result.selected ||= enclosing.selected;
      break;
    }
    return result;
  };
  const scan = (panel2) => {
    const nodes = panel2.querySelectorAll(rowSelector);
    if (nodes.length > 1e3) return null;
    const rows = [];
    const active = /* @__PURE__ */ new Set();
    let visibleRows = 0;
    let identifiedRows = 0;
    for (const node of nodes) {
      if (!(node instanceof HTMLElement) || !visible(node)) continue;
      visibleRows++;
      const { ids, selected } = rowEvidence(node, panel2);
      if (ids.size) identifiedRows++;
      if (selected) for (const id4 of ids) active.add(id4);
      if (ids.size > 1 && [...ids].some((id4) => direct(id4, arg.self, arg.peer))) return null;
      const [id3] = ids;
      if (ids.size === 1 && direct(id3, arg.self, arg.peer) && (!arg.expected || id3 === arg.expected) && !node.closest('a, input, [contenteditable], [role="menuitem"], form'))
        rows.push({ node, id: id3 });
    }
    return { rows, active, visibleRows, identifiedRows };
  };
  const current = () => {
    if (!inDocument()) return null;
    const roots2 = panels();
    const inputs = editors();
    const panel2 = roots2[0], editor = inputs[0];
    if (roots2.length !== 1 || inputs.length !== 1 || !panel2 || !editor || !panel2.contains(editor) || !editor.isContentEditable)
      return null;
    const state2 = scan(panel2);
    if (!state2) return null;
    const composerIds = /* @__PURE__ */ new Set();
    for (let node = editor; node && node !== panel2; node = node.parentElement) {
      if (node.matches(rowSelector)) return null;
      if (node.querySelector(rowSelector)) break;
      const { ids } = evidence(node, panel2);
      for (const id3 of ids) composerIds.add(id3);
    }
    if (!arg.expected || composerIds.size !== 1 || !composerIds.has(arg.expected)) return null;
    state2.active.add(arg.expected);
    return state2.active.size === 1 ? editor : null;
  };
  const guardKey = `${arg.documentKey}_inbox_guard`;
  if (arg.action === "disarm") {
    const remove = Reflect.get(globalThis, guardKey);
    if (typeof remove === "function") remove();
    return { state: "disarmed" };
  }
  if (!inDocument()) return { state: "unavailable" };
  if (arg.action !== "open") {
    const editor = current();
    if (!editor) return { state: "unconfirmed" };
    if (arg.action === "arm") {
      if (Reflect.has(globalThis, guardKey)) return { state: "unconfirmed" };
      const guard = (event) => {
        if (event.key !== "Enter") return;
        let allowed = false;
        try {
          allowed = event.target === editor && current() === editor;
        } finally {
          if (!allowed) {
            event.preventDefault();
            event.stopImmediatePropagation();
          }
        }
      };
      const remove = () => {
        window.removeEventListener("keydown", guard, true);
        Reflect.deleteProperty(globalThis, guardKey);
      };
      Reflect.set(globalThis, guardKey, remove);
      window.addEventListener("keydown", guard, true);
    }
    return { state: "confirmed" };
  }
  if (editors().length !== 0) return { state: "input-present" };
  const roots = panels();
  const panel = roots[0];
  if (roots.length !== 1 || !panel) return { state: "no-panel" };
  const state = scan(panel);
  if (!state || state.rows.length > 1) return { state: "ambiguous" };
  const match = state.rows[0];
  if (!match)
    return {
      state: state.visibleRows && !state.identifiedRows ? "row-identity-unavailable" : "waiting",
      visibleRows: state.visibleRows,
      identifiedRows: state.identifiedRows
    };
  const rect = match.node.getBoundingClientRect();
  const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
  if (!hit || !match.node.contains(hit) || match.node.closest('[aria-disabled="true"], :disabled, [inert]'))
    return { state: "not-clickable" };
  if (!inDocument()) return { state: "unavailable" };
  match.node.click();
  return { state: "opened", id: match.id };
}
var DOUYIN_INBOX_ENTRY_SOURCE = `(${inboxEntry.toString()})`;

// plugins/douyin-crawler/src/douyin-chat.ts
import { randomUUID as randomUUID2 } from "node:crypto";
import { setTimeout as delay11 } from "node:timers/promises";

// plugins/douyin-crawler/src/douyin-im-sdk-page.ts
function providerSendRejection(flightStatus, status, code, checkMessage, client) {
  if (flightStatus !== -2 && flightStatus !== -3 || !/^[1-5]$/.test(String(status)) || code != null && !/^[0-9]{1,16}$/.test(String(code)) || typeof client !== "string" || !client || client.length > 256)
    return null;
  if (checkMessage != null && (typeof checkMessage !== "string" || checkMessage.length > 32768))
    return null;
  try {
    const check = JSON.parse(
      typeof checkMessage === "string" ? checkMessage || "{}" : "{}"
    );
    if (!check || typeof check !== "object" || Array.isArray(check)) return null;
    const row = check;
    if (row.decision_conf || String(row.status_code) === "7914") return null;
  } catch {
    return null;
  }
  return {
    client_id: client,
    provider_status: Number(status),
    check_code: code == null ? null : String(code)
  };
}
var ATTACH_DOUYIN_IM_SDK_SOURCE = `async function attachDouyinImSdk(arg) {
  const classifyRejection = ${providerSendRejection.toString()};
  const bridgeName = arg.bridgeName;
  const stateName = arg.stateName;
  const timeout = arg.timeout;
  const win = globalThis;
  const old = win[stateName];
  if (old && old.cleanup) old.cleanup();

  function asArr(value) {
    if (!value || Object(value) !== value) return [];
    const out = [value];
    try {
      if (value.default) out.push(value.default);
    } catch (_) {}
    return out;
  }
  function ownVals(value) {
    const out = [];
    if (!value || Object(value) !== value) return out;
    const names = Object.getOwnPropertyNames(value);
    for (let i = 0; i < names.length; i++) {
      try {
        const item = value[names[i]];
        if (item) out.push(item);
      } catch (_) {}
    }
    return out;
  }
  function webpackRequire() {
    const chunks = win.webpackChunkdouyin_web;
    if (!Array.isArray(chunks)) return null;
    let req = null;
    chunks.push([['douyin_rpa_' + Date.now()], {}, function (runtime) { req = runtime; }]);
    return req;
  }
  function findInWebpack(req, pred) {
    if (!req) return null;
    const mods = Object.values(req.c || {}).slice();
    for (const [id, fn] of Object.entries(req.m || {})) {
      const src = Function.prototype.toString.call(fn);
      if (src.indexOf('bytedIMInstance') !== -1 || src.indexOf('ReceiveNewMessage') !== -1) {
        try { mods.push({ exports: req(id) }); } catch (_) {}
      }
    }
    for (const mod of mods) {
      const exps = asArr(mod && mod.exports);
      for (const exp of exps) {
        try { if (pred(exp)) return exp; } catch (_) {}
        for (const inner of ownVals(exp)) {
          try { if (pred(inner)) return inner; } catch (_) {}
        }
      }
    }
    return null;
  }
  function findPcImFromFiber() {
    const documentRef = win.document;
    if (!documentRef || !documentRef.querySelectorAll) return null;
    const els = documentRef.querySelectorAll('*');
    for (let i = 0; i < els.length; i++) {
      const el = els[i];
      let names;
      try { names = Object.getOwnPropertyNames(el); } catch (_) { continue; }
      for (let n = 0; n < names.length; n++) {
        if (names[n].indexOf('__reactFiber$') !== 0) continue;
        let fiber;
        try { fiber = el[names[n]]; } catch (_) { fiber = null; }
        for (let step = 0; fiber && step < 30; step++, fiber = fiber.return) {
          const props = [fiber.pendingProps, fiber.memoizedProps];
          for (const prop of props) {
            let value;
            try { value = prop && prop.value; } catch (_) { value = null; }
            let mgr;
            try { mgr = value && value.imSdkService && value.imSdkService.imSdkManager; } catch (_) { mgr = null; }
            if (mgr && mgr.getImSdkInstance && mgr.getImSdkInstance.call) {
              let inst;
              try { inst = mgr.getImSdkInstance(); } catch (_) { inst = null; }
              if (inst && inst.event && inst.event.subscribe && inst.event.subscribe.call) {
                return { bytedIMInstance: inst, imSdkService: value.imSdkService, listenEvents: function () {}, source: 'pc-im' };
              }
            }
          }
        }
      }
    }
    return null;
  }
  function cloneMsg(msg) {
    const seen = new WeakSet();
    return JSON.parse(JSON.stringify(msg, function (_key, value) {
      if (Object.prototype.toString.call(value) === '[object BigInt]') return value.toString();
      if (value && Object(value) === value) {
        if (seen.has(value)) return;
        seen.add(value);
      }
      return value;
    }));
  }

  const deadline = Date.now() + Math.min(Math.max(timeout, 1000), 20000);
  await new Promise(function (resolve, reject) {
    const tick = function () {
      try {
        const req = webpackRequire();
        let sdk = req && findInWebpack(req, function (exp) {
          return exp && exp.bytedIMInstance && exp.listenEvents && exp.listenEvents.call;
        });
        let events = req && findInWebpack(req, function (exp) {
          return exp && exp.ReceiveNewMessage != null;
        });
        const eventSource = events ? 'webpack-enum' : 'pc-im-fallback';
        const fiber = findPcImFromFiber();
        if (!sdk) sdk = fiber;
        if (!events && sdk && sdk.source === 'pc-im') {
          events = { ReceiveNewMessage: 'receive-new-message', MessageUpsert: 'message-upsert' };
        }
        const evtName = events && events.ReceiveNewMessage;
        const flight = req && findInWebpack(req, function (exp) {
          return exp && exp.Rejected === -2 && exp.SelfVisible === -3 && exp.Failed === -1 && exp.Succeeded === 3 && exp.Received === 4;
        });
        const responseKeys = req && findInWebpack(req, function (exp) {
          return exp && exp.SendResponseStatus === 's:send_response_status' && exp.SendResponseCheckCode === 's:send_response_check_code' && exp.SendResponseCheckMessage === 's:send_response_check_msg';
        });
        if (!sdk || evtName == null) {
          if (Date.now() < deadline) return setTimeout(tick, 500);
          return reject(new Error(sdk ? 'DOUYIN_IM_EVENT_UNAVAILABLE' : 'DOUYIN_IM_SDK_UNAVAILABLE'));
        }
        const bus = sdk.bytedIMInstance && sdk.bytedIMInstance.event;
        if (!bus || !bus.subscribe || !bus.subscribe.call) {
          return reject(new Error('DOUYIN_IM_BUS_UNAVAILABLE'));
        }
        // Diagnostics contain only fixed labels/counts. Never export SDK objects or values.
        const diagnostics = {
          source: sdk === fiber ? 'fiber' : 'webpack',
          fiberAvailable: !!fiber,
          sameInstance: !!fiber && sdk.bytedIMInstance === fiber.bytedIMInstance,
          eventSource: eventSource,
          receiveEvent: typeof evtName === 'number' ? 'numeric' : evtName === 'receive-new-message' ? 'receive-new-message' : 'other-string',
          upsertEvent: events.MessageUpsert == null ? 'absent' : typeof events.MessageUpsert === 'number' ? 'numeric' : events.MessageUpsert === 'message-upsert' ? 'message-upsert' : 'other-string',
          subscribed: false,
          received: 0, upserted: 0, empty: 0, duplicate: 0, cloneFailed: 0, bridgeFailed: 0,
        };
        const report = function () {
          try { Promise.resolve(win[bridgeName](undefined, { ...diagnostics })).catch(function () {}); } catch (_) {}
        };
        // Desktop acknowledges only after its durable capture boundary. Keep
        // unacknowledged events bounded here; never mark them delivered early.
        const queue = [];
        let draining = false, stopped = false;
        let retryTimer = null;
        const drain = async function () {
          if (draining || stopped) return;
          draining = true;
          try {
            while (queue.length && !stopped) {
              const entry = queue[0];
              try {
                await win[bridgeName](entry.message);
                queue.shift();
              } catch (_) {
                diagnostics.bridgeFailed++;
                entry.attempts++;
                if (entry.attempts >= 3) {
                  stopped = true;
                  diagnostics.subscribed = false;
                  if (win[stateName]) win[stateName].failed = true;
                  report();
                  return;
                }
                retryTimer = setTimeout(function () { retryTimer = null; drain(); }, entry.attempts * 500);
                report();
                return;
              }
            }
          } finally { draining = false; }
        };
        const capture = function (msg) {
          if (stopped) return;
          if (!msg) { diagnostics.empty++; return; }
          let cloned;
          try { cloned = cloneMsg(msg); } catch (_) {
            stopped = true;
            diagnostics.cloneFailed++; diagnostics.subscribed = false;
            if (win[stateName]) win[stateName].failed = true;
            report(); return;
          }
          // Flight getters may be non-enumerable. A transport Failed has no
          // terminal delivery evidence; only the verified SDK response is used.
          delete cloned.aaasSendRejection;
          const ext = msg.ext || {};
          const status = responseKeys && ext[responseKeys.SendResponseStatus];
          const code = responseKeys && ext[responseKeys.SendResponseCheckCode];
          const refusal = flight && responseKeys && classifyRejection(msg.flightStatus, status, code,
            ext[responseKeys.SendResponseCheckMessage], String(ext['s:client_message_id'] || msg.clientId || ''));
          if (refusal) cloned.aaasSendRejection = refusal;
          if (queue.length >= 128) {
            stopped = true;
            diagnostics.subscribed = false;
            if (win[stateName]) win[stateName].failed = true;
            report(); return;
          }
          queue.push({ message: cloned, attempts: 0 });
          if (!retryTimer) void drain();
        };
        const onEvt = function (raw) {
          diagnostics.received++;
          for (const msg of (Array.isArray(raw) ? raw : [raw])) capture(msg);
          report();
        };
        const onUpsert = function (raw) {
          diagnostics.upserted++;
          for (const msg of (Array.isArray(raw) ? raw : [raw])) capture(msg);
          report();
        };
        const names = [evtName];
        const handlers = [onEvt];
        const subs = [bus.subscribe(evtName, onEvt)];
        if (events.MessageUpsert != null) {
          names.push(events.MessageUpsert);
          handlers.push(onUpsert);
          subs.push(bus.subscribe(events.MessageUpsert, onUpsert));
        }
        win[stateName] = {
          failed: stopped,
          active: !stopped,
          cleanup: function () {
            stopped = true;
            this.active = false;
            if (retryTimer) clearTimeout(retryTimer);
            for (let i = 0; i < subs.length; i++) {
              const sub = subs[i];
              if (typeof sub === 'function') sub();
              else if (sub && sub.unsubscribe && sub.unsubscribe.call) sub.unsubscribe();
              else if (bus.unsubscribe && bus.unsubscribe.call) bus.unsubscribe(names[i], handlers[i]);
            }
          },
          sdk: sdk,
        };
        diagnostics.subscribed = !stopped;
        report();
        resolve(true);
      } catch (error) {
        reject(error);
      }
    };
    tick();
  });
}`;

// plugins/douyin-crawler/src/douyin-im-history-page.ts
var READ_DOUYIN_IM_HISTORY_SOURCE = `async function readDouyinHistory(arg) {
  const state = globalThis[arg.stateName];
  const sdk = state && state.sdk && state.sdk.bytedIMInstance;
  if (!sdk || typeof sdk.getConversationList !== 'function') return { status: 'unavailable', messages: [], more: false };
  const bounded = function (work) {
    let timer;
    return Promise.race([Promise.resolve(work), new Promise(function (_, reject) {
      timer = setTimeout(function () { reject(new Error('history-read-timeout')); }, 4000);
    })]).finally(function () { clearTimeout(timer); });
  };
  try {
    const list = await bounded(sdk.getConversationList());
    if (!Array.isArray(list)) return { status: 'unavailable', messages: [], more: false };
    if (list.length > 10000) return { status: 'limit', messages: [], more: false };
    const selected = arg.conversation
      ? list.filter(function (c) { return String(c.id || c.conversationId || c.conversation_id || '') === arg.conversation; })
      : list;
    const conversations = arg.conversation ? selected.slice(0, 1) : selected.slice(arg.offset, arg.offset + 5);
    const messages = [];
    let readable = false;
    for (const conversation of conversations) {
      let rows;
      if (typeof conversation.getMessageList === 'function') rows = await bounded(conversation.getMessageList());
      else if (typeof sdk.getConversationMessages === 'function') rows = await bounded(sdk.getConversationMessages({ conversation: conversation }));
      else continue;
      if (!Array.isArray(rows)) continue;
      readable = true;
      // Read current SDK cache only. A larger platform history requires a verified paging adapter.
      const limit = arg.conversation ? 2000 : 100;
      for (const row of rows.slice(-limit)) {
        if (!row || typeof row !== 'object') continue;
        const content = row.content;
        if (typeof content === 'string' && content.length > 32768) continue;
        const projected = {
          conversationId: row.conversationId || row.conversation_id || conversation.id || conversation.conversationId || conversation.conversation_id,
          serverId: row.serverId || row.server_id || row.message_id,
          clientId: row.clientId || row.client_id,
          sender: row.sender,
          type: row.type == null ? row.message_type : row.type,
          content: content,
          createdAt: row.createdAt == null ? (row.created_at == null ? row.create_time : row.created_at) : row.createdAt,
        };
        const seen = new WeakSet();
        let encoded;
        try {
          encoded = JSON.stringify(projected, function (_, value) {
            if (typeof value === 'bigint') return value.toString();
            if (value && typeof value === 'object') {
              if (seen.has(value)) return;
              seen.add(value);
            }
            return value;
          });
        } catch (_) { continue; }
        if (encoded.length <= 32768) messages.push(JSON.parse(encoded));
      }
    }
    return { status: readable || !selected.length ? 'supported' : 'unavailable', messages: messages,
      conversations: conversations.map(function (c) { return String(c.id || c.conversationId || c.conversation_id || ''); }),
      more: !arg.conversation && arg.offset + 5 < selected.length };
  } catch (_) { return { status: 'read-failed', messages: [], more: false }; }
}`;

// plugins/douyin-crawler/src/douyin-message.ts
function douyinId(value) {
  if (typeof value === "string" && /^[0-9]{1,24}$/.test(value)) return value;
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) return String(value);
  const row = object6(value);
  if (Number.isInteger(row.low) && Number.isInteger(row.high)) {
    const low = Number(row.low), high = Number(row.high);
    if (low < -2147483648 || low > 4294967295 || high < -2147483648 || high > 2147483647) return "";
    const id3 = (BigInt(high) << 32n) + BigInt.asUintN(32, BigInt(low));
    return id3 >= 0 ? id3.toString() : "";
  }
  return "";
}
function object6(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}
var string2 = (value) => typeof value === "string" ? value : "";
function json(value) {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}
function douyinTimestamp(value) {
  if (typeof value === "string") {
    const iso = /^([0-9]{4})-([0-9]{2})-([0-9]{2})T([0-9]{2}):([0-9]{2}):([0-9]{2})(?:\.([0-9]{1,3}))?(Z|([+-])([0-9]{2}):([0-9]{2}))$/.exec(
      value
    );
    if (iso && iso[0] === value) {
      const year = Number(iso[1]), month = Number(iso[2]), day = Number(iso[3]), hour = Number(iso[4]), minute = Number(iso[5]), second = Number(iso[6]), offsetHour = Number(iso[10] ?? 0), offsetMinute = Number(iso[11] ?? 0);
      const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
      const daysInMonth = [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
      if (month < 1 || month > 12 || day < 1 || day > daysInMonth[month - 1] || hour > 23 || minute > 59 || second > 59 || offsetHour > 23 || offsetMinute > 59 || iso[8] === "-00:00")
        return null;
      const milliseconds2 = Date.parse(value);
      return Number.isFinite(milliseconds2) ? new Date(milliseconds2).toISOString() : null;
    }
  }
  const time = douyinId(value);
  const numericTime = Number(time);
  const milliseconds = numericTime < 1e12 ? numericTime * 1e3 : numericTime;
  return time && Number.isSafeInteger(milliseconds) && milliseconds > 0 && milliseconds <= 864e13 ? new Date(milliseconds).toISOString() : null;
}
function debugMedia(content, type) {
  const row = object6(content), aweType = Number(row.aweType ?? row.awe_type);
  const image = aweType === 2702 || [2, 5, 27].includes(type) || !!(row.image || row.images || row.resource_url || row.inline_pic);
  const video = !image && ([8, 15, 30].includes(type) || !!(row.itemId || row.aweme_id || row.awemeId || row.video || row.video_id));
  if (!image && !video) return void 0;
  const safeUrl = (value) => {
    try {
      const parsed = new URL(value);
      if (parsed.protocol !== "https:" || parsed.username || parsed.password || value.length > 4096 || !["douyinpic.com", "byteimg.com", "douyincdn.com"].some(
        (host) => parsed.hostname === host || parsed.hostname.endsWith(`.${host}`)
      ))
        return null;
      return parsed.href;
    } catch {
      return null;
    }
  };
  const find = (value, depth = 0) => {
    if (depth > 6) return null;
    if (typeof value === "string") return safeUrl(value);
    if (!value || typeof value !== "object") return null;
    for (const child of Object.values(value).slice(0, 80)) {
      const url2 = find(child, depth + 1);
      if (url2) return url2;
    }
    return null;
  };
  let url = null;
  const inline = typeof row.inline_pic === "string" ? row.inline_pic.replace(/\s/g, "") : "";
  if (image && inline.length <= 7e5) {
    const encoded = inline.replace(/^data:image\/(png|jpeg|gif|webp);base64,/, "");
    const mime = encoded.startsWith("iVBOR") ? "png" : encoded.startsWith("/9j/") ? "jpeg" : encoded.startsWith("R0lGOD") ? "gif" : encoded.startsWith("UklGR") ? "webp" : null;
    if (mime && /^[A-Za-z0-9+/]+={0,2}$/.test(encoded))
      url = `data:image/${mime};base64,${encoded}`;
  }
  const fields = video ? ["poster", "cover", "cover_url", "thumb", "thumbnail"] : [
    "resource_url",
    "image",
    "images",
    "origin_url_list",
    "large_url_list",
    "medium_url_list",
    "url_list"
  ];
  for (const field of fields) {
    url ??= find(row[field]);
    if (url) break;
  }
  if (image) url ??= find(row);
  return { kind: image ? "image" : "video", url };
}
function douyinMessages(raw, self, rejected) {
  const reject = (reason) => {
    rejected?.(reason);
    return [];
  };
  if (!douyinId(self)) return reject("invalid_self");
  const root = object6(raw), body = object6(root.body);
  const notify = object6(body.has_new_message_notify);
  const history = object6(object6(body.get_user_message).messages).messages;
  const historyRows = Array.isArray(history) ? history.flatMap((value) => {
    const group = object6(value);
    if (!Array.isArray(group.messages)) return [value];
    const conversation = string2(group.conversation_id ?? group.conversationId);
    return group.messages.flatMap((message) => {
      const row = object6(message);
      const child = string2(row.conversation_id ?? row.conversationId);
      if (!conversation || child && child !== conversation)
        return reject("history_membership");
      return [{ ...row, conversation_id: conversation }];
    });
  }) : null;
  const rows = Array.isArray(raw) ? raw : historyRows ? historyRows : [notify.message ?? raw];
  return rows.flatMap((value) => {
    const row = object6(value);
    const conversationId = string2(row.conversationId ?? row.conversation_id);
    const members = conversationId.split(":");
    if (members.length !== 4 || !douyinId(members[2]) || !douyinId(members[3]))
      return reject("conversation_shape");
    const left = members[2], right = members[3];
    if (left === self === (right === self)) return reject("self_membership");
    const peer = left === self ? right : left;
    const sender = douyinId(row.sender);
    if (sender !== self && sender !== peer) return reject("sender_membership");
    const serverId = douyinId(row.serverId ?? row.server_id ?? row.message_id);
    const ext = object6(row.ext);
    const clientId = string2(ext["s:client_message_id"] ?? row.clientId ?? row.client_id);
    if (!serverId && !clientId || clientId.length > 256) return reject("message_identity");
    const outer = json(row.content);
    const inner = object6(outer).content;
    const content = inner === void 0 ? outer : json(inner);
    const messageText = typeof content === "string" ? content : object6(content).text;
    const messageType = Number(row.type ?? row.message_type);
    const media = debugMedia(content, Number(row.type ?? row.messageType ?? row.message_type));
    const knownText = typeof messageText === "string" && ![2, 5, 8, 15, 27, 30].includes(messageType);
    const text3 = knownText ? messageText : "[\u6682\u4E0D\u652F\u6301\u7684\u6D88\u606F\u7C7B\u578B]";
    if (!text3 || text3.length > 2e3) return reject("text_size");
    const timestamp = douyinTimestamp(row.createdAt ?? row.created_at ?? row.create_time);
    const rejection = sender === self ? sendRejection(row.aaasSendRejection) : null;
    return [
      {
        conversationId,
        serverId,
        clientId,
        sender,
        peer,
        direction: sender === self ? "out" : "in",
        type: knownText ? "text" : "unknown",
        text: text3,
        timestamp,
        ...rejection && rejection.client_id === clientId ? { rejection } : {},
        ...historyRows ? { historical: true } : {},
        ...media ? { debugMedia: media } : {}
      }
    ];
  });
}
function douyinPeers(raw) {
  const root = object6(raw), data = object6(root.data);
  const rows = Array.isArray(root.data) && root.status_code === 0 ? root.data : root.users ?? root.user_list ?? data.users ?? data.user_list;
  if (!Array.isArray(rows)) return [];
  return rows.flatMap((value) => {
    const row = object6(value), user3 = { ...row, ...object6(row.user) };
    const uid = douyinId(user3.uid ?? user3.user_id);
    const secUid = string2(user3.sec_uid ?? user3.secUid ?? user3.sec_user_id);
    const name = string2(user3.nickname ?? user3.nick_name ?? user3.remark_name);
    if (!uid || !/^[A-Za-z0-9_-]{10,256}$/.test(secUid) || !name || name.length > 200) return [];
    const conversationId = string2(row.conversation_id ?? row.con_id ?? user3.conversation_id);
    return [{ uid, secUid, name, ...conversationId ? { conversationId } : {} }];
  });
}

// plugins/douyin-crawler/src/douyin-chat.ts
var openMessages = 'div[data-e2e="something-button"] p:has-text("\u6D88\u606F"), div[data-e2e="something-button"] p:has-text("\u79C1\u4FE1")';
var inputSelector = 'div[data-e2e="msg-input"] [contenteditable="true"]';
var rosterPanelSelector = '[data-e2e="im-dialog"]';
var recipientComposerTimeout = 3e4;
var inboxStallBeforeReentry = 2e4;
function isRecipientProfile(url, secUid) {
  const opened = new URL(url);
  return opened.origin === "https://www.douyin.com" && opened.pathname === `/user/${secUid}`;
}
var DouyinChatPage = class {
  constructor(page, self, check, onMessage, onPeers, pause = async () => {
  }, diagnostics, readiness, recordRoster) {
    this.page = page;
    this.self = self;
    this.check = check;
    this.onMessage = onMessage;
    this.onPeers = onPeers;
    this.pause = pause;
    this.diagnostics = diagnostics;
    this.readiness = readiness;
    this.recordRoster = recordRoster;
  }
  page;
  self;
  check;
  onMessage;
  onPeers;
  pause;
  diagnostics;
  readiness;
  recordRoster;
  bridge = `aaasIm_${randomUUID2().replaceAll("-", "")}`;
  state = `${this.bridge}_state`;
  closed = false;
  started = false;
  sending = false;
  sendCheck = null;
  failure = null;
  pending = /* @__PURE__ */ new Set();
  peers = /* @__PURE__ */ new Map();
  seen = /* @__PURE__ */ new Set();
  receipts = /* @__PURE__ */ new Set();
  mode = null;
  bufferedPeers = [];
  rosterStatus = "not-read";
  stopping = null;
  captureTail = Promise.resolve();
  receiveCounters = {};
  sdkDiagnostics = {};
  lastShape = {};
  documentRevision = 0;
  navigationRevision = 0;
  documentReady = false;
  documentState = `${this.state}_document`;
  historyFlight = null;
  historyReadAt = /* @__PURE__ */ new Map();
  historyStatus = "not-read";
  sourceRecipient = null;
  recipientDocument = null;
  inboxSelection = null;
  recipientProfileLeft = false;
  nextHealthCheck = 0;
  invalidateDocument() {
    this.failure ??= new Error("DOUYIN_IM_DOCUMENT_REPLACED");
    this.mode = null;
    this.documentReady = false;
    this.sdkDiagnostics.subscribed = false;
  }
  async rememberDocument() {
    const navigation = this.navigationRevision;
    await this.page.evaluate((name) => {
      globalThis[name] = true;
    }, this.documentState);
    this.assert();
    if (navigation !== this.navigationRevision) {
      this.invalidateDocument();
      this.assert();
    }
    this.documentReady = true;
  }
  observeNavigation = (frame) => {
    if (this.closed || frame !== this.page.mainFrame()) return;
    if (this.recipientDocument && this.sourceRecipient && !isRecipientProfile(frame.url(), this.sourceRecipient.secUid))
      this.recipientProfileLeft = true;
    this.countReceive("mainFrameNavigations");
    const revision = ++this.documentRevision;
    const navigation = ++this.navigationRevision;
    const monitor = this.documentReady && !this.sending;
    this.sdkDiagnostics.document = "checking";
    this.sdkDiagnostics.subscribed = false;
    const pending = frame.evaluate(
      ({ stateName, documentName }) => {
        const values2 = globalThis;
        const state = values2[stateName];
        return {
          subscribed: typeof state?.cleanup === "function",
          sameDocument: values2[documentName] === true
        };
      },
      { stateName: this.state, documentName: this.documentState }
    ).then((result) => {
      if (this.closed || navigation !== this.navigationRevision) return;
      if (monitor && !result.sameDocument) this.invalidateDocument();
      if (revision !== this.documentRevision) return;
      this.sdkDiagnostics.document = result.subscribed ? "present" : "missing";
      this.sdkDiagnostics.subscribed = !this.failure && result.subscribed;
    }).catch(() => {
      if (this.closed || navigation !== this.navigationRevision) return;
      if (monitor) this.invalidateDocument();
      if (revision === this.documentRevision) this.sdkDiagnostics.document = "unavailable";
    }).finally(() => this.pending.delete(pending));
    this.pending.add(pending);
  };
  countReceive(name, count = 1) {
    this.receiveCounters[name] = (this.receiveCounters[name] ?? 0) + count;
  }
  receiveDiagnostics() {
    return {
      // A subscription is not proof of delivery; only committed inbound observations are.
      sdk: { ...this.sdkDiagnostics },
      counts: { ...this.receiveCounters },
      lastShape: { ...this.lastShape },
      history: { status: this.historyStatus },
      roster: { status: this.rosterStatus, count: this.peers.size }
    };
  }
  observeShape(raw) {
    const value = Array.isArray(raw) ? raw[0] : raw;
    const row = value && typeof value === "object" ? value : {};
    const type = (v) => v === null ? "null" : Array.isArray(v) ? "array" : typeof v;
    this.lastShape = { root: type(raw) };
    for (const key of [
      "body",
      "message",
      "messages",
      "data",
      "conversationId",
      "conversation_id",
      "sender",
      "serverId",
      "server_id",
      "message_id",
      "clientId",
      "client_id",
      "ext",
      "content",
      "type",
      "message_type",
      "createdAt",
      "created_at",
      "create_time"
    ]) {
      this.lastShape[key] = type(row[key]);
    }
    const created = row.createdAt ?? row.created_at ?? row.create_time;
    this.lastShape.timestampFormat = typeof created === "string" ? /^[0-9]+$/.test(created) ? "digits" : /^\d{4}-\d{2}-\d{2}T/.test(created) ? "iso-like" : "other-string" : typeof created === "number" ? Number.isSafeInteger(created) ? "safe-integer" : "other-number" : created && typeof created === "object" && "low" in created && "high" in created ? "long-like" : type(created);
  }
  observeSdk(raw) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return;
    const row = raw;
    const labels = {
      source: ["fiber", "webpack"],
      eventSource: ["pc-im-fallback", "webpack-enum"],
      receiveEvent: ["numeric", "receive-new-message", "other-string"],
      upsertEvent: ["absent", "numeric", "message-upsert", "other-string"]
    };
    for (const [key, allowed] of Object.entries(labels))
      if (typeof row[key] === "string" && allowed.includes(row[key]))
        this.sdkDiagnostics[key] = row[key];
    for (const key of ["fiberAvailable", "sameInstance", "subscribed"])
      if (typeof row[key] === "boolean") this.sdkDiagnostics[key] = row[key];
    for (const key of ["received", "upserted", "empty", "duplicate", "cloneFailed", "bridgeFailed"])
      if (typeof row[key] === "number" && Number.isSafeInteger(row[key]) && row[key] >= 0)
        this.sdkDiagnostics[key] = row[key];
    if (row.subscribed === true) {
      ++this.documentRevision;
      this.sdkDiagnostics.document = "present";
    }
  }
  listeningMode() {
    return this.mode;
  }
  step(phase, operation) {
    return this.diagnostics ? this.diagnostics.step(phase, operation) : operation();
  }
  assert() {
    if (this.closed || this.page.isClosed()) throw new Error("DOUYIN_CHAT_CLOSED");
    if (this.failure) throw this.failure;
    this.check();
    this.sendCheck?.();
  }
  assertRecipientPage(secUid, navigation) {
    this.assert();
    this.readiness?.signal.throwIfAborted();
    if (this.readiness && this.readiness.remaining() <= 0) throw new Error("SEND_EXPIRED");
    if (navigation !== void 0 && navigation !== this.navigationRevision) {
      this.diagnostics?.record("entry_lookup", "observed", { profile_document: "navigation-race" });
      throw new Error("PLATFORM_RECIPIENT_UNCONFIRMED");
    }
    if (this.recipientProfileLeft || !isRecipientProfile(this.page.url(), secUid)) {
      this.diagnostics?.record("entry_lookup", "observed", { profile_document: "path-mismatch" });
      throw new Error("PLATFORM_RECIPIENT_UNCONFIRMED");
    }
  }
  async establishRecipientDocument(secUid, navigation) {
    this.assertRecipientPage(secUid, navigation);
    const name = `${this.state}_profile_${randomUUID2()}`;
    this.recipientDocument = name;
    const timeout = Math.min(2e3, this.readiness?.remaining() ?? 2e3);
    if (timeout <= 0) throw new Error("SEND_EXPIRED");
    const installed = this.page.evaluate((key) => {
      globalThis[key] = document;
    }, name);
    void installed.then(
      () => {
        if (this.recipientDocument !== name) return this.removeRecipientDocument(name);
      },
      () => {
      }
    ).catch(() => {
    });
    await boundedOperation(
      installed,
      timeout,
      "PLATFORM_RECIPIENT_UNCONFIRMED",
      this.readiness?.signal
    );
    this.assertRecipientPage(secUid, navigation);
  }
  async verifyRecipientDocument(secUid, budget) {
    const deadline = performance.now() + 2e3;
    const remaining2 = budget ?? (() => {
      const left = Math.min(
        deadline - performance.now(),
        this.readiness?.remaining() ?? Infinity
      );
      if (left <= 0) throw new Error("PLATFORM_RECIPIENT_UNCONFIRMED");
      return left;
    });
    const name = this.recipientDocument;
    if (!name) throw new Error("PLATFORM_RECIPIENT_UNCONFIRMED");
    let rechecking = false;
    while (true) {
      this.assertRecipientPage(secUid);
      const navigation = this.navigationRevision;
      const timeout = remaining2();
      const sameDocument = await boundedOperation(
        this.page.evaluate(
          (key) => globalThis[key] === document,
          name
        ),
        timeout,
        "PLATFORM_RECIPIENT_UNCONFIRMED",
        this.readiness?.signal
      );
      this.assertRecipientPage(secUid);
      remaining2();
      if (!sameDocument || this.recipientDocument !== name) {
        this.diagnostics?.record("entry_lookup", "observed", { profile_document: "missing" });
        throw new Error("PLATFORM_RECIPIENT_UNCONFIRMED");
      }
      if (navigation === this.navigationRevision) {
        if (rechecking)
          this.diagnostics?.record("entry_lookup", "observed", {
            profile_document: "same-document-rechecked"
          });
        return navigation;
      }
      rechecking = true;
    }
  }
  async releaseRecipientDocument() {
    const name = this.recipientDocument;
    this.recipientDocument = null;
    if (name) await this.removeRecipientDocument(name);
  }
  async removeRecipientDocument(name) {
    const remaining2 = this.readiness?.remaining() ?? 250;
    if (this.page.isClosed() || this.readiness?.signal.aborted || remaining2 <= 0) return;
    await boundedOperation(
      this.page.evaluate((key) => {
        delete globalThis[key];
      }, name),
      Math.min(250, remaining2),
      "DOUYIN_DOCUMENT_CLEANUP_TIMEOUT",
      this.readiness?.signal
    ).catch(() => {
    });
  }
  profileMessageButton() {
    return this.page.locator("#user_detail_element").getByRole("button", { name: "\u79C1\u4FE1", exact: true }).filter({ visible: true });
  }
  async waitRecipientEntry(secUid, button, observe) {
    const started = performance.now();
    const deadline = started + Math.min(5e3, this.readiness?.remaining() ?? 5e3);
    const budget = () => {
      this.assertRecipientPage(secUid);
      const left = Math.min(deadline - performance.now(), this.readiness?.remaining() ?? Infinity);
      if (left <= 0) throw new Error("PLATFORM_RECIPIENT_UNCONFIRMED");
      return left;
    };
    const bounded2 = (operation) => {
      const left = budget();
      return boundedOperation(
        operation(),
        left,
        "PLATFORM_RECIPIENT_UNCONFIRMED",
        this.readiness?.signal
      );
    };
    let lastObservation = "";
    let substep = "readiness_check";
    try {
      while (true) {
        substep = "readiness_check";
        if (this.readiness) await bounded2(() => this.readiness.check());
        substep = "document_check";
        await this.verifyRecipientDocument(secUid, budget);
        substep = "button_count";
        const count = await bounded2(() => button.count());
        observe(count);
        substep = "document_check";
        await this.verifyRecipientDocument(secUid, budget);
        substep = "button_enabled";
        const enabled = count === 1 && await bounded2(() => button.isEnabled());
        const observation = `${count}:${enabled}`;
        if (observation !== lastObservation) {
          lastObservation = observation;
          this.diagnostics?.record("entry_lookup", "observed", {
            count,
            entry_enabled: enabled
          });
        }
        if (count > 1) throw new Error("PLATFORM_RECIPIENT_UNCONFIRMED");
        if (enabled) {
          substep = "document_check";
          return await this.verifyRecipientDocument(secUid, budget);
        }
        substep = "entry_wait";
        await delay11(Math.min(100, budget()), void 0, { signal: this.readiness?.signal });
      }
    } catch (error) {
      this.diagnostics?.record(
        "entry_lookup",
        "failed",
        {
          entry_wait_step: substep,
          elapsed_ms: Math.round(performance.now() - started),
          remaining_ms: Math.max(
            0,
            Math.round(
              Math.min(deadline - performance.now(), this.readiness?.remaining() ?? Infinity)
            )
          )
        },
        error
      );
      throw error;
    }
  }
  inbox(action, recipient, documentKey, remaining2) {
    const expected = this.inboxSelection?.id ?? recipient.conversationId;
    const args = {
      action,
      self: this.self,
      peer: recipient.uid,
      secUid: recipient.secUid,
      documentKey,
      deadline: Date.now() + Math.floor(remaining2),
      editorSelector: inputSelector,
      ...isDouyinDirectConversation(expected, this.self, recipient.uid) ? { expected } : {}
    };
    return this.page.evaluate(
      `${DOUYIN_INBOX_ENTRY_SOURCE}(${JSON.stringify(args)}, ${isDouyinDirectConversation.toString()}, ${douyinConversationPropIds.toString()})`
    );
  }
  inboxPeer(recipient) {
    const candidates = this.bufferedPeers.filter((peer2) => peer2.secUid === recipient.secUid);
    const peer = candidates[0];
    if (!peer || recipient.uid !== void 0 && peer.uid !== recipient.uid || candidates.some((candidate) => candidate.uid !== peer.uid) || this.bufferedPeers.some(
      (candidate) => candidate.uid === peer.uid && candidate.secUid !== peer.secUid
    ))
      return null;
    const ids = new Set(
      candidates.map((candidate) => candidate.conversationId).filter((id3) => isDouyinDirectConversation(id3, this.self, peer.uid))
    );
    if (ids.size > 1) return null;
    const { conversationId: _conversation, ...identity } = peer;
    const [conversationId] = ids;
    return conversationId ? { ...identity, conversationId } : identity;
  }
  async waitRecipientComposer(recipient, deadline, allowProfileReentry) {
    const { secUid } = recipient;
    const started = performance.now();
    const budget = () => {
      this.assertRecipientPage(secUid);
      const left = Math.min(deadline - performance.now(), this.readiness?.remaining() ?? Infinity);
      if (left <= 0) throw new Error("PLATFORM_MESSAGE_INPUT_UNAVAILABLE");
      return left;
    };
    const bounded2 = (operation) => {
      const left = budget();
      return boundedOperation(
        operation(),
        left,
        "PLATFORM_MESSAGE_INPUT_UNAVAILABLE",
        this.readiness?.signal
      );
    };
    const editor = this.page.locator(inputSelector).filter({ visible: true });
    const panel = this.page.locator(rosterPanelSelector).filter({ visible: true });
    let previous = "";
    let previousInbox = "";
    let stalledSince = null;
    try {
      while (true) {
        budget();
        if (this.readiness) await bounded2(() => this.readiness.check());
        await this.verifyRecipientDocument(secUid, budget);
        const count = await bounded2(() => editor.count());
        if (count > 1) throw new Error("PLATFORM_MESSAGE_INPUT_UNAVAILABLE");
        const editable = count === 1 && await bounded2(() => editor.isEditable());
        await this.verifyRecipientDocument(secUid, budget);
        const observation = `${count}:${editable}`;
        if (observation !== previous) {
          previous = observation;
          this.diagnostics?.record("input_lookup", "observed", {
            input_observation: "preparation",
            count,
            input_editable: editable,
            elapsed_ms: Math.round(performance.now() - started)
          });
        }
        if (editable && !this.inboxSelection) return;
        const documentKey = this.recipientDocument;
        if (!documentKey) throw new Error("PLATFORM_RECIPIENT_UNCONFIRMED");
        const peer = this.inboxPeer(recipient);
        let inboxState = "waiting-identity";
        let rowCounts = {};
        if (peer && (count === 0 || editable)) {
          const selected = this.inboxSelection;
          if (selected && selected.uid !== peer.uid)
            throw new Error("PLATFORM_RECIPIENT_UNCONFIRMED");
          if (!selected || editable) {
            const result = await bounded2(
              () => this.inbox(selected ? "verify" : "open", peer, documentKey, Math.min(750, budget()))
            );
            await this.verifyRecipientDocument(secUid, budget);
            inboxState = result.state;
            if ("visibleRows" in result)
              rowCounts = {
                inbox_visible_rows: result.visibleRows,
                inbox_identified_rows: result.identifiedRows
              };
            if (result.state === "opened") this.inboxSelection = { id: result.id, uid: peer.uid };
          }
        }
        if (inboxState !== previousInbox) {
          previousInbox = inboxState;
          this.diagnostics?.record("entry_probe", "observed", {
            inbox_entry_state: inboxState,
            ...rowCounts
          });
        }
        if (inboxState === "confirmed") return;
        if (allowProfileReentry && !this.inboxSelection && count === 0 && (inboxState === "row-identity-unavailable" || inboxState === "waiting" || inboxState === "waiting-identity" && await bounded2(() => panel.count()) === 1)) {
          stalledSince ??= performance.now();
          if (performance.now() - stalledSince >= inboxStallBeforeReentry && (this.readiness?.remaining() ?? Infinity) >= DOUYIN_INBOX_REENTRY_MIN_REMAINING_MS)
            throw new DouyinInboxReentryNeeded();
        } else stalledSince = null;
        await delay11(Math.min(250, budget()), void 0, { signal: this.readiness?.signal });
      }
    } catch (error) {
      if (this.readiness)
        await this.observeInputStructure(
          "failed",
          this.readiness.signal,
          this.readiness.remaining()
        );
      throw error;
    }
  }
  async observeInputStructure(stage, signal, remaining2) {
    if (!this.diagnostics || signal.aborted || remaining2 <= 0) return;
    try {
      const fields = await boundedOperation(
        this.page.evaluate(() => {
          const visible = (element) => {
            const style = getComputedStyle(element);
            const rect = element.getBoundingClientRect();
            return style.visibility !== "hidden" && style.visibility !== "collapse" && rect.width > 0 && rect.height > 0;
          };
          const count = (root, selector2, onlyVisible = false) => Math.min(
            1e4,
            [...root.querySelectorAll(selector2)].filter(
              (element) => !onlyVisible || visible(element)
            ).length
          );
          const panels = [...document.querySelectorAll('[data-e2e="im-dialog"]')].filter(visible);
          const panel = panels.length === 1 ? panels[0] : void 0;
          const selector = 'div[data-e2e="msg-input"] [contenteditable="true"]';
          return {
            document_complete: document.readyState === "complete",
            panels: count(document, '[data-e2e="im-dialog"]'),
            visible_panels: Math.min(1e4, panels.length),
            input_roots: count(document, '[data-e2e="msg-input"]'),
            visible_input_roots: count(document, '[data-e2e="msg-input"]', true),
            input_self_editors: count(
              document,
              '[data-e2e="msg-input"][contenteditable="true"]',
              true
            ),
            input_descendant_editors: count(
              document,
              '[data-e2e="msg-input"] [contenteditable="true"]',
              true
            ),
            input_matches: count(document, selector),
            visible_input_matches: count(document, selector, true),
            panel_input_roots: panel ? count(panel, '[data-e2e="msg-input"]', true) : 0,
            panel_input_self_editors: panel ? count(panel, '[data-e2e="msg-input"][contenteditable="true"]', true) : 0,
            panel_input_descendant_editors: panel ? count(panel, '[data-e2e="msg-input"] [contenteditable="true"]', true) : 0,
            panel_input_matches: panel ? count(panel, selector, true) : 0,
            panel_editable_elements: panel ? count(panel, '[contenteditable]:not([contenteditable="false"])', true) : 0,
            panel_textareas: panel ? count(panel, "textarea", true) : 0,
            panel_textboxes: panel ? count(panel, '[role="textbox"]', true) : 0,
            panel_iframes: panel ? count(panel, "iframe", true) : 0
          };
        }),
        Math.min(250, remaining2),
        "DOUYIN_INPUT_OBSERVATION_UNAVAILABLE",
        signal
      );
      if (!signal.aborted)
        this.diagnostics.record("input_lookup", "observed", {
          input_observation: stage,
          observation_status: "observed",
          ...fields
        });
    } catch {
      if (!signal.aborted)
        this.diagnostics.record("input_lookup", "observed", {
          input_observation: stage,
          observation_status: "unavailable"
        });
    }
  }
  captureUsers = (response) => {
    const url = new URL(response.url());
    if (url.origin !== "https://www.douyin.com" || !(url.pathname === "/aweme/v1/web/im/user/info/" || this.sourceRecipient && url.pathname === "/aweme/v1/web/user/profile/other/" && url.searchParams.get("sec_user_id") === this.sourceRecipient.secUid) || response.status() !== 200)
      return;
    const navigation = this.navigationRevision;
    const pending = (async () => {
      this.assert();
      if (Number(response.headers()["content-length"] ?? 0) > 2e6)
        throw new Error("PLATFORM_RESPONSE_TOO_LARGE");
      let body;
      try {
        body = await response.body();
      } catch (error) {
        if (navigation !== this.navigationRevision && error instanceof Error && /(?:No resource with given identifier found|No data found for resource with given identifier)/.test(
          error.message
        )) {
          this.assert();
          this.diagnostics?.record("peer_capture", "observed", {
            profile_document: "navigation-race"
          });
          return;
        }
        throw error;
      }
      if (body.length > 2e6) throw new Error("PLATFORM_RESPONSE_TOO_LARGE");
      this.assert();
      if (navigation !== this.navigationRevision) return;
      this.countReceive("peerResponses");
      const value = JSON.parse(body.toString("utf8"));
      const peers = (url.pathname === "/aweme/v1/web/user/profile/other/" ? value.status_code === 0 ? douyinPeers({ status_code: 0, data: [value.user] }).filter(
        (peer) => peer.secUid === this.sourceRecipient?.secUid && (!this.sourceRecipient.uid || peer.uid === this.sourceRecipient.uid)
      ) : [] : douyinPeers(value)).map((peer) => {
        const parts = peer.conversationId?.split(":");
        if (!parts || parts.length !== 4 || !(parts[2] === this.self && parts[3] === peer.uid || parts[3] === this.self && parts[2] === peer.uid)) {
          const { conversationId: _conversation, ...identity } = peer;
          return identity;
        }
        return peer;
      });
      this.countReceive("parsedPeers", peers.length);
      this.recordRoster?.({ state: "batch", count: peers.length });
      if (!this.mode) {
        if (this.bufferedPeers.length + peers.length > 1e4)
          throw new Error("DOUYIN_IM_BUFFER_FULL");
        this.bufferedPeers.push(...peers);
        return;
      }
      for (const peer of peers) this.peers.set(peer.uid, peer);
      await this.onPeers(peers);
    })().catch((error) => {
      this.diagnostics?.record("peer_capture", "failed", {}, error);
      this.failure = error;
    }).finally(() => this.pending.delete(pending));
    this.pending.add(pending);
  };
  async start(synchronizeRoster = false, recipient, allowProfileReentry = false) {
    return this.step(
      "chat_start",
      () => this.startInternal(synchronizeRoster, recipient, allowProfileReentry)
    );
  }
  async startInternal(synchronizeRoster, recipient, allowProfileReentry) {
    this.assert();
    if (this.started) return;
    this.started = true;
    if (recipient && !/^[A-Za-z0-9_-]{10,256}$/.test(recipient.secUid))
      throw new Error("PLATFORM_RECIPIENT_UNCONFIRMED");
    this.sourceRecipient = recipient ?? null;
    await this.step(
      "binding",
      () => this.page.exposeBinding(this.bridge, async (source, raw, diagnostics) => {
        if (source.page !== this.page || source.frame !== this.page.mainFrame() || new URL(source.frame.url()).origin !== "https://www.douyin.com")
          return;
        this.assert();
        if (raw === void 0 && diagnostics !== void 0) {
          this.observeSdk(diagnostics);
          return;
        }
        this.countReceive("bridge");
        this.observeShape(raw);
        const messages = douyinMessages(raw, this.self, (reason) => this.countReceive(reason));
        this.countReceive("parsed", messages.length);
        this.countReceive(
          "parsedInbound",
          messages.filter((message) => message.direction === "in").length
        );
        await this.capture(messages);
      })
    );
    this.page.on("response", this.captureUsers);
    this.page.on("framenavigated", this.observeNavigation);
    let entryStage = recipient ? "recipient-navigation" : "inbox-entry";
    const entryStarted = performance.now();
    let recipientButtons = null;
    let composerDeadline = Infinity;
    let clearOpening;
    try {
      try {
        if (recipient) {
          await this.step(
            "profile_navigation",
            () => this.page.goto(
              `https://www.douyin.com/user/${encodeURIComponent(recipient.secUid)}?from_tab_name=main`,
              { waitUntil: "domcontentloaded", timeout: 1e4 }
            )
          );
          const navigation = this.navigationRevision;
          await this.establishRecipientDocument(recipient.secUid, navigation);
          await this.step("profile_settle", () => this.pause(3e3, 4e3, "\u6253\u5F00\u79C1\u4FE1\u524D"));
          const button = this.profileMessageButton();
          entryStage = "recipient-entry";
          await this.step("entry_lookup", async () => {
            try {
              await this.waitRecipientEntry(recipient.secUid, button, (count) => {
                recipientButtons = count;
              });
            } finally {
              if (recipientButtons !== null)
                this.diagnostics?.record("entry_lookup", "observed", { count: recipientButtons });
            }
          });
          await this.step("entry_settle", () => this.pause(500, 1500, "\u6253\u5F00\u79C1\u4FE1\u524D"));
          await this.step("entry_click", async () => {
            await this.waitRecipientEntry(recipient.secUid, button, (count) => {
              recipientButtons = count;
            });
            this.assertRecipientPage(recipient.secUid);
            const editorCount = await boundedOperation(
              this.page.locator(inputSelector).filter({ visible: true }).count(),
              Math.min(2e3, this.readiness?.remaining() ?? 2e3),
              "PLATFORM_RECIPIENT_UNCONFIRMED",
              this.readiness?.signal
            );
            if (editorCount !== 0) throw new Error("PLATFORM_RECIPIENT_UNCONFIRMED");
            const checkedNavigation = await this.verifyRecipientDocument(recipient.secUid);
            this.assertRecipientPage(recipient.secUid, checkedNavigation);
            const timeout = Math.min(5e3, this.readiness?.remaining() ?? 5e3);
            if (timeout <= 0) throw new Error("SEND_EXPIRED");
            await boundedOperation(
              button.click({ timeout }),
              timeout,
              "DOUYIN_IM_ENTRY_UNAVAILABLE",
              this.readiness?.signal
            );
            this.diagnostics?.record("entry_click", "observed", {
              entry_target: "profile-private-message"
            });
          });
          composerDeadline = performance.now() + Math.min(recipientComposerTimeout, this.readiness?.remaining() ?? Infinity);
          clearOpening = showCollectionCountdown(this.page, null, "\u6B63\u5728\u6253\u5F00\u79C1\u4FE1");
        } else
          await this.step("entry_click", async () => {
            await this.page.locator(openMessages).filter({ visible: true }).first().click({ timeout: 8e3 });
            this.diagnostics?.record("entry_click", "observed", { entry_target: "header-inbox" });
          });
      } catch (error) {
        const opened = new URL(this.page.url());
        console.info(
          "DOUYIN_CHAT_ENTRY_FAILED",
          JSON.stringify({
            at: (/* @__PURE__ */ new Date()).toISOString(),
            stage: entryStage,
            elapsed_ms: Math.round(performance.now() - entryStarted),
            timeout: error instanceof Error && error.name === "TimeoutError",
            code: error instanceof Error && /^[A-Z_][A-Z0-9_]{0,100}$/.test(error.message) ? error.message : "BROWSER_OPERATION_ERROR",
            expected_origin: opened.origin === "https://www.douyin.com",
            expected_recipient_path: recipient !== void 0 && opened.pathname === `/user/${recipient.secUid}`,
            recipient_buttons: recipientButtons
          })
        );
        this.assert();
        if (!(error instanceof Error) || error.name !== "TimeoutError") throw error;
        throw new Error("DOUYIN_IM_ENTRY_UNAVAILABLE", { cause: error });
      }
      this.assert();
      const entryPanels = this.page.locator(rosterPanelSelector);
      await this.step("entry_probe", async () => {
        const panels = await entryPanels.count();
        const visible_panels = await entryPanels.filter({ visible: true }).count();
        this.diagnostics?.record("entry_probe", "observed", { panels, visible_panels });
        this.recordRoster?.({
          state: "entry",
          panels,
          visible_panels
        });
      });
      try {
        const attachBudget = Math.min(
          15e3,
          composerDeadline - performance.now(),
          this.readiness?.remaining() ?? Infinity
        );
        if (attachBudget <= 0) throw new Error("PLATFORM_MESSAGE_INPUT_UNAVAILABLE");
        await this.step(
          "sdk_attach",
          () => boundedOperation(
            this.page.evaluate(
              `(${ATTACH_DOUYIN_IM_SDK_SOURCE})(${JSON.stringify({
                bridgeName: this.bridge,
                stateName: this.state,
                timeout: attachBudget
              })})`
            ),
            attachBudget,
            "DOUYIN_IM_SDK_UNAVAILABLE",
            this.readiness?.signal
          )
        );
      } catch (error) {
        const codes2 = [
          "DOUYIN_IM_SDK_UNAVAILABLE",
          "DOUYIN_IM_EVENT_UNAVAILABLE",
          "DOUYIN_IM_BUS_UNAVAILABLE"
        ];
        const code = error instanceof Error ? codes2.find((value) => error.message.includes(value)) : void 0;
        if (code) throw new Error(code, { cause: error });
        throw error;
      }
      if (recipient)
        await this.step(
          "input_lookup",
          () => this.waitRecipientComposer(recipient, composerDeadline, allowProfileReentry)
        );
      clearOpening?.();
      clearOpening = void 0;
      this.assert();
      this.mode = "smart";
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
      if (recipient) {
        await this.step("peer_verify", async () => {
          this.assertRecipientPage(recipient.secUid);
          const timeout = Math.min(5e3, this.readiness?.remaining() ?? 5e3);
          const until = performance.now() + timeout;
          this.diagnostics?.record("peer_verify", "observed", {
            pending_captures: this.pending.size,
            buffered_peers: this.bufferedPeers.length
          });
          await boundedOperation(
            (async () => {
              await flushPeers();
              this.assertRecipientPage(recipient.secUid);
              while (!this.peer(recipient.secUid) && performance.now() < until) {
                this.assertRecipientPage(recipient.secUid);
                if (this.readiness) await this.readiness.check();
                await delay11(100, void 0, { signal: this.readiness?.signal });
              }
              this.assertRecipientPage(recipient.secUid);
              const resolved = performance.now() < until ? this.peer(recipient.secUid) : null;
              if (!resolved || recipient.uid && resolved.uid !== recipient.uid)
                throw new Error("PLATFORM_RECIPIENT_UNCONFIRMED");
              this.sourceRecipient = { secUid: resolved.secUid, uid: resolved.uid };
            })(),
            timeout,
            "PLATFORM_RECIPIENT_UNCONFIRMED",
            this.readiness?.signal
          );
        });
      } else {
        await flushPeers();
        if (synchronizeRoster) await this.loadRoster();
      }
      if (synchronizeRoster) await this.syncHistory();
      await this.step("document_remember", async () => {
        await this.rememberDocument();
        if (recipient) await this.verifyRecipientDocument(recipient.secUid);
      });
    } catch (error) {
      this.diagnostics?.record("chat_start", "failed", {}, error);
      await this.stop();
      throw error;
    } finally {
      clearOpening?.();
      if (!this.inboxSelection) await this.releaseRecipientDocument();
    }
  }
  /** Load the site's list without selecting a conversation or marking it read. */
  async loadRoster() {
    this.rosterStatus = "loading";
    this.recordRoster?.({ state: "loading" });
    const until = performance.now() + 9e4;
    let previousDiagnostic = "";
    while (performance.now() < until) {
      this.assert();
      const panels = this.page.locator(rosterPanelSelector);
      const visiblePanels = panels.filter({ visible: true });
      const panel = visiblePanels.first();
      const diagnostic = {
        panels: await panels.count(),
        visible_panels: await visiblePanels.count(),
        end_markers: 0,
        visible_end_markers: 0,
        scrollable: 0,
        scroll_moved: 0
      };
      if (diagnostic.visible_panels === 1) {
        const end = panel.getByText(/暂时没有更多了|暂无私信|没有更多了/);
        diagnostic.end_markers = await end.count();
        diagnostic.visible_end_markers = await end.filter({ visible: true }).count();
        const done = diagnostic.visible_end_markers > 0;
        if (done) {
          await Promise.all(this.pending);
          this.assert();
          this.rosterStatus = "complete";
          this.recordRoster?.({ state: "complete", count: this.peers.size });
          return;
        }
        const scroll = await panel.evaluate((root) => {
          const candidates = [root, ...root.querySelectorAll("*")];
          const scrollable = candidates.filter((element) => {
            const style = getComputedStyle(element);
            return element.getClientRects().length > 0 && element.scrollHeight > element.clientHeight && // Custom scrollbars use hidden overflow but remain programmatically
            // scrollable, as in the reference's scrollTo(list.scrollHeight).
            /auto|scroll|hidden/.test(style.overflowY);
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
      const signature = JSON.stringify(diagnostic);
      if (signature !== previousDiagnostic) {
        this.recordRoster?.({ state: "dom", ...diagnostic });
        previousDiagnostic = signature;
      }
      await delay11(1e3);
    }
    this.rosterStatus = "incomplete";
    this.recordRoster?.({
      state: "incomplete",
      count: this.peers.size,
      code: "DOUYIN_IM_ROSTER_INCOMPLETE"
    });
  }
  /** Import loaded SDK history through the same durable capture boundary as live messages. */
  async syncHistory(conversation = "", current = () => true) {
    this.assert();
    if (!current()) throw new Error("CHAT_AUTHORIZATION_LOST");
    if (this.mode !== "smart" || this.sending) return;
    if (this.historyFlight) {
      await this.historyFlight;
      this.assert();
      if (!current()) throw new Error("CHAT_AUTHORIZATION_LOST");
    }
    if (performance.now() - (this.historyReadAt.get(conversation) ?? -Infinity) < 3e4) return;
    const pending = (async () => {
      for (let offset = 0; offset < 1e4; offset += 5) {
        this.assert();
        if (!current()) throw new Error("CHAT_AUTHORIZATION_LOST");
        const result = await this.page.evaluate(
          `(${READ_DOUYIN_IM_HISTORY_SOURCE})(${JSON.stringify({ stateName: this.state, conversation, offset })})`
        );
        this.assert();
        if (!current()) throw new Error("CHAT_AUTHORIZATION_LOST");
        if (!["supported", "unavailable", "read-failed"].includes(result.status) || !Array.isArray(result.messages) || result.messages.length > 2e3)
          throw new Error("DOUYIN_HISTORY_INVALID");
        this.historyStatus = result.status;
        const peers = [];
        for (const conversationId of result.conversations ?? []) {
          const parts = conversationId.split(":");
          if (parts.length !== 4) continue;
          const uid = parts[2] === this.self ? parts[3] : parts[3] === this.self ? parts[2] : "";
          const peer = uid ? this.peers.get(uid) : void 0;
          if (!peer) continue;
          const updated = { ...peer, conversationId };
          this.peers.set(peer.uid, updated);
          peers.push(updated);
        }
        if (peers.length) await this.onPeers(peers);
        if (result.status !== "supported" && !result.conversations?.length) break;
        const messages = douyinMessages(result.messages, this.self).filter((message) => !conversation || message.conversationId === conversation).map((message) => ({ ...message, historical: true }));
        this.countReceive("historyParsed", messages.length);
        await this.capture(messages);
        if (!result.more) break;
      }
      this.historyReadAt.set(conversation, performance.now());
      if (this.historyReadAt.size > 101)
        this.historyReadAt.delete(this.historyReadAt.keys().next().value);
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
  capture(messages) {
    const pending = this.captureTail.then(async () => {
      this.assert();
      for (const message of messages) {
        for (const receipt of this.receipts) receipt(message);
        if (!message.serverId) {
          this.countReceive("pendingWithoutServerId");
          continue;
        }
        const key = `${message.conversationId}:${message.serverId}`;
        if (this.seen.has(key)) {
          this.countReceive("duplicate");
          continue;
        }
        try {
          await this.onMessage(message);
          this.countReceive("captureReturned");
        } catch (error) {
          this.countReceive("captureFailed");
          throw error;
        }
        this.assert();
        this.seen.add(key);
        if (this.seen.size > 2e3) this.seen.delete(this.seen.values().next().value);
      }
    });
    this.pending.add(pending);
    this.captureTail = pending.catch((error) => {
      this.failure = error;
    });
    void pending.finally(() => this.pending.delete(pending)).catch(() => {
    });
    return pending;
  }
  async cleanupSdk() {
    if (!this.page.isClosed())
      await this.page.evaluate((name) => {
        const state = globalThis[name];
        state?.cleanup?.();
        delete globalThis[name];
      }, this.state);
  }
  peer(external) {
    const matches = [...this.peers.values()].filter(
      (peer) => peer.uid === external || peer.secUid === external
    );
    return matches.length === 1 ? matches[0] : null;
  }
  checkStatus() {
    this.assert();
  }
  async verifyHealth() {
    this.assert();
    if (performance.now() < this.nextHealthCheck) return;
    this.nextHealthCheck = performance.now() + 1e4;
    const healthy = await this.page.evaluate((name) => {
      const state = globalThis[name];
      return state?.active === true && state.failed !== true && typeof state.cleanup === "function";
    }, this.state);
    this.assert();
    if (!healthy) {
      this.failure = new Error("DOUYIN_IM_SUBSCRIPTION_LOST");
      this.assert();
    }
  }
  async send(options) {
    return this.step("chat_send", () => this.sendInternal(options));
  }
  async verifyInboxSelection(options) {
    if (!this.inboxSelection) return null;
    const key = this.recipientDocument;
    const remaining2 = () => Math.min(
      2e3,
      Date.parse(options.expiresAt) - Date.now(),
      this.readiness?.remaining() ?? Infinity
    );
    if (!key || options.peer.uid !== this.inboxSelection.uid || remaining2() <= 0)
      throw new Error("PLATFORM_RECIPIENT_UNCONFIRMED");
    this.assertRecipientPage(options.peer.secUid);
    if (this.readiness)
      await boundedOperation(
        this.readiness.check(),
        remaining2(),
        "PLATFORM_RECIPIENT_UNCONFIRMED",
        options.signal
      );
    const navigation = await this.verifyRecipientDocument(options.peer.secUid, remaining2);
    const timeout = remaining2();
    if (timeout <= 0) throw new Error("SEND_EXPIRED");
    const result = await boundedOperation(
      this.inbox("verify", options.peer, key, timeout),
      timeout,
      "PLATFORM_RECIPIENT_UNCONFIRMED",
      options.signal
    );
    this.assertRecipientPage(options.peer.secUid, navigation);
    if (result.state !== "confirmed") throw new Error("PLATFORM_RECIPIENT_UNCONFIRMED");
    return key;
  }
  async sendInternal(options) {
    this.assert();
    if (!this.started || this.sending) throw new Error("DOUYIN_CHAT_BUSY");
    if (!options.text || options.text.length > 2e3 || options.text.includes("\r") || options.text.includes("\n"))
      throw new Error("PLATFORM_MESSAGE_INVALID");
    this.sending = true;
    this.sendCheck = () => {
      options.signal.throwIfAborted();
      if (Date.parse(options.expiresAt) <= Date.now()) throw new Error("SEND_EXPIRED");
      options.check?.();
    };
    let unregister = () => {
    };
    try {
      this.assert();
      const selected = this.sourceRecipient?.uid === options.peer.uid && this.sourceRecipient.secUid === options.peer.secUid && this.documentReady;
      if (!selected && this.inboxSelection) throw new Error("PLATFORM_RECIPIENT_UNCONFIRMED");
      if (!selected) {
        this.sourceRecipient = { uid: options.peer.uid, secUid: options.peer.secUid };
        this.documentReady = false;
        await this.step(
          "send_navigation",
          () => this.page.goto(`https://www.douyin.com/user/${encodeURIComponent(options.peer.secUid)}`, {
            waitUntil: "domcontentloaded",
            timeout: 1e4
          })
        );
        this.assert();
        const button = this.profileMessageButton();
        await this.step("send_entry", () => button.waitFor({ state: "visible", timeout: 5e3 }));
        if (await button.count() !== 1) throw new Error("PLATFORM_RECIPIENT_UNCONFIRMED");
        await this.step("entry_click", async () => {
          await button.click({ timeout: 5e3 });
          this.diagnostics?.record("entry_click", "observed", {
            entry_target: "profile-private-message"
          });
        });
        await this.step(
          "send_sdk",
          () => this.page.evaluate(
            `(${ATTACH_DOUYIN_IM_SDK_SOURCE})(${JSON.stringify({
              bridgeName: this.bridge,
              stateName: this.state,
              timeout: 1e4
            })})`
          )
        );
        await this.rememberDocument();
      }
      const peer = await this.step("send_recipient", async () => {
        const opened = new URL(this.page.url());
        if (opened.origin !== "https://www.douyin.com" || opened.pathname !== `/user/${options.peer.secUid}`)
          throw new Error("PLATFORM_RECIPIENT_UNCONFIRMED");
        const until = performance.now() + 5e3;
        while (!this.peer(options.peer.secUid) && performance.now() < until) {
          this.assert();
          await delay11(100, void 0, { signal: options.signal });
        }
        const peer2 = this.peer(options.peer.secUid);
        if (!peer2 || peer2.uid !== options.peer.uid)
          throw new Error("PLATFORM_RECIPIENT_UNCONFIRMED");
        return peer2;
      });
      await this.step("send_health", () => this.verifyHealth());
      const editor = this.page.locator(inputSelector).filter({ visible: true });
      await this.step("input_lookup", async () => {
        const remaining2 = Date.parse(options.expiresAt) - Date.now();
        const until = performance.now() + Math.min(1e4, Math.max(0, remaining2));
        await this.observeInputStructure(
          "start",
          options.signal,
          Math.min(until - performance.now(), this.readiness?.remaining() ?? Infinity)
        );
        let count = 0;
        while (performance.now() < until) {
          this.sendCheck?.();
          count = await editor.count();
          if (count === 1) break;
          await delay11(100, void 0, { signal: options.signal });
        }
        this.diagnostics?.record("input_lookup", "observed", { count });
        if (count !== 1) {
          await this.observeInputStructure(
            "failed",
            options.signal,
            Math.min(
              Date.parse(options.expiresAt) - Date.now(),
              this.readiness?.remaining() ?? Infinity
            )
          );
          this.sendCheck?.();
          throw new Error("PLATFORM_MESSAGE_INPUT_UNAVAILABLE");
        }
      });
      await this.step("input_settle", () => this.pause(1e3, 2e3, "\u586B\u5199\u79C1\u4FE1\u524D"));
      await this.verifyInboxSelection(options);
      await this.step("input_fill", () => editor.fill(options.text, { timeout: 3e3 }));
      await this.step("input_settle", () => this.pause(2e3, 6e3, "\u53D1\u9001\u524D"));
      const inboxDocument = await this.verifyInboxSelection(options);
      this.assert();
      options.signal.throwIfAborted();
      const waitMs = Math.min(1e4, Date.parse(options.expiresAt) - Date.now());
      if (!Number.isFinite(waitMs) || waitMs <= 0) throw new Error("SEND_EXPIRED");
      let resolveReceipt;
      const received = new Promise((resolve) => {
        resolveReceipt = resolve;
      });
      const earliest = Date.now() - 2e3;
      let prepared = false;
      let pendingClient = "";
      let rejection = null;
      let settled = false;
      const observer = (message) => {
        if (settled || !prepared || message.direction !== "out" || message.peer !== peer.uid || this.inboxSelection && message.conversationId !== this.inboxSelection.id || message.text !== options.text || !message.timestamp || Date.parse(message.timestamp) < earliest)
          return;
        if (!message.serverId && message.clientId) {
          if (pendingClient && pendingClient !== message.clientId) {
            this.failure = new Error("PLATFORM_SEND_RESULT_UNKNOWN");
            resolveReceipt("");
            return;
          }
          pendingClient = message.clientId;
          rejection = message.rejection ?? null;
          try {
            options.observeClient?.(pendingClient, null);
          } catch (error) {
            this.failure = error;
            resolveReceipt("");
            return;
          }
        }
        if (message.serverId && pendingClient && message.clientId === pendingClient) {
          if (message.rejection) {
            this.failure = new Error("PLATFORM_SEND_RESULT_UNKNOWN");
            resolveReceipt("");
            return;
          }
          try {
            options.observeClient?.(pendingClient, message.serverId);
            resolveReceipt(message.serverId);
          } catch (error) {
            this.failure = error;
            resolveReceipt("");
          }
        }
      };
      this.receipts.add(observer);
      const timeout = setTimeout(() => resolveReceipt(""), waitMs);
      const abort = () => resolveReceipt("");
      options.signal.addEventListener("abort", abort, { once: true });
      unregister = () => {
        this.receipts.delete(observer);
        clearTimeout(timeout);
        options.signal.removeEventListener("abort", abort);
      };
      await this.step("send_prepare", async () => options.prepareEffect());
      this.sendCheck?.();
      options.signal.throwIfAborted();
      prepared = true;
      await this.step("send_enter", async () => {
        if (!inboxDocument) {
          await editor.press("Enter", { timeout: 2e3 });
          return;
        }
        const remaining2 = Math.min(
          2e3,
          Date.parse(options.expiresAt) - Date.now(),
          this.readiness?.remaining() ?? Infinity
        );
        if (remaining2 <= 0) throw new Error("SEND_EXPIRED");
        const arm = this.inbox("arm", options.peer, inboxDocument, remaining2);
        const disarm = () => this.inbox("disarm", options.peer, inboxDocument, 0).catch(() => {
        });
        try {
          const result = await boundedOperation(
            arm,
            remaining2,
            "PLATFORM_RECIPIENT_UNCONFIRMED",
            options.signal
          );
          this.assertRecipientPage(options.peer.secUid);
          options.signal.throwIfAborted();
          if (result.state !== "confirmed") throw new Error("PLATFORM_RECIPIENT_UNCONFIRMED");
          await editor.press("Enter", { timeout: remaining2 });
        } finally {
          await boundedOperation(
            arm.then(disarm, () => {
            }),
            250,
            "DOUYIN_SDK_CLEANUP_TIMEOUT"
          ).catch(() => {
          });
        }
      });
      const messageId = await this.step("send_receipt", async () => {
        const id3 = await received;
        settled = true;
        if (!id3 && !this.failure && !options.signal.aborted && rejection && options.rejectEffect) {
          await options.rejectEffect(rejection);
          throw new Error("PLATFORM_SEND_REJECTED");
        }
        if (!id3) throw new Error("PLATFORM_SEND_RESULT_UNKNOWN");
        await options.verifyEffect(id3);
        return id3;
      });
      return messageId;
    } finally {
      unregister();
      this.sendCheck = null;
      this.sending = false;
    }
  }
  stop() {
    if (this.stopping) return this.stopping;
    this.closed = true;
    this.documentReady = false;
    this.mode = null;
    this.bufferedPeers = [];
    this.page.off("response", this.captureUsers);
    this.page.off("framenavigated", this.observeNavigation);
    this.sdkDiagnostics.document = "closed";
    this.sdkDiagnostics.subscribed = false;
    this.receipts.clear();
    this.stopping = (async () => {
      await this.releaseRecipientDocument();
      await this.step(
        "chat_cleanup",
        () => boundedOperation(this.cleanupSdk(), 5e3, "DOUYIN_SDK_CLEANUP_TIMEOUT")
      ).catch(() => {
      });
      await this.step(
        "chat_cleanup",
        () => boundedOperation(Promise.allSettled(this.pending), 5e3, "DOUYIN_CAPTURE_DRAIN_TIMEOUT")
      );
    })().catch((error) => {
      this.stopping = null;
      throw error;
    });
    return this.stopping;
  }
};

// plugins/douyin-crawler/src/index.ts
var crawler = createCrawler("douyin", {
  keyword: douyinKeyword,
  peer: douyinPeer,
  live: douyinLive
});

// runner/delivery.ts
function deliveryQueue(perVideo) {
  if (!Number.isInteger(perVideo) || perVideo < 1 || perVideo > 50) throw Error("INVALID_JOB");
  const counts = /* @__PURE__ */ new Map();
  const pending = [];
  return {
    pending,
    add(row, text3) {
      const id3 = row.source.content.id;
      if (!id3 || id3 !== row.candidate.item) throw Error("PLATFORM_SOURCE_MISMATCH");
      const count = counts.get(id3) ?? 0;
      if (count >= perVideo) return;
      pending.push({ row, text: text3 });
      counts.set(id3, count + 1);
    }
  };
}
async function deliver(host, chain, self, row, text3) {
  const task = host.task;
  if (!task.ai?.send || task.channel === "manual" || chain.mode === "live") throw Error("INVALID_JOB");
  const { candidate: c, source } = row;
  const occurrence = {
    kind: "comment",
    external_item_id: c.item,
    external_comment_id: c.id,
    external_parent_comment_id: c.parent,
    external_interaction_id: null,
    source_url: source.content.url,
    text: c.text,
    source_path: source,
    observed_at: (/* @__PURE__ */ new Date()).toISOString()
  };
  const { signal, check, page, remaining: remaining2 } = host;
  const runtime = { page, signal, check, remaining: remaining2 };
  if (host.platform === "douyin" && task.channel === "private_message") {
    runtime.profileMessage = async (_, message, effect) => {
      const chat = new DouyinChatPage(
        page,
        self,
        () => signal.throwIfAborted(),
        async () => {
        },
        async () => {
        },
        (min = 500, max = 1500, phase) => phase ? pauseCollectionInteraction(runtime, min, max, phase) : check(),
        void 0,
        { signal, remaining: remaining2, check }
      );
      try {
        await chat.start(false, { secUid: c.subject, uid: c.uid });
        const peer = chat.peer(c.subject);
        if (!peer || peer.uid === self || c.uid && peer.uid !== c.uid)
          throw Error("PLATFORM_RECIPIENT_UNCONFIRMED");
        return await chat.send({
          peer,
          text: message,
          signal,
          expiresAt: new Date(Date.now() + remaining2()).toISOString(),
          prepareEffect: () => effect.prepare(),
          verifyEffect: (id3) => effect.verify(id3, "profile_private_message")
        });
      } finally {
        await chat.stop();
      }
    };
  }
  await check();
  host.report(task.channel === "comment_reply" ? "\u6B63\u5728\u56DE\u590D\u8BC4\u8BBA" : "\u6B63\u5728\u53D1\u9001\u79C1\u4FE1");
  let verified = "";
  const result = await outreachChain(
    chain,
    runtime,
    occurrence,
    task.channel,
    text3,
    { enabled: false, text: "" },
    {
      prepare: () => host.reserve(c, text3),
      verify: (id3, path) => {
        if (path !== (task.channel === "comment_reply" ? "original_comment" : "profile_private_message"))
          throw Error("PLATFORM_SEND_RESULT_UNKNOWN");
        host.verify(c, id3);
        verified = id3;
      }
    },
    (value) => {
      if (value.external_comment_id !== c.id || value.source_path.subject.id !== c.subject || value.text !== c.text)
        throw Error("PLATFORM_SOURCE_MISMATCH");
    }
  );
  if (!verified || verified !== result.id) throw Error("PLATFORM_SEND_RESULT_UNKNOWN");
}

// runner/collection.ts
async function collect(host, chain, frame) {
  const { platform, task, page, signal, report, check } = host;
  if (!task || task.mode !== chain.mode || platform !== chain.platform) throw Error("INVALID_JOB");
  const release = applyRelease(chain, frame);
  const read = () => account(host, release.timeout("account.verify"), 3e4);
  const { identity, webUserId } = await read();
  const entry = await searchTerm(host);
  if (platform === "douyin" && task.mode === "keyword" && (host.manualStart ?? host.previousVerification())) {
    await recheckSearch(page, entry, signal, report, release.chain.search, host.observer());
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
  const matches = /* @__PURE__ */ new WeakMap();
  const queue = task.ai?.send ? deliveryQueue(task.perVideo) : null;
  const result = await collectChain(
    release.chain,
    {
      page,
      signal,
      check,
      remaining: host.remaining,
      release: { timeout: release.timeout, waits: release.waits, selectors: release.chain }
    },
    entry,
    {
      untilTarget: true,
      actions: 0,
      scans: 0,
      target: task.target,
      commentKeywords: task.ai ? [] : task.keywords,
      selectBatch: task.ai ? async (rows) => {
        const selected = await identify(host, rows);
        return selected.map(({ row, decision }) => {
          matches.set(row.candidate, decision);
          return row;
        });
      } : void 0
    },
    { items: [], scanned: 0, confirmed: 0, events: [] },
    async (candidate, source) => {
      const d = matches.get(candidate);
      if (task.ai && !d) throw Error("AI_INVALID");
      const receipt = await host.submit(candidate, source, d);
      if (receipt.added && d) {
        const row = { candidate, source };
        const text3 = await answer(host, row, d);
        if (text3) {
          await host.draft(candidate, text3);
          queue?.add(row, text3);
        }
      }
      return receipt;
    },
    async (progress) => report(stages[progress.stage ?? ""] ?? "\u6B63\u5728\u91C7\u96C6", progress.readCount)
  );
  if (result.confirmed !== task.target) throw Error("INSUFFICIENT");
  for (const { row, text: text3 } of queue?.pending ?? []) await deliver(host, release.chain, identity.web_id, row, text3);
}

// plugins/kuaishou-crawler/src/keyword-player.ts
import { setTimeout as delay12 } from "node:timers/promises";
var activeSlide = ".player-pop-mask .player-pop .swiper-wrapper .swiper-slide-active";
var origin = "https://www.kuaishou.com";
var validId = /^[A-Za-z0-9_-]{1,256}$/;
var parseUrl = (href) => URL.canParse(href) ? new URL(href) : null;
var commentEndpoint = "/rest/v/photo/comment/list";
var commentList = ".comment-list";
var commentControl = ".main-area .video-container .photo-btns .commentPanel";
var invalid2 = () => new Error("PLATFORM_SOURCE_INVALID");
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
  if (detailItem(openedUrl) !== video.id || video.url !== canonicalVideo(video.id)) throw invalid2();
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
function commentRequestItem(url, post2) {
  const ids = /* @__PURE__ */ new Set();
  for (const key of ["photoId", "photo_id"]) {
    const values2 = [...url.searchParams.getAll(key), ...key in post2 ? [post2[key]] : []];
    for (const value of values2) {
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
function commentRequestCursor(url, post2) {
  if (url.origin !== origin || url.username || url.password || url.pathname !== commentEndpoint)
    return null;
  const cursors = [
    ...url.searchParams.getAll("pcursor"),
    ..."pcursor" in post2 ? [post2.pcursor] : []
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
function requestFields(request2) {
  const raw = request2.postData();
  if (raw === null) return {};
  if (Buffer.byteLength(raw) > 16384) return null;
  try {
    const parsed = request2.postDataJSON();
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
  if (await close.count() !== 1) throw invalid2();
  runtime.signal.throwIfAborted();
  await close.click({ timeout: remaining(runtime, 2500) });
  await page.waitForURL((url) => url.href === list, { timeout: remaining(runtime, 2500) });
  await slides.first().waitFor({ state: "hidden", timeout: remaining(runtime, 2500) });
  await runtime.check();
  if (page.url() !== list || await slides.count() !== 0) throw invalid2();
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
  const start = (request2) => {
    const url = parseUrl(request2.url());
    if (!url || url.origin !== origin || !url.pathname.startsWith("/rest/v/photo/comment/")) return;
    if (url.pathname !== commentEndpoint) {
      counts.different_comment_path++;
      return;
    }
    if (request2.serviceWorker() || request2.redirectedFrom() || !["fetch", "xhr"].includes(request2.resourceType()) || request2.frame() !== page.mainFrame()) {
      counts.native_rejected++;
      return;
    }
    const fields = requestFields(request2);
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
    requests.set(request2, { item, cursor, afterControl, order: ++order });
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
    takeContinuation: (request2) => {
      stop();
      if (!unambiguous() || request2 && !requests.has(request2)) throw invalid2();
      return request2 ? { request: request2, response: requests.get(request2)?.response } : void 0;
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
      throw invalid2();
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
        throw invalid2();
      phase = "player-identity";
      const required = item ?? snapshot.item ?? feedItem;
      if (player.count !== 1 || !player.anonymous && !player.item || player.item && required && player.item !== required || snapshot.item && !player.item)
        throw invalid2();
      phase = "player-media";
      if (!await retainedMedia.check() || runtime.page.url() !== player.href) throw invalid2();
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
          if (!watch.unambiguous()) throw invalid2();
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
      await delay12(120, void 0, { signal: runtime.signal });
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
    throw invalid2();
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
      if (page.url() !== list || await slides.count() !== 0) throw invalid2();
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
      await delay12(150, void 0, { signal });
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
    throw invalid2();
  } finally {
    if (!handedOff) watch?.stop();
  }
}

// plugins/kuaishou-crawler/src/kuaishou.ts
var id2 = (...values2) => identifier(
  ...values2.map(
    (value) => typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? String(value) : value
  )
);
function user2(value, fallback = "") {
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
    const c = object(value), u = user2(c.author ?? c.user, c.authorId ?? c.author_id), itemId = id2(c.photoId, c.photo_id) || item;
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
      const c = object(value), u = user2(c.user), uid = id2(object(c.user).principalId), message = id2(c.id, c.commentId);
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
var base2 = {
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
        const user3 = feed.user;
        const message = feed.id ?? feed.commentId, subject = user3?.principalId, name = user3?.userName ?? user3?.name, content = feed.content;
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
  ...base2,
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
        cursor: (url, post2) => commentRequestCursor(url, post2) ?? "__invalid_cursor__",
        next: (envelope, data) => {
          const cursor = commentResponseCursor(envelope, data);
          return cursor === null ? null : { cursor, more: cursor !== "no_more" && cursor !== "" };
        }
      }
    };
  }
};
var kuaishouPeer = {
  ...base2,
  id: "kuaishou.peer",
  mode: "peer",
  cards: ".profile-view .cards > .card-container"
};
var kuaishouLive = {
  ...base2,
  subjectKind: "principal_id",
  liveProfileOrigin: "https://live.kuaishou.com",
  id: "kuaishou.live",
  mode: "live",
  cards: ""
};

// kuaishou.keyword.ts
async function kuaishou_keyword(host) {
  return collect(host, kuaishouKeyword, { "op": "start", "scriptVersion": 5, "scripts": { "flow": { "mode": "keyword", "steps": [{ "op": "account.verify", "timeoutMs": 3e5 }, { "op": "wait.visible", "selector": "search", "timeoutMs": 6e3 }, { "op": "search.submit", "timeoutMs": 3e4 }, { "op": "works.list", "timeoutMs": 3e4 }, { "op": "work.open", "timeoutMs": 3e4 }, { "op": "comments.read", "timeoutMs": 3e4 }, { "op": "filter.local", "timeoutMs": 3e4 }, { "op": "lead.save", "timeoutMs": 3e4 }] }, "selectors": { "search": 'input[placeholder="\u641C\u7D22\u4F60\u611F\u5174\u8DA3\u7684\u5185\u5BB9"].input', "cards": ".search-content .video-list .cards > .card-container", "commentButton": ".photo-btns .commentPanel" } } });
}
export {
  kuaishou_keyword as default
};
