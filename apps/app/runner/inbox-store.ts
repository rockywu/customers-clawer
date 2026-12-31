import type { DatabaseSync } from 'node:sqlite';
import { containsKeyword, normalizeKeyword } from './keyword-text.js';

export type InboxMessage = {
  conversationId: string; serverId: string; clientId: string; peer: string;
  direction: 'in' | 'out'; type: 'text' | 'unknown'; text: string; timestamp: string | null;
  historical?: boolean; kind?: string;
};
export type InboxHistory = {status: 'complete' | 'partial' | 'unavailable' | 'failed'; coverage: Record<string, boolean>};
type Peer = {uid: string; secUid: string};
export type Outbound = {conversationId: string; peer: string; clientId: string; serverId: string | null;
  result: 'unknown' | 'confirmed' | 'rejected'};

const waitMs = 15_000;
const waitMax = 128;
export const inboxMaxAge = 30 * 60_000;
const maxClockSkew = 5 * 60_000;
const day = 24 * 60 * 60_000;

export function recordOutbound(db: DatabaseSync, account: string, event: Outbound) {
  if (!/^[0-9a-f]{32}$/.test(account) || !event.clientId || event.clientId.length > 256 ||
      !['unknown','confirmed','rejected'].includes(event.result) ||
      (event.result === 'confirmed' ? !/^[1-9]\d{0,23}$/.test(event.serverId ?? '') : event.serverId !== null))
    throw Error('INVALID_OUTBOUND_RECEIPT');
  db.prepare(`INSERT INTO inbox_outbound(account,conversation,peer,client_id,server_id,result) VALUES(?,?,?,?,?,?)
    ON CONFLICT(account,conversation,client_id) DO UPDATE SET server_id=excluded.server_id,result=excluded.result
    WHERE peer=excluded.peer AND (result='unknown' OR (result='rejected' AND excluded.result='confirmed'))`)
    .run(account, event.conversationId, event.peer, event.clientId, event.serverId, event.result);
}

export class InboxStore {
  private readonly uidToSec = new Map<string, string>();
  private readonly secToUid = new Map<string, string>();
  private readonly conflictedUids = new Set<string>();
  private readonly conflictedSec = new Set<string>();
  private readonly pending = new Map<string, {receivedAt: number; until: number; message: InboxMessage}>();
  private readonly activatedAt: number;
  private readonly resumedAt: number;
  private readonly customers: boolean;
  private readonly humanWords: string[];
  readonly version: number;
  private recovering = true;

  constructor(private readonly db: DatabaseSync, private readonly account: string,
              private readonly localAccount: string, private readonly owner: string, private readonly now = Date.now,
              private readonly authorized = () => {}) {
    const row = db.prepare('SELECT settings, activated_at, last_active, version FROM inbox_settings WHERE account=?').get(account);
    const settings = row && JSON.parse(String(row.settings));
    if (settings?.mode !== 'draft' || !['all','leads'].includes(settings.audience)) throw Error('off');
    this.customers = settings.audience === 'leads';
    this.humanWords = (settings.humanWords ?? []).map(normalizeKeyword);
    this.activatedAt = Number(row!.activated_at);
    this.resumedAt = Math.max(0, Number(row!.last_active));
    this.version = Number(row!.version);
  }

  checkpoints(): Record<string, string> {
    return Object.fromEntries(this.db.prepare('SELECT conversation,checkpoint FROM inbox_conversations WHERE account=? AND checkpoint IS NOT NULL')
      .all(this.account).map(row => [row.conversation, row.checkpoint]));
  }

  history(result: InboxHistory, checkpoints: Record<string, string>) {
    this.transaction(() => {
      const gap = this.db.prepare('UPDATE inbox_conversations SET gap=1,version=version+1 WHERE account=? AND conversation=? AND gap=0');
      for (const conversation of Object.keys(checkpoints)) {
        if (result.coverage[conversation] !== true && gap.run(this.account, conversation).changes)
          this.obsolete(conversation,'history_gap');
      }
      this.db.prepare(`UPDATE inbox_conversations SET checkpoint=coalesce(candidate,checkpoint),
        checkpoint_at=coalesce(candidate_at,checkpoint_at),candidate=NULL,candidate_at=NULL
        WHERE account=? AND candidate IS NOT NULL`).run(this.account);
      this.db.prepare('UPDATE inbox_settings SET history=? WHERE account=?').run(result.status, this.account);
    });
    this.recovering = false;
  }

