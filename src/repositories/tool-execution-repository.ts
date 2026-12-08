import type Database from "better-sqlite3";
import type {
  StepId,
  ToolExecution,
  ToolExecutionId,
  ToolExecutionStatus,
  TurnId,
} from "../types/index.js";
import { DatabaseError, InvalidStateError, NotFoundError } from "../errors/index.js";
import { generateId, now } from "./util.js";

interface ToolExecutionRow {
  id: string;
  turn_id: string;
  step_id: string | null;
  tool_call_id: string;
  tool_name: string;
  arguments: string;
  idempotency_key: string | null;
  status: ToolExecutionStatus;
  result: string | null;
  error: string | null;
  attempt: number;
  started_at: number | null;
  completed_at: number | null;
  created_at: number;
}

function toToolExecution(row: ToolExecutionRow): ToolExecution {
  let args: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(row.arguments);
    if (parsed != null && typeof parsed === "object" && !Array.isArray(parsed)) {
      args = parsed as Record<string, unknown>;
    } else {
      throw new Error("arguments 不是对象");
    }
  } catch (error) {
    throw new DatabaseError(`ToolExecution ${row.id} 的 arguments 无法解析`, error);
  }
  return {
    id: row.id as ToolExecutionId,
    turnId: row.turn_id as TurnId,
    stepId: (row.step_id ?? null) as StepId | null,
    toolCallId: row.tool_call_id,
    toolName: row.tool_name,
    arguments: args,
    idempotencyKey: row.idempotency_key,
    status: row.status,
    result: row.result,
    error: row.error,
    attempt: row.attempt,
    startedAt: row.started_at,
    completedAt: row.completed_at,
    createdAt: row.created_at,
  };
}

export interface CreateToolExecutionInput {
  id?: string;
  turnId: string;
  stepId?: string | null;
  toolCallId: string;
  toolName: string;
  arguments: Record<string, unknown>;
  idempotencyKey?: string | null;
}

/**
 * ToolExecution 持久化。
 *
 * 去重：同一 Turn 内 tool_call_id 唯一（UNIQUE(turn_id, tool_call_id)）。
 * 幂等：同一 Turn 内 idempotency_key 唯一（部分唯一索引）。
 * 状态：所有转换由带 WHERE 条件的 UPDATE 强制，非法转换抛 InvalidStateError。
 */
export class ToolExecutionRepository {
  constructor(private readonly db: Database.Database) {}

  /**
   * 按 (turnId, toolCallId) 去重创建；提供幂等键时优先复用相同键的记录。
   * 重复提交不会创建新记录，而是返回已有记录。
   */
  createOrGet(input: CreateToolExecutionInput): ToolExecution {
    const byCallId = this.getByToolCallId(input.turnId, input.toolCallId);
    if (byCallId) {
      return byCallId;
    }
    if (input.idempotencyKey) {
      const byKey = this.getByIdempotencyKey(input.turnId, input.idempotencyKey);
      if (byKey) {
        return byKey;
      }
    }

    const id = input.id ?? generateId();
    const timestamp = now();
    try {
      const insert = this.db.transaction(() => {
        this.db
          .prepare(
            `INSERT INTO tool_executions
               (id, turn_id, step_id, tool_call_id, tool_name, arguments, idempotency_key,
                status, result, error, attempt, started_at, completed_at, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, 'PENDING', NULL, NULL, 1, NULL, NULL, ?)`,
          )
          .run(
            id,
            input.turnId,
            input.stepId ?? null,
            input.toolCallId,
            input.toolName,
            JSON.stringify(input.arguments),
            input.idempotencyKey ?? null,
            timestamp,
          );
      });
      insert();
    } catch (error) {
      // UNIQUE 冲突（并发/重复提交）：回读已有记录而不是失败。
      const raced =
        this.getByToolCallId(input.turnId, input.toolCallId) ??
        (input.idempotencyKey ? this.getByIdempotencyKey(input.turnId, input.idempotencyKey) : null);
      if (raced) {
        return raced;
      }
      throw new DatabaseError("创建 ToolExecution 失败", error);
    }
    return this.requireById(id);
  }

  getById(id: string): ToolExecution | null {
    const row = this.db.prepare("SELECT * FROM tool_executions WHERE id = ?").get(id) as
      | ToolExecutionRow
      | undefined;
    return row ? toToolExecution(row) : null;
  }

  requireById(id: string): ToolExecution {
    const execution = this.getById(id);
    if (!execution) {
      throw new NotFoundError(`ToolExecution 不存在: ${id}`);
    }
    return execution;
  }

  getByToolCallId(turnId: string, toolCallId: string): ToolExecution | null {
    const row = this.db
      .prepare("SELECT * FROM tool_executions WHERE turn_id = ? AND tool_call_id = ?")
      .get(turnId, toolCallId) as ToolExecutionRow | undefined;
    return row ? toToolExecution(row) : null;
  }

  getByIdempotencyKey(turnId: string, idempotencyKey: string): ToolExecution | null {
    const row = this.db
      .prepare("SELECT * FROM tool_executions WHERE turn_id = ? AND idempotency_key = ?")
      .get(turnId, idempotencyKey) as ToolExecutionRow | undefined;
    return row ? toToolExecution(row) : null;
  }

  listByTurn(turnId: string): ToolExecution[] {
    const rows = this.db
      .prepare("SELECT * FROM tool_executions WHERE turn_id = ? ORDER BY created_at ASC, rowid ASC")
      .all(turnId) as ToolExecutionRow[];
    return rows.map(toToolExecution);
  }

