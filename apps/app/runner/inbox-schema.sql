CREATE TABLE IF NOT EXISTS inbox_settings (
  account TEXT PRIMARY KEY, settings TEXT NOT NULL, activation TEXT NOT NULL,
  activated_at INTEGER NOT NULL, last_active INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 1, status TEXT NOT NULL DEFAULT 'off',
  history TEXT, unmatched INTEGER NOT NULL DEFAULT 0,
  verification_required INTEGER NOT NULL DEFAULT 0, paused_revision INTEGER
);
CREATE TABLE IF NOT EXISTS inbox_conversations (
  account TEXT NOT NULL, conversation TEXT NOT NULL, peer TEXT NOT NULL, sec_uid TEXT NOT NULL,
  checkpoint TEXT, checkpoint_at INTEGER, candidate TEXT, candidate_at INTEGER,
  gap INTEGER NOT NULL DEFAULT 0,
  manual INTEGER NOT NULL DEFAULT 0, other_until INTEGER,
  wait_started_at INTEGER, wait_until INTEGER, manual_reason TEXT,
  wait_server_id TEXT, wait_expires_at INTEGER, resumed_at INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(account, conversation)
);
CREATE TABLE IF NOT EXISTS inbox_messages (
  account TEXT NOT NULL, conversation TEXT NOT NULL, server_id TEXT NOT NULL,
  direction TEXT NOT NULL, kind TEXT NOT NULL, platform_at INTEGER, body TEXT,
  disposition TEXT NOT NULL,
  PRIMARY KEY(account, conversation, server_id)
);
CREATE TABLE IF NOT EXISTS inbox_drafts (
  account TEXT NOT NULL, conversation TEXT NOT NULL, last_server_id TEXT NOT NULL,
  version INTEGER NOT NULL, state TEXT NOT NULL, body TEXT,
  model_request_id TEXT, reason TEXT, created_at INTEGER NOT NULL DEFAULT 0,
  request_digest TEXT, settings_version INTEGER, keyword_version TEXT,
  retry_at INTEGER NOT NULL DEFAULT 0, expires_at INTEGER,
  PRIMARY KEY(account, conversation, last_server_id, version)
);
CREATE TABLE IF NOT EXISTS inbox_outbound (
  account TEXT NOT NULL, conversation TEXT NOT NULL, peer TEXT NOT NULL,
  client_id TEXT NOT NULL, server_id TEXT, result TEXT NOT NULL,
  PRIMARY KEY(account, conversation, client_id)
);
CREATE INDEX IF NOT EXISTS inbox_outbound_server ON inbox_outbound(account, conversation, server_id);
CREATE INDEX IF NOT EXISTS inbox_conversation_peer ON inbox_conversations(account, peer);
CREATE INDEX IF NOT EXISTS inbox_conversation_sec ON inbox_conversations(account, sec_uid);
CREATE INDEX IF NOT EXISTS inbox_leads_by_subject ON leads(subject);
CREATE INDEX IF NOT EXISTS inbox_drafts_state ON inbox_drafts(account,state);
CREATE INDEX IF NOT EXISTS inbox_message_order ON inbox_messages(account,conversation,platform_at);