  checkSettings() {
    const row = this.db.prepare('SELECT version FROM inbox_settings WHERE account=?').get(this.account);
    if (row?.version !== this.version) throw Error('settings_changed');
  }

  duringListening<Result>(effect: () => Result): Result | undefined {
    if (this.recovering) return;
    return this.transaction(() => {
      const row = this.db.prepare('SELECT status FROM inbox_settings WHERE account=?').get(this.account);
      if (row?.status === 'listening') return effect();
    });
  }

  allowsReply(peer: string, secUid: string) {
    if (this.conflictedUids.has(peer) || this.conflictedSec.has(secUid) ||
        (this.uidToSec.has(peer) && this.uidToSec.get(peer) !== secUid) ||
        (this.secToUid.has(secUid) && this.secToUid.get(secUid) !== peer)) return false;
    return !this.customers || this.leadEvidence(secUid,peer,null).found;
  }

  needsHuman(text: string) {
    return containsKeyword(text,this.humanWords);
  }

  obsolete(conversation: string, reason: string) {
    this.db.prepare("UPDATE inbox_drafts SET state='obsolete',body=NULL,reason=? WHERE account=? AND conversation=? AND state<>'obsolete'")
      .run(reason,this.account,conversation);
  }

  heartbeat() {
    if (this.recovering) return;
    if (!this.db.prepare('UPDATE inbox_settings SET last_active=max(last_active,?) WHERE account=? AND version=?')
      .run(this.now(),this.account,this.version).changes) throw Error('settings_changed');
  }

  private countUnmatched(count: number) {
    if (count && !this.db.prepare('UPDATE inbox_settings SET unmatched=unmatched+? WHERE account=? AND version=?')
      .run(count,this.account,this.version).changes) throw Error('settings_changed');
  }

  expire() {
    const now = this.now();
    let expired = 0;
    for (const [key, item] of this.pending) {
      if (item.until <= now) {
        this.pending.delete(key);
        expired++;
      }
    }
    this.countUnmatched(expired);
  }

  peers(peers: Peer[]) {
    this.expire();
    for (const {uid, secUid} of peers) {
      if (!/^[1-9]\d{0,19}$/.test(uid) || !/^[A-Za-z0-9_-]{10,256}$/.test(secUid)) continue;
      const oldSec = this.uidToSec.get(uid);
      const oldUid = this.secToUid.get(secUid);
      if (this.conflictedUids.has(uid) || this.conflictedSec.has(secUid) ||
          (oldSec && oldSec !== secUid) || (oldUid && oldUid !== uid)) {
        if (this.conflictedUids.size >= 10_000 || this.conflictedSec.size >= 10_000) throw Error('interrupted');
        this.conflictedUids.add(uid);
        this.conflictedSec.add(secUid);
        if (oldUid) this.conflictedUids.add(oldUid);
        if (oldSec) this.conflictedSec.add(oldSec);
        continue;
      }
      if (!oldSec) {
        if (this.uidToSec.size >= 10_000) throw Error('interrupted');
        this.uidToSec.set(uid, secUid);
        this.secToUid.set(secUid, uid);
      }
    }
    for (const [key, item] of this.pending) {
      if (this.accept(item.message, item.receivedAt)) this.pending.delete(key);
    }
  }

  receive(message: InboxMessage) {
    this.expire();
    const receivedAt = this.now();
    if (!message.serverId || this.accept(message, receivedAt)) return;
    const key = `${message.conversationId}/${message.serverId}`;
    if (this.pending.has(key)) return;
    if (this.pending.size >= waitMax) this.countUnmatched(1);
    else this.pending.set(key, {message, receivedAt, until: receivedAt + waitMs});
  }

