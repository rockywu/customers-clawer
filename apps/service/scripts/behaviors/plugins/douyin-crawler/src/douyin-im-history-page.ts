/** Read the site's loaded IM models. No conversation selection, read receipt or send API. */
export const READ_DOUYIN_IM_HISTORY_SOURCE = `async function readDouyinHistory(arg) {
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
    let partial = false;
    let failed = false;
    for (const conversation of conversations) {
      let rows;
      try {
        if (typeof conversation.getMessageList === 'function') rows = await bounded(conversation.getMessageList());
        else if (typeof sdk.getConversationMessages === 'function') rows = await bounded(sdk.getConversationMessages({ conversation: conversation }));
      } catch (error) {
        if (!arg.inbox) throw error;
        partial = true;
        failed = true;
      }
      if (!Array.isArray(rows)) { partial = true; continue; }
      readable = true;
      // Read current SDK cache only. A larger platform history requires a verified paging adapter.
      const limit = arg.conversation ? 2000 : 100;
      if (rows.length > limit) partial = true;
      for (const row of rows.slice(-limit)) {
        if (!row || typeof row !== 'object') { partial = true; continue; }
        const content = row.content;
        if (!arg.inbox && typeof content === 'string' && content.length > 32768) continue;
        const projected = {
          conversationId: row.conversationId || row.conversation_id || conversation.id || conversation.conversationId || conversation.conversation_id,
          serverId: row.serverId || row.server_id || row.message_id,
          clientId: row.clientId || row.client_id,
          sender: row.sender,
          type: arg.inbox ? row.type : row.type == null ? row.message_type : row.type,
          content: arg.inbox && typeof content === 'string' && content.length > 32768 ? undefined : content,
          createdAt: row.createdAt == null ? (row.created_at == null ? row.create_time : row.created_at) : row.createdAt,
        };
        if (arg.inbox) {
          projected.messageType = row.messageType;
          projected.message_type = row.message_type;
          if (row.ext) projected.clientId = row.ext['s:client_message_id'] || projected.clientId;
        }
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
        } catch (_) { if (!arg.inbox) continue; }
        if (arg.inbox && (!encoded || encoded.length > 32768)) {
          delete projected.content;
          encoded = JSON.stringify(projected, function (_, value) {
            return typeof value === 'bigint' ? value.toString() : value;
          });
        }
        if (encoded.length <= 32768) messages.push(JSON.parse(encoded));
        else partial = true;
      }
    }
    return { status: readable || !selected.length ? 'supported' : failed ? 'read-failed' : 'unavailable', messages: messages,
      conversations: conversations.map(function (c) { return String(c.id || c.conversationId || c.conversation_id || ''); }),
      more: !arg.conversation && arg.offset + 5 < selected.length, ...(arg.inbox ? { partial: partial } : {}) };
  } catch (_) { return { status: 'read-failed', messages: [], more: false }; }
}`;
