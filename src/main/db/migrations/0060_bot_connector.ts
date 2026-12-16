import { Effect } from "effect"
import { SqlClient } from "effect/sql"

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  yield* sql`CREATE TABLE bot_connector (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('telegram', 'slack', 'github', 'linear')),
    config TEXT NOT NULL,
    allowed TEXT NOT NULL DEFAULT '[]',
    pending TEXT NOT NULL DEFAULT '[]',
    cursor TEXT,
    error TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`
  yield* sql`CREATE TABLE bot_conversation (
    connector_id TEXT NOT NULL REFERENCES bot_connector(id) ON DELETE CASCADE,
    key TEXT NOT NULL,
    thread_id TEXT NOT NULL REFERENCES thread(id) ON DELETE CASCADE,
    PRIMARY KEY (connector_id, key)
  )`
  yield* sql`CREATE INDEX bot_conversation_thread ON bot_conversation (thread_id)`
  yield* sql`CREATE TABLE bot_request (
    message_id TEXT PRIMARY KEY,
    connector_id TEXT NOT NULL REFERENCES bot_connector(id) ON DELETE CASCADE,
    thread_id TEXT NOT NULL REFERENCES thread(id) ON DELETE CASCADE,
    reply_to TEXT NOT NULL,
    answered_by TEXT,
    created_at TEXT NOT NULL
  )`
  yield* sql`CREATE TABLE bot_event (
    connector_id TEXT NOT NULL REFERENCES bot_connector(id) ON DELETE CASCADE,
    event_id TEXT NOT NULL,
    seen_at TEXT NOT NULL,
    PRIMARY KEY (connector_id, event_id)
  )`
})