  private leadEvidence(secUid: string, uid: string, receipt: string | null) {
    const checkJob = this.db.prepare(`SELECT 1 FROM jobs WHERE id=? AND platform='douyin'
      AND (owner=? OR (owner IS NULL AND account_id=?))`);
    let found = false;
    let program = false;
    for (const lead of this.db.prepare(`SELECT job,json_extract(local_path,'$.uid') AS uid,
      CASE WHEN ?2 IS NOT NULL AND json_extract(detail,'$.channel')='private_message'
      AND json_extract(detail,'$.delivery')='verified' AND json_extract(detail,'$.receipt')=?2
      THEN 1 ELSE 0 END AS receipt FROM leads WHERE subject=?1`).iterate(secUid,receipt)) {
      if (!checkJob.get(lead.job,this.owner,this.localAccount)) continue;
      if (lead.uid != null && lead.uid !== uid) return {found:false,program:false,conflict:true};
      found = true;
      program ||= lead.receipt === 1;
    }
    return {found,program,conflict:false};
  }

  private accept(message: InboxMessage, receivedAt: number) {
    if (this.conflictedUids.has(message.peer)) return true;
    const secUid = this.uidToSec.get(message.peer);
    if (!secUid) return false;
    if (this.conflictedSec.has(secUid)) return true;
    this.transaction(() => {
      const key = [this.account, message.conversationId];
      if (this.db.prepare('SELECT 1 FROM inbox_messages WHERE account=? AND conversation=? AND server_id=?').get(...key,message.serverId)) return;
      const ownReceipt = message.direction === 'out' && !!this.db.prepare(`SELECT 1 FROM inbox_outbound
        WHERE account=? AND conversation=? AND peer=? AND result<>'rejected' AND
        ((server_id=? AND (?='' OR client_id=?)) OR (server_id IS NULL AND client_id=? AND ?<>'')) LIMIT 1`)
        .get(...key,message.peer,message.serverId,message.clientId,message.clientId,message.clientId,message.clientId);
      const evidence = this.customers || (message.direction === 'out' && !ownReceipt) ?
        this.leadEvidence(secUid,message.peer,message.direction === 'out' && !ownReceipt ? message.serverId : null) : null;
      if (evidence?.conflict || (this.customers && !evidence?.found)) return;
      if (this.db.prepare(`SELECT 1 FROM inbox_conversations WHERE account=? AND ((peer=? AND sec_uid<>?) OR (sec_uid=? AND peer<>?)) LIMIT 1`)
          .get(this.account,message.peer,secUid,secUid,message.peer)) return;
      const conversation = this.db.prepare(`SELECT checkpoint_at,candidate_at,manual,wait_started_at,wait_until,wait_server_id,resumed_at
        FROM inbox_conversations WHERE account=? AND conversation=?`).get(...key);
      const parsed = message.timestamp ? Date.parse(message.timestamp) : NaN;
      const at = Number.isFinite(parsed) ? parsed : null;
      const checkpointAt = (message.historical ? conversation?.checkpoint_at :
        conversation?.candidate_at ?? conversation?.checkpoint_at) as number | null | undefined;
      const now = this.now();
      const beforeActivation = at !== null && at < this.activatedAt;
      const beforeResume = Number(conversation?.resumed_at ?? 0) > 0 &&
        (at === null ? !!message.historical : at <= Number(conversation?.resumed_at));
      const baseline = beforeResume || (!this.resumedAt && beforeActivation);
      const timeConflict = at !== null && at > now + maxClockSkew;
      const stale = at === null || timeConflict || now-at > inboxMaxAge ||
        (message.historical && this.resumedAt > 0 && at < this.resumedAt) || (checkpointAt != null && at < checkpointAt);
      const program = ownReceipt || evidence?.program;
      const other = message.direction === 'out' && !program && !beforeActivation && !beforeResume && !timeConflict &&
        !(message.historical && at !== null && at < this.resumedAt);
      const human = !baseline && message.direction === 'in' && (message.type !== 'text' || this.needsHuman(message.text));
      const olderHistory = !!message.historical && at !== null &&
        at < Math.max(Number(conversation?.checkpoint_at ?? 0),Number(conversation?.candidate_at ?? 0)) && !human && !other;
      const disposition = program ? 'program' : other ? 'other_reply' : baseline ? 'baseline' :
        (human || stale || message.direction === 'out') ? 'manual' : 'new';
      this.db.prepare(`INSERT OR IGNORE INTO inbox_conversations(account,conversation,peer,sec_uid) VALUES(?,?,?,?)`)
        .run(...key,message.peer,secUid);
      this.db.prepare(`INSERT INTO inbox_messages(account,conversation,server_id,direction,kind,platform_at,body,disposition)
        VALUES(?,?,?,?,?,?,?,?)`).run(...key,message.serverId,message.direction,message.kind ?? message.type,at,
          message.type === 'text' ? message.text : null,disposition);
      const position = this.recovering ? 'candidate' : 'checkpoint';
      const review = !baseline && !olderHistory && message.direction === 'in' && disposition === 'manual' ?
        human ? (message.type === 'text' ? 'human_keyword' : 'unsupported_message') :
          at === null || timeConflict ? 'unverified_time' : now-at > inboxMaxAge ? 'expired' : 'out_of_order' : null;
      this.db.prepare(`UPDATE inbox_conversations SET
        ${position}=CASE WHEN ?1>max(coalesce(checkpoint_at,0),coalesce(candidate_at,0)) THEN ?2 ELSE ${position} END,
        ${position}_at=CASE WHEN ?1>max(coalesce(checkpoint_at,0),coalesce(candidate_at,0)) THEN ?1 ELSE ${position}_at END,
        manual=max(manual,?3),other_until=CASE WHEN ?4 IS NULL THEN other_until ELSE max(coalesce(other_until,0),?4) END,
        manual_reason=CASE WHEN manual=1 THEN manual_reason WHEN ?5 IS NOT NULL THEN ?5
          WHEN ?6 THEN NULL ELSE manual_reason END,
        version=version+1 WHERE account=?7 AND conversation=?8`)
        .run(timeConflict ? null : at,message.serverId,Number(human),other ? (at ?? receivedAt)+day : null,
          review,Number(disposition === 'new' && !olderHistory),...key);
      if (baseline || olderHistory || (message.direction === 'out' && !other && at !== null && checkpointAt != null && at < checkpointAt)) return;
      const attempted = conversation?.wait_server_id != null && this.db.prepare(`SELECT 1 FROM inbox_drafts
        WHERE account=? AND conversation=? AND last_server_id=? LIMIT 1`).get(...key,conversation.wait_server_id);
      this.obsolete(message.conversationId,other ? 'other_reply' : 'new_message');
      if (disposition === 'new' && !conversation?.manual) {
        const priorStart = Number(conversation?.wait_started_at ?? 0);
        const priorEnd = Number(conversation?.wait_until ?? 0);
        const burst = !attempted && priorStart > 0 && (receivedAt < priorEnd || priorEnd === priorStart + 60_000);
        const start = burst ? priorStart : receivedAt;
        const end = burst ? Math.min(start + 60_000, Math.max(start,receivedAt) + 6000) : start + 10_000;
        this.db.prepare(`UPDATE inbox_conversations SET wait_started_at=?,wait_until=?,wait_server_id=?,wait_expires_at=?
          WHERE account=? AND conversation=?`).run(start,end,message.serverId,at!+inboxMaxAge,...key);
      } else {
        this.db.prepare(`UPDATE inbox_conversations SET wait_started_at=NULL,wait_until=NULL,wait_server_id=NULL,wait_expires_at=NULL
          WHERE account=? AND conversation=?`).run(...key);
      }
    });
    return true;
  }

  private transaction<Result>(effect: () => Result): Result {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.authorized();
      this.checkSettings();
      const result = effect();
      this.authorized();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
}
