import type { DatabaseSync } from 'node:sqlite';
import { containsKeyword, normalizeKeyword } from './keyword-text.js';
import { post, request } from './semantic.js';
import type { InboxStore } from './inbox-store.js';

type Turn = {conversation: string; peer: string; sec_uid: string; version: number;
  wait_server_id: string; wait_expires_at: number};
type Attempt = Turn & {keyword: string; state: 'ready' | 'receipt'; wire: ReturnType<typeof request>};
type Settings = {requirements: string; quietStart: string; quietEnd: string};
type TextMessage = {role: 'customer' | 'self'; text: string};
const retryMs = 10_000;

export function inboxQuiet(now: number, start: string, end: string) {
  const minutes = (value: string) => Number(value.slice(0,2))*60 + Number(value.slice(3,5));
  const current = (Math.floor(now/60_000) + 480) % 1440;
  const from = minutes(start), until = minutes(end);
  return from < until ? current >= from && current < until : from > until && (current >= from || current < until);
}

export class InboxDrafts {
  constructor(private readonly db: DatabaseSync, private readonly account: string,
    private readonly store: InboxStore, private readonly now = Date.now, private readonly send = post) {}

  private settings(): Settings {
    const row = this.db.prepare('SELECT settings FROM inbox_settings WHERE account=?').get(this.account);
    return JSON.parse(String(row?.settings));
  }

  private keywordVersion() {
    const entries = this.db.prepare("SELECT key,value FROM workspace_meta WHERE key IN ('keyword-digest','inbox-keyword-revision')").all();
    const digest = entries.find(row => row.key === 'keyword-digest')?.value;
    const revision = entries.find(row => row.key === 'inbox-keyword-revision')?.value ?? '0';
    return typeof digest === 'string' ? String(revision) : null;
  }

  private messages(turn: Turn): TextMessage[] {
    const rows = this.db.prepare(`SELECT server_id,direction,body,disposition FROM inbox_messages
      WHERE account=? AND conversation=? AND body IS NOT NULL ORDER BY platform_at DESC,rowid DESC LIMIT 20`)
      .all(this.account,turn.conversation);
    const last = rows[0];
    if (last?.server_id !== turn.wait_server_id || last.direction !== 'in' || last.disposition !== 'new') return [];
    const messages: TextMessage[] = [];
    let total = 0;
    for (const row of rows) {
      const text = String(row.body).trim();
      if (!text) continue;
      const length = Array.from(text).length;
      if (length > 2000 || total + length > 8000) break;
      total += length;
      messages.push({role:row.direction === 'in' ? 'customer' : 'self', text});
    }
    return messages.reverse();
  }

  private finish(conversation: string, reason: string | null = null, manual = false) {
    this.db.prepare(`UPDATE inbox_conversations SET wait_started_at=NULL,wait_until=NULL,wait_server_id=NULL,wait_expires_at=NULL,
      version=version+1,manual=max(manual,?3),manual_reason=CASE WHEN manual=1 THEN manual_reason ELSE coalesce(?4,manual_reason) END
      WHERE account=?1 AND conversation=?2`).run(this.account,conversation,Number(manual),reason);
  }

  private expire(now: number) {
    const expired = this.db.prepare(`SELECT conversation FROM inbox_drafts
      WHERE account=? AND state='pending' AND expires_at<?`).all(this.account,now);
    const waiting = this.db.prepare(`SELECT conversation FROM inbox_conversations
      WHERE account=? AND wait_expires_at<?`).all(this.account,now);
    for (const conversation of new Set([...expired,...waiting].map(row => String(row.conversation)))) {
      this.store.obsolete(conversation,'expired');
      this.finish(conversation,'expired');
    }
  }

  private next(): Attempt | undefined {
    const now = this.now();
    this.expire(now);
    const settings = this.settings();
    const keyword = this.keywordVersion();
    if (!keyword || !settings.requirements || inboxQuiet(now,settings.quietStart,settings.quietEnd)) return;
    const turns = this.db.prepare(`SELECT conversation,peer,sec_uid,version,wait_server_id,wait_expires_at FROM inbox_conversations
      WHERE account=?1 AND wait_until<=?2 AND wait_expires_at>=?2 AND manual=0 AND gap=0
      AND coalesce(other_until,0)<=?2 ORDER BY wait_until,conversation`).all(this.account,now) as Turn[];
    for (const turn of turns) {
      const key = [this.account,turn.conversation,turn.wait_server_id];
      if (!this.store.allowsReply(turn.peer,turn.sec_uid)) {
        this.store.obsolete(turn.conversation,'outside_scope');
        this.finish(turn.conversation);
        continue;
      }
      const prior = this.db.prepare(`SELECT version,state,model_request_id,settings_version,keyword_version,request_digest,retry_at
        FROM inbox_drafts WHERE account=? AND conversation=? AND last_server_id=? ORDER BY version DESC LIMIT 1`).get(...key);
      if (prior && (!['ready','receipt'].includes(String(prior.state)) || prior.version !== turn.version ||
          prior.settings_version !== this.store.version || prior.keyword_version !== keyword)) {
        this.store.obsolete(turn.conversation,'settings_changed');
        this.finish(turn.conversation);
        continue;
      }
      if (prior && Number(prior.retry_at) > now) continue;
      const messages = this.messages(turn);
      if (!messages.length || messages.at(-1)?.role !== 'customer') {
        this.store.obsolete(turn.conversation,'new_message');
        this.finish(turn.conversation);
        continue;
      }
      if (this.store.needsHuman(messages.at(-1)!.text)) {
        this.store.obsolete(turn.conversation,'settings_changed');
        this.finish(turn.conversation,'human_keyword',true);
        continue;
      }
      const wire = request('inbox-reply',{instruction:settings.requirements,messages},
        prior ? String(prior.model_request_id) : undefined);
      if (prior && wire.probe.digest !== prior.request_digest) {
        this.store.obsolete(turn.conversation,'new_message');
        this.finish(turn.conversation);
        continue;
      }
      if (!prior) this.db.prepare(`INSERT INTO inbox_drafts(account,conversation,last_server_id,version,state,
        model_request_id,request_digest,settings_version,keyword_version,expires_at) VALUES(?,?,?,?,'ready',?,?,?,?,?)`)
        .run(...key,turn.version,wire.probe.requestId,wire.probe.digest,this.store.version,keyword,turn.wait_expires_at);
      return {...turn,keyword,state:prior?.state === 'receipt' ? 'receipt' : 'ready',wire};
    }
  }

