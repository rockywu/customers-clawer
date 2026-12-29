import { sendRejection, type SendRejection } from 'playwright-tools/runtime';
import { isDouyinDirectConversation } from './douyin-inbox-entry.js';

/** Platform int64 values are never rounded through JavaScript Number. */
export function douyinId(value: unknown): string {
  if (typeof value === 'string' && /^[0-9]{1,24}$/.test(value)) return value;
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return String(value);
  const row = object(value);
  if (Number.isInteger(row.low) && Number.isInteger(row.high)) {
    const low = Number(row.low),
      high = Number(row.high);
    if (low < -2147483648 || low > 4294967295 || high < -2147483648 || high > 2147483647) return '';
    const id = (BigInt(high) << 32n) + BigInt.asUintN(32, BigInt(low));
    return id >= 0 ? id.toString() : '';
  }
  return '';
}
export function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
const string = (value: unknown): string => (typeof value === 'string' ? value : '');
function json(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}
function douyinTimestamp(value: unknown): string | null {
  if (typeof value === 'string') {
    const iso =
      /^([0-9]{4})-([0-9]{2})-([0-9]{2})T([0-9]{2}):([0-9]{2}):([0-9]{2})(?:\.([0-9]{1,3}))?(Z|([+-])([0-9]{2}):([0-9]{2}))$/.exec(
        value,
      );
    if (iso && iso[0] === value) {
      const year = Number(iso[1]),
        month = Number(iso[2]),
        day = Number(iso[3]),
        hour = Number(iso[4]),
        minute = Number(iso[5]),
        second = Number(iso[6]),
        offsetHour = Number(iso[10] ?? 0),
        offsetMinute = Number(iso[11] ?? 0);
      const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
      const daysInMonth = [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
      if (
        month < 1 ||
        month > 12 ||
        day < 1 ||
        day > daysInMonth[month - 1]! ||
        hour > 23 ||
        minute > 59 ||
        second > 59 ||
        offsetHour > 23 ||
        offsetMinute > 59 ||
        iso[8] === '-00:00'
      )
        return null;
      const milliseconds = Date.parse(value);
      return Number.isFinite(milliseconds) ? new Date(milliseconds).toISOString() : null;
    }
  }
  const time = douyinId(value);
  const numericTime = Number(time);
  const milliseconds = numericTime < 1e12 ? numericTime * 1000 : numericTime;
  return time &&
    Number.isSafeInteger(milliseconds) &&
    milliseconds > 0 &&
    milliseconds <= 8640000000000000
    ? new Date(milliseconds).toISOString()
    : null;
}
export interface DouyinMessage {
  conversationId: string;
  serverId: string;
  clientId: string;
  sender: string;
  peer: string;
  direction: 'in' | 'out';
  type: 'text' | 'unknown';
  kind?: string;
  text: string;
  timestamp: string | null;
  historical?: boolean;
  rejection?: SendRejection;
  debugMedia?: { kind: 'image' | 'video'; url: string | null };
}
function mediaKind(content: unknown, type: number) {
  const row = object(content),
    aweType = Number(row.aweType ?? row.awe_type);
  const image =
    aweType === 2702 ||
    [2, 5, 27].includes(type) ||
    !!(row.image || row.images || row.resource_url || row.inline_pic);
  const video =
    !image &&
    ([8, 15, 30].includes(type) ||
      !!(row.itemId || row.aweme_id || row.awemeId || row.video || row.video_id));
  return image ? 'image' : video ? 'video' : undefined;
}
/** Local debug presentation, adapted from the supplied douyin-im media decoder. */
function debugMedia(content: unknown, type: number): DouyinMessage['debugMedia'] {
  const kind = mediaKind(content,type);
  if (!kind) return undefined;
  const row = object(content), image = kind === 'image', video = kind === 'video';
  const safeUrl = (value: string): string | null => {
    try {
      const parsed = new URL(value);
      if (
        parsed.protocol !== 'https:' ||
        parsed.username ||
        parsed.password ||
        value.length > 4096 ||
        !['douyinpic.com', 'byteimg.com', 'douyincdn.com'].some(
          (host) => parsed.hostname === host || parsed.hostname.endsWith(`.${host}`),
        )
      )
        return null;
      return parsed.href;
    } catch {
      return null;
    }
  };
  const find = (value: unknown, depth = 0): string | null => {
    if (depth > 6) return null;
    if (typeof value === 'string') return safeUrl(value);
    if (!value || typeof value !== 'object') return null;
    for (const child of Object.values(value).slice(0, 80)) {
      const url = find(child, depth + 1);
      if (url) return url;
    }
    return null;
  };
  let url: string | null = null;
  const inline = typeof row.inline_pic === 'string' ? row.inline_pic.replace(/\s/g, '') : '';
  if (image && inline.length <= 700000) {
    const encoded = inline.replace(/^data:image\/(png|jpeg|gif|webp);base64,/, '');
    const mime = encoded.startsWith('iVBOR')
      ? 'png'
      : encoded.startsWith('/9j/')
        ? 'jpeg'
        : encoded.startsWith('R0lGOD')
          ? 'gif'
          : encoded.startsWith('UklGR')
            ? 'webp'
            : null;
    if (mime && /^[A-Za-z0-9+/]+={0,2}$/.test(encoded))
      url = `data:image/${mime};base64,${encoded}`;
  }
  const fields = video
    ? ['poster', 'cover', 'cover_url', 'thumb', 'thumbnail']
    : [
        'resource_url',
        'image',
        'images',
        'origin_url_list',
        'large_url_list',
        'medium_url_list',
        'url_list',
      ];
  for (const field of fields) {
    url ??= find(row[field]);
    if (url) break;
  }
  if (image) url ??= find(row);
  return { kind, url };
}
export function douyinMessages(
  raw: unknown,
  self: string,
  rejected?: (reason: string) => void,
  inbox = false,
): DouyinMessage[] {
  const reject = (reason: string): [] => {
    rejected?.(reason);
    return [];
  };
  if (!douyinId(self)) return reject('invalid_self');
  const root = object(raw),
    body = object(root.body);
  const notify = object(body.has_new_message_notify);
  const history = object(object(body.get_user_message).messages).messages;
  const historyRows = Array.isArray(history)
    ? history.flatMap((value) => {
        const group = object(value);
        if (!Array.isArray(group.messages)) return [value];
        const conversation = string(group.conversation_id ?? group.conversationId);
        return group.messages.flatMap((message) => {
          const row = object(message);
          const child = string(row.conversation_id ?? row.conversationId);
          if (!conversation || (child && child !== conversation))
            return reject('history_membership');
          return [{ ...row, conversation_id: conversation }];
        });
      })
    : null;
  const rows = Array.isArray(raw) ? raw : historyRows ? historyRows : [notify.message ?? raw];
  return rows.flatMap<DouyinMessage>((value) => {
    const row = object(value);
    const conversationId = string(row.conversationId ?? row.conversation_id);
    const members = conversationId.split(':');
    if (members.length !== 4 || !douyinId(members[2]) || !douyinId(members[3]))
      return reject('conversation_shape');
    const left = members[2]!,
      right = members[3]!;
    if ((left === self) === (right === self)) return reject('self_membership');
    const peer = left === self ? right : left;
    if (inbox && !isDouyinDirectConversation(conversationId, self, peer)) return reject('not_direct');
    const sender = douyinId(row.sender);
    if (sender !== self && sender !== peer) return reject('sender_membership');
    const suppliedId = douyinId(row.serverId ?? row.server_id ?? row.message_id);
    const serverId = inbox && !/^[1-9]\d{0,23}$/.test(suppliedId) ? '' : suppliedId;
    const ext = object(row.ext);
    const clientId = string(ext['s:client_message_id'] ?? row.clientId ?? row.client_id);
    if ((!serverId && !clientId) || clientId.length > 256) return reject('message_identity');
    const outer = json(row.content);
    const inner = object(outer).content;
    const content = inner === undefined ? outer : json(inner);
    const messageText = typeof content === 'string' ? content : object(content).text;
    if (inbox) {
      const types = [row.type,row.messageType,row.message_type].filter(value => value != null);
      const textType = types.length > 0 && types.every(value => value === 7 || value === '7');
      const media = mediaKind(content,NaN) ?? mediaKind(outer,NaN) ??
        types.map(value => mediaKind(undefined,typeof value === 'number' || typeof value === 'string' ? Number(value) : NaN)).find(Boolean);
      const knownText = textType && !media &&
        typeof messageText === 'string' && !!messageText.trim() && messageText.length <= 2000;
      const kind = knownText ? 'text' : media ??
        (textType ? 'invalid_text' : 'unknown');
      return [{conversationId, serverId, clientId, sender, peer, direction: sender === self ? 'out' : 'in',
        type: knownText ? 'text' : 'unknown', kind, text: knownText ? messageText : '',
        timestamp: douyinTimestamp(row.createdAt ?? row.created_at ?? row.create_time),
        ...(historyRows ? {historical:true} : {})}];
    }
    const messageType = Number(row.type ?? row.message_type);
    const media = debugMedia(content, Number(row.type ?? row.messageType ?? row.message_type));
    const knownText =
      typeof messageText === 'string' && ![2, 5, 8, 15, 27, 30].includes(messageType);
    const text = knownText ? messageText : '[暂不支持的消息类型]';
    if (!text || text.length > 2000) return reject('text_size');
    const timestamp = douyinTimestamp(row.createdAt ?? row.created_at ?? row.create_time);
    const rejection = sender === self ? sendRejection(row.aaasSendRejection) : null;
    return [
      {
        conversationId,
        serverId,
        clientId,
        sender,
        peer,
        direction: sender === self ? ('out' as const) : ('in' as const),
        type: knownText ? ('text' as const) : ('unknown' as const),
        text,
        timestamp,
        ...(rejection && rejection.client_id === clientId ? { rejection } : {}),
        ...(historyRows ? { historical: true } : {}),
        ...(media ? { debugMedia: media } : {}),
      },
    ];
  });
}

export function inboxMessages(raw: unknown, self: string, rejected?: (reason: string) => void) {
  return douyinMessages(raw, self, rejected, true);
}
export interface DouyinPeer {
  uid: string;
  secUid: string;
  name: string;
  conversationId?: string;
}
export function douyinPeers(raw: unknown): DouyinPeer[] {
  const root = object(raw),
    data = object(root.data);
  const rows =
    Array.isArray(root.data) && root.status_code === 0
      ? root.data
      : (root.users ?? root.user_list ?? data.users ?? data.user_list);
  if (!Array.isArray(rows)) return [];
  return rows.flatMap((value) => {
    const row = object(value),
      user = { ...row, ...object(row.user) };
    const uid = douyinId(user.uid ?? user.user_id);
    const secUid = string(user.sec_uid ?? user.secUid ?? user.sec_user_id);
    const name = string(user.nickname ?? user.nick_name ?? user.remark_name);
    if (!uid || !/^[A-Za-z0-9_-]{10,256}$/.test(secUid) || !name || name.length > 200) return [];
    const conversationId = string(row.conversation_id ?? row.con_id ?? user.conversation_id);
    return [{ uid, secUid, name, ...(conversationId ? { conversationId } : {}) }];
  });
}
