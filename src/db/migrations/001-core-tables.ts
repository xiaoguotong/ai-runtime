import type { Migration } from "../migration.js";

export const migration001CoreTables: Migration = {
  version: 1,
  name: "v1-core-tables",
  sql: `
    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      title TEXT,
      status TEXT NOT NULL DEFAULT 'ACTIVE',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS turns (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      input TEXT NOT NULL,
      status TEXT NOT NULL,
      current_step INTEGER NOT NULL DEFAULT 0,
      error TEXT,
      started_at INTEGER,
      completed_at INTEGER,
      created_at INTEGER NOT NULL,
      FOREIGN KEY(session_id) REFERENCES sessions(id)
    );

    CREATE INDEX IF NOT EXISTS idx_turns_session
      ON turns(session_id, created_at);

    CREATE TABLE IF NOT EXISTS steps (
      id TEXT PRIMARY KEY,
      turn_id TEXT NOT NULL,
      step_index INTEGER NOT NULL,
      type TEXT NOT NULL,
      status TEXT NOT NULL,
      input TEXT,
      output TEXT,
      error TEXT,
      started_at INTEGER,
      completed_at INTEGER,
      FOREIGN KEY(turn_id) REFERENCES turns(id),
      UNIQUE(turn_id, step_index)
    );

    CREATE INDEX IF NOT EXISTS idx_steps_turn
      ON steps(turn_id, step_index);

    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      turn_id TEXT NOT NULL,
      role TEXT NOT NULL,
      content TEXT,
      tool_calls TEXT,
      tool_call_id TEXT,
      created_at INTEGER NOT NULL,
      FOREIGN KEY(session_id) REFERENCES sessions(id),
      FOREIGN KEY(turn_id) REFERENCES turns(id)
    );

    CREATE INDEX IF NOT EXISTS idx_messages_turn
      ON messages(turn_id, created_at);
  `,
};
