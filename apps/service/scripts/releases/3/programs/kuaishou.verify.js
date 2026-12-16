// Customers Clawer v3 kuaishou.verify

// runner/account.ts
import { setTimeout as delay } from "node:timers/promises";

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

// plugins/playwright-tools/src/content-freshness.ts
var contentFreshnessPolicy = Object.freeze({ version: 1, days: 180 });
var windowMs = contentFreshnessPolicy.days * 864e5;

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
  let id, name;
  if (platform === "douyin" && url.hostname === "www.douyin.com" && url.pathname === "/aweme/v1/web/user/profile/self/" && payload.status_code === 0) {
    const user = object2(payload.user);
    if (user?.guest || user?.is_guest) return null;
    id = user?.uid;
    name = user?.nickname;
  }
  if (id === "0" || !text(id, 256) || !text(name, 200)) return null;
  return { web_id: id, live_id: null, verified_same_owner: null, display_name: name };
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
  const user = record(
    root.userProfile ?? data.userProfile ?? root.user ?? data.user ?? root.data ?? root
  );
  const current = record(user.profile ?? user.user ?? user);
  const rawId = current.userId ?? current.user_id ?? current.id;
  const internalId = text2(rawId) ?? (Number.isSafeInteger(rawId) && Number(rawId) > 0 ? String(rawId) : null);
  if (!cookieId || !internalId || cookieId !== internalId) return null;
  const id = text2(current.eid);
  const name = text2(current.userName ?? current.user_name ?? current.nickname, 200);
  if (!id || !name || current.guest || current.is_guest) return null;
  return {
    identity: { web_id: id, display_name: name, live_id: null, verified_same_owner: null },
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
    const user2 = entry.user;
    return user2?.user ?? user2?.info ?? null;
  };
  let user;
  try {
    const parsed = JSON.parse(raw.replace(/^\d+:/, "").replace(/\n+/g, ""));
    user = Array.isArray(parsed) ? parsed.flat(1).map(pick).find(Boolean) : pick(parsed);
  } catch {
    try {
      user = JSON.parse(decodeURIComponent(raw))?.app?.user?.info;
    } catch {
      return null;
    }
  }
  if (!user || typeof user !== "object") return null;
  const value = user;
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
      const user = record(await this.page.evaluate(readDouyinSelfPage));
      this.check();
      const id = text2(user.uid), name = text2(user.nickname, 200);
      const observation = this.found ?? (id && id !== "0" && name ? {
        identity: {
          web_id: id,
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
      await delay(700, void 0, { signal });
    }
    throw Error("LOGIN_TIMEOUT");
  } finally {
    probe.dispose();
  }
}

// kuaishou.verify.ts
async function kuaishou_verify(host) {
  return account(host, 3e5, 3e4);
}
export {
  kuaishou_verify as default
};