  listByStatuses(
    statuses: readonly ToolExecutionStatus[],
    options: { turnId?: string } = {},
  ): ToolExecution[] {
    if (statuses.length === 0) {
      return [];
    }
    const placeholders = statuses.map(() => "?").join(", ");
    const params: unknown[] = [...statuses];
    let sql = `SELECT * FROM tool_executions WHERE status IN (${placeholders})`;
    if (options.turnId) {
      sql += " AND turn_id = ?";
      params.push(options.turnId);
    }
    sql += " ORDER BY created_at ASC, rowid ASC";
    const rows = this.db.prepare(sql).all(...params) as ToolExecutionRow[];
    return rows.map(toToolExecution);
  }

  markRunning(id: string): void {
    const result = this.db
      .prepare(
        `UPDATE tool_executions
         SET status = 'RUNNING', started_at = COALESCE(started_at, ?)
         WHERE id = ? AND status = 'PENDING'`,
      )
      .run(now(), id);
    if (result.changes === 0) {
      throw this.invalidTransition(id, "RUNNING");
    }
  }

  /** FAILED 重试：attempt 递增，重新进入 RUNNING。 */
  retryFailed(id: string): void {
    const result = this.db
      .prepare(
        `UPDATE tool_executions
         SET status = 'RUNNING', attempt = attempt + 1, started_at = ?, completed_at = NULL
         WHERE id = ? AND status = 'FAILED'`,
      )
      .run(now(), id);
    if (result.changes === 0) {
      throw this.invalidTransition(id, "RUNNING（重试）");
    }
  }

  markSucceeded(id: string, result: string): void {
    const updated = this.db
      .prepare(
        `UPDATE tool_executions
         SET status = 'SUCCEEDED', result = ?, error = NULL, completed_at = ?
         WHERE id = ? AND status = 'RUNNING'`,
      )
      .run(result, now(), id);
    if (updated.changes === 0) {
      throw this.invalidTransition(id, "SUCCEEDED");
    }
  }

  markFailed(id: string, error: string): void {
    const result = this.db
      .prepare(
        `UPDATE tool_executions
         SET status = 'FAILED', error = ?, completed_at = ?
         WHERE id = ? AND status = 'RUNNING'`,
      )
      .run(error, now(), id);
    if (result.changes === 0) {
      throw this.invalidTransition(id, "FAILED");
    }
  }

  markCancelled(id: string, reason: string): void {
    const result = this.db
      .prepare(
        `UPDATE tool_executions
         SET status = 'CANCELLED', error = ?, completed_at = ?
         WHERE id = ? AND status IN ('PENDING', 'RUNNING')`,
      )
      .run(reason, now(), id);
    if (result.changes === 0) {
      throw this.invalidTransition(id, "CANCELLED");
    }
  }

  /**
   * RUNNING → UNKNOWN。
   * 用于异常退出后恢复检查：执行中崩溃的记录不能简单当作 PENDING 重跑。
   */
  markUnknown(id: string, reason: string): void {
    const result = this.db
      .prepare(
        `UPDATE tool_executions
         SET status = 'UNKNOWN', error = ?, completed_at = ?
         WHERE id = ? AND status = 'RUNNING'`,
      )
      .run(reason, now(), id);
    if (result.changes === 0) {
      throw this.invalidTransition(id, "UNKNOWN");
    }
  }

  /**
   * 核查接口：批量把符合条件的 RUNNING 记录标记为 UNKNOWN（例如启动恢复检查）。
   * 返回受影响的记录数。
   */
  markStaleAsUnknown(
    input: { turnId?: string; toolName?: string; olderThanMs?: number; reason?: string } = {},
  ): number {
    const conditions = ["status = 'RUNNING'"];
    const params: unknown[] = [];
    if (input.turnId) {
      conditions.push("turn_id = ?");
      params.push(input.turnId);
    }
    if (input.toolName) {
      conditions.push("tool_name = ?");
      params.push(input.toolName);
    }
    if (input.olderThanMs !== undefined) {
      conditions.push("started_at IS NOT NULL AND started_at <= ?");
      params.push(now() - input.olderThanMs);
    }
    const reason = input.reason ?? "RUNNING 状态超时未更新，标记为 UNKNOWN 待核查";
    const result = this.db
      .prepare(
        `UPDATE tool_executions
         SET status = 'UNKNOWN', error = ?, completed_at = ?
         WHERE ${conditions.join(" AND ")}`,
      )
      .run(reason, now(), ...params);
    return result.changes;
  }

  /** 核查结论：UNKNOWN → SUCCEEDED（确认外部副作用已成功）。 */
  reconcileSucceeded(id: string, result: string): void {
    const updated = this.db
      .prepare(
        `UPDATE tool_executions
         SET status = 'SUCCEEDED', result = ?, error = NULL, completed_at = ?
         WHERE id = ? AND status = 'UNKNOWN'`,
      )
      .run(result, now(), id);
    if (updated.changes === 0) {
      throw this.invalidTransition(id, "SUCCEEDED（核查）");
    }
  }

  /** 核查结论：UNKNOWN → FAILED（确认外部副作用未成功或无法确认成功）。 */
  reconcileFailed(id: string, error: string): void {
    const updated = this.db
      .prepare(
        `UPDATE tool_executions
         SET status = 'FAILED', error = ?, completed_at = ?
         WHERE id = ? AND status = 'UNKNOWN'`,
      )
      .run(error, now(), id);
    if (updated.changes === 0) {
      throw this.invalidTransition(id, "FAILED（核查）");
    }
  }

  private invalidTransition(id: string, target: string): InvalidStateError {
    const execution = this.getById(id);
    if (!execution) {
      return new NotFoundError(`ToolExecution 不存在: ${id}`);
    }
    return new InvalidStateError(
      `ToolExecution 无法从 ${execution.status} 转为 ${target}: ${id}`,
    );
  }
}
