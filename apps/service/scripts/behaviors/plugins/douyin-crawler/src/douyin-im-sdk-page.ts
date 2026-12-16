import type { SendRejection } from 'playwright-tools/runtime';

/** Self-contained so the exact classifier can also run in the platform page. */
export function providerSendRejection(
  flightStatus: unknown,
  status: unknown,
  code: unknown,
  checkMessage: unknown,
  client: unknown,
): SendRejection | null {
  if (
    (flightStatus !== -2 && flightStatus !== -3) ||
    !/^[1-5]$/.test(String(status)) ||
    (code != null && !/^[0-9]{1,16}$/.test(String(code))) ||
    typeof client !== 'string' ||
    !client ||
    client.length > 256
  )
    return null;
  if (checkMessage != null && (typeof checkMessage !== 'string' || checkMessage.length > 32768))
    return null;
  try {
    const check: unknown = JSON.parse(
      typeof checkMessage === 'string' ? checkMessage || '{}' : '{}',
    );
    if (!check || typeof check !== 'object' || Array.isArray(check)) return null;
    const row = check as Record<string, unknown>;
    if (row.decision_conf || String(row.status_code) === '7914') return null;
  } catch {
    return null;
  }
  return {
    client_id: client,
    provider_status: Number(status),
    check_code: code == null ? null : String(code),
  };
}

/** In-page IM SDK attach. Runs inside the Douyin page via Playwright evaluate. */
export const ATTACH_DOUYIN_IM_SDK_SOURCE = `async function attachDouyinImSdk(arg) {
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