  private current(attempt: Attempt, now: number) {
    this.expire(now);
    const turn = this.db.prepare(`SELECT version,manual,gap,other_until,wait_server_id FROM inbox_conversations
      WHERE account=? AND conversation=?`).get(this.account,attempt.conversation);
    if (turn?.version !== attempt.version || turn.wait_server_id !== attempt.wait_server_id || turn.manual || turn.gap ||
        Number(turn.other_until) > now) return false;
    const sameKeywords = attempt.keyword === this.keywordVersion();
    if (!sameKeywords || !this.store.allowsReply(attempt.peer,attempt.sec_uid)) {
      this.store.obsolete(attempt.conversation,sameKeywords ? 'outside_scope' : 'settings_changed');
      this.finish(attempt.conversation);
      return false;
    }
    const {quietStart,quietEnd} = this.settings();
    return !inboxQuiet(now,quietStart,quietEnd);
  }

  async tick(signal: AbortSignal, checkIdentity: () => Promise<void> = async () => {}) {
    const attempt = this.store.duringListening(() => this.next());
    if (!attempt) return;
    const {conversation,wait_server_id,version,wire,state} = attempt;
    const key = [this.account,conversation,wait_server_id,version];
    const draft = (state: string, retryAt: number, body: string | null = null, reason: string | null = null, created = 0) => {
      this.db.prepare(`UPDATE inbox_drafts SET state=?,retry_at=?,body=?,reason=?,created_at=?
        WHERE account=? AND conversation=? AND last_server_id=? AND version=? AND state IN ('ready','receipt')`)
        .run(state,retryAt,body,reason,created,...key);
    };
    await checkIdentity();
    let result: {text?: unknown; handoff?: unknown} | undefined;
    let errorCode: string | undefined;
    try {
      const probe = state === 'receipt';
      result = await this.send(probe ? 'receipt' : 'inbox-reply',probe ? JSON.stringify(wire.probe) : wire.body,signal,
        Math.max(1,Math.min(probe ? 5000 : 98_000,attempt.wait_expires_at-this.now())), () => {
          if (!this.store.duringListening(() => {
            if (!this.current(attempt,this.now())) return false;
            draft('receipt',this.now()+retryMs);
            return true;
          })) throw Error('INBOX_NOT_CURRENT');
        });
    } catch (error) {
      signal.throwIfAborted();
      errorCode = error instanceof Error ? error.message : '';
      if (errorCode === 'INBOX_NOT_CURRENT') return;
      if (!errorCode.startsWith('AI_')) throw error;
    }
    await checkIdentity();
    this.store.duringListening(() => {
      const now = this.now();
      if (!this.current(attempt,now)) return;
      if (errorCode && errorCode !== 'AI_OUTPUT') {
        draft(state === 'ready' && ['AI_OFFLINE','AI_BUSY','AI_AUTH'].includes(errorCode) ? 'ready' : 'receipt',now+retryMs);
        return;
      }
      const text = typeof result?.text === 'string' ? result.text.trim() : '';
      const words = this.db.prepare("SELECT text FROM keyword_entries WHERE kind='forbidden' AND platform IN ('','douyin')")
        .all().map(row => normalizeKeyword(String(row.text)));
      const reason = result?.handoff === true && result.text === undefined ? 'model_handoff' :
        !text || result?.handoff !== undefined || Array.from(text).length > 100 || /[\p{Cc}\u2028\u2029]/u.test(text) || errorCode ? 'invalid_model_output' :
        containsKeyword(text,words) ? 'forbidden_word' : null;
      draft(reason ? 'obsolete' : 'pending',0,reason ? null : text,reason,reason ? 0 : now);
      this.finish(conversation,reason,!!reason);
    });
  }
}
