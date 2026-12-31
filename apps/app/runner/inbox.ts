import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import type { BrowserContext } from 'playwright';
import { launchProfile } from './chrome-profile.js';
import { InboxDrafts } from './inbox-drafts.js';
import { InboxLease } from './inbox-lease.js';
import { InboxStore, type InboxHistory, type InboxMessage } from './inbox-store.js';
import { loadProgram, type Program } from './program.js';
import { PlatformRiskGuard } from './risk-guard.js';

type Verify = {scriptVersion: number; scripts: Program};
type Chat = {
  start(roster: boolean): Promise<void>; verifyHealth(): Promise<void>; stop(): Promise<void>;
  syncInboxHistory(positions: Record<string,string>): Promise<InboxHistory>;
};

const stopReasons = ['account_paused', 'inbox_in_use', 'authorization_lost', 'network_interrupted'];

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((success, failure) => { resolve = success; reject = failure; });
  return {promise, resolve, reject};
}

export async function runInbox(directory: string, local: string, account: string) {
  if (![local,account].every(id => /^[0-9a-f]{32}$/.test(id))) {
    process.stdout.write('identity_changed\n');
    process.exitCode = 1;
    return;
  }
  const input = createInterface({input:process.stdin, crlfDelay:Infinity});
  const controller = new AbortController();
  const {signal} = controller;
  const verifyLease = new InboxLease(), inboxLease = new InboxLease();
  const verify = deferred<Verify>();
  const allowed = deferred<void>();
  void allowed.promise.catch(() => {});
  const state: {phase:'initial' | 'verify' | 'claim' | 'inbox'} = {phase:'initial'};
  let verifyWallEnd = 0, verifyMonoEnd = 0;
  let context: BrowserContext | undefined;
  let closing: Promise<void> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let guard: PlatformRiskGuard | undefined;
  let chat: Chat | undefined;
  let db: DatabaseSync | undefined;
  let processing: Promise<void> | undefined;
  const close = () => context && (closing ??= context.close());
  const stop = (reason: string) => {
    controller.abort(Error(reason));
    void close()?.catch(() => {});
  };
  const emit = (status: string) => process.stdout.write(`${status}\n`);
  const terminate = () => stop('stopped');
  const remaining = () => state.phase === 'inbox' ? inboxLease.remaining() :
    Math.max(0,Math.min(verifyLease.remaining(),verifyWallEnd-Date.now(),verifyMonoEnd-performance.now()));
  const authorized = () => {
    signal.throwIfAborted();
    if (!remaining()) throw Error('lease_expired');
    guard?.assert();
  };
  const arm = () => {
    clearTimeout(timer);
    timer = setTimeout(() => stop('lease_expired'), remaining());
  };
  signal.addEventListener('abort', () => { verify.reject(signal.reason); allowed.reject(signal.reason); }, {once:true});
  input.on('close', terminate);
  process.on('SIGTERM', terminate);
  timer = setTimeout(() => stop('authorization_lost'), 15_000);
  input.on('line', line => {
    if (signal.aborted) return;
    if (line === 'stop') return terminate();
    if (stopReasons.includes(line)) return stop(line);
    try {
      if (line.length > 2 * 1024 * 1024) throw Error();
      const frame = JSON.parse(line);
      if (state.phase === 'initial' && frame.op === 'verify' && verifyLease.refresh(frame.leaseMs)) {
        state.phase = 'verify';
        verifyWallEnd = Date.now() + 330_000;
        verifyMonoEnd = performance.now() + 330_000;
        arm();
        verify.resolve(frame);
      } else if ((state.phase === 'verify' || state.phase === 'claim') && frame.op === 'verify_lease' && remaining() > 0 && verifyLease.refresh(frame.leaseMs)) {
        arm();
      } else if (state.phase === 'claim' && frame.op === 'listen' && remaining() > 0 && inboxLease.refresh(frame.leaseMs)) {
        state.phase = 'inbox';
        arm();
        allowed.resolve();
      } else if (state.phase === 'inbox' && frame.op === 'inbox_lease' && inboxLease.refresh(frame.leaseMs)) {
        arm();
      } else stop(state.phase === 'initial' ? 'authorization_lost' : 'lease_expired');
    } catch {
      stop('authorization_lost');
    }
  });
  let outcome = 'interrupted';
  try {
    const frame = await verify.promise;
    const execute = await loadProgram(frame.scripts, frame.scriptVersion, 'douyin.verify');
    authorized();
    db = new DatabaseSync(join(directory,'collection.sqlite'));
    db.exec('PRAGMA busy_timeout=3000');
    const policy = db.prepare('SELECT server_id,paused FROM platform_account_policies WHERE account_id=?');
    const profileAccount = db.prepare("SELECT owner FROM platform_accounts WHERE id=? AND platform='douyin' AND removed=0");
    const owner = profileAccount.get(local)?.owner;
    if (typeof owner !== 'string' || !/^[1-9]\d{0,19}$/.test(owner)) throw Error('identity_changed');
    const checkAccount = () => {
      const current = policy.get(local);
      if (current?.server_id !== account) throw Error('authorization_lost');
      if (current.paused) throw Error('account_paused');
      if (profileAccount.get(local)?.owner !== owner) throw Error('identity_changed');
    };
    checkAccount();
    const store = new InboxStore(db,account,local,owner,Date.now,() => { assertPage(); checkAccount(); });
    const profile = join(directory,'profiles','douyin',local);
    mkdirSync(profile,{recursive:true, mode:0o700});
    authorized();
    context = await launchProfile(profile);
    context.on('close', () => { if (!signal.aborted) stop('interrupted'); });
    authorized();
    const page = context.pages()[0] ?? await context.newPage();
    guard = new PlatformRiskGuard(context, async () => stop('verification_required'), {loginPlatform:'douyin'});
    const sessionCookie = async () => {
      const cookies = await context!.cookies('https://www.douyin.com/');
      return cookies.find(cookie => cookie.name === 'sessionid')?.value ?? cookies.find(cookie => cookie.name === 'sessionid_ss')?.value;
    };
    const assertPage = () => {
      authorized();
      if (new URL(page.url()).origin !== 'https://www.douyin.com') throw Error('identity_changed');
    };
    let cookie: string | undefined;
    await execute(Object.freeze({platform:'douyin', page, signal, task:null, report:() => {},
      async commitIdentity(identity: {web_id: string}) {
        assertPage();
        if (identity.web_id !== owner) throw Error('identity_changed');
        cookie = await sessionCookie();
        if (!cookie) throw Error('verification_required');
      },
    }));
    if (!cookie) throw Error('verification_required');
    const checkIdentity = async () => {
      assertPage();
      if (await sessionCookie() !== cookie) throw Error('identity_changed');
      assertPage();
      store.checkSettings();
    };
    await checkIdentity();
    await guard.check();
    assertPage();
    checkAccount();
    store.checkSettings();
    state.phase = 'claim';
    emit('verified');
    await allowed.promise;
    await checkIdentity();
    checkAccount();
    store.checkSettings();
    const positions = store.checkpoints();
    const { DouyinChatPage } = await import(new URL('./workflow-platform.mjs',import.meta.url).href);
    const listener: Chat = new DouyinChatPage(page,owner,assertPage,async (message: InboxMessage) => {
      store.receive(message);
    },async (peers: {uid: string; secUid: string}[]) => {
      await checkIdentity();
      checkAccount();
      store.peers(peers);
    },undefined,undefined,{signal,remaining,check:async () => { await checkIdentity(); await guard!.check(); }},undefined,checkIdentity);
    chat = listener;
    await listener.start(true);
    const history = await listener.syncInboxHistory(positions);
    await checkIdentity();
    checkAccount();
    store.history(history,positions);
    emit('listening');
    const drafts = new InboxDrafts(db,account,store);
    processing = (async () => {
      while (!signal.aborted) {
        await drafts.tick(signal,async () => {
          await checkIdentity();
          checkAccount();
          await guard!.check();
          await listener.verifyHealth();
        });
        await delay(1000,undefined,{signal});
      }
    })().catch(error => {
      if (!signal.aborted) stop(error instanceof Error ? error.message : 'interrupted');
    });
    while (true) {
      await checkIdentity();
      checkAccount();
      await guard.check();
      await listener.verifyHealth();
      assertPage();
      store.expire();
      store.heartbeat();
      await delay(1000,undefined,{signal});
    }
  } catch (error) {
    const reason = signal.reason ?? error;
    const code = reason instanceof Error ? reason.message : '';
    if (['stopped','lease_expired','verification_required','identity_changed','settings_changed','off',...stopReasons].includes(code)) outcome = code;
    else if (['PLATFORM_VERIFICATION_REQUIRED','RISK_UNCONFIRMED','PLATFORM_LOGIN_REQUIRED','LOGIN_TIMEOUT'].includes(code)) outcome = 'verification_required';
    else if (state.phase === 'verify' && !signal.aborted) outcome = 'verify_failed';
  } finally {
    clearTimeout(timer);
    controller.abort();
    let clean = true;
    for (const cleanup of [close, () => processing, () => chat?.stop(), () => guard?.dispose(), () => db?.close()]) {
      try { await cleanup(); }
      catch { clean = false; }
    }
    emit(outcome);
    process.exitCode = !clean ? 2 : ['stopped','off'].includes(outcome) ? 0 : 1;
    process.off('SIGTERM', terminate);
    input.close();
    process.stdin.destroy();
  }
}
