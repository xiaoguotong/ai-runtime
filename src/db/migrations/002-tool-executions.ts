import type { Migration } from "../migration.js";

export const migration002ToolExecutions: Migration = {
  version: 2,
  name: "v2-tool-executions",
  sql: `
    CREATE TABLE IF NOT EXISTS tool_executions (
      id TEXT PRIMARY KEY,
      turn_id TEXT NOT NULL,
      step_id TEXT,
      tool_call_id TEXT NOT NULL,
      tool_name TEXT NOT NULL,
      arguments TEXT NOT NULL,
      idempotency_key TEXT,
      status TEXT NOT NULL DEFAULT 'PENDING',
      result TEXT,
      error TEXT,
      attempt INTEGER NOT NULL DEFAULT 1,
      started_at INTEGER,
      completed_at INTEGER,
      created_at INTEGER NOT NULL,
      FOREIGN KEY(turn_id) REFERENCES turns(id),
      FOREIGN KEY(step_id) REFERENCES steps(id),
      UNIQUE(turn_id, tool_call_id)
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_tool_executions_idempotency
      ON tool_executions(turn_id, idempotency_key)
      WHERE idempotency_key IS NOT NULL;

    CREATE INDEX IF NOT EXISTS idx_tool_executions_turn
      ON tool_executions(turn_id, created_at);

    CREATE INDEX IF NOT EXISTS idx_tool_executions_status
      ON tool_executions(status);
  `,
};
