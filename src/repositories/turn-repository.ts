import type Database from "better-sqlite3";
import type { SessionId, Turn, TurnId, TurnStatus } from "../types/index.js";
import { DatabaseError, InvalidStateError, NotFoundError } from "../errors/index.js";
import { generateId, now } from "./util.js";

interface TurnRow {
  id: string;
  session_id: string;
  input: string;
  status: TurnStatus;
  current_step: number;
  error: string | null;
  started_at: number | null;
  completed_at: number | null;
  created_at: number;
}

function toTurn(row: TurnRow): Turn {
  return {
    id: row.id as TurnId,
    sessionId: row.session_id as SessionId,
    input: row.input,
    status: row.status,
    currentStep: row.current_step,
    error: row.error,
    startedAt: row.started_at,
    completedAt: row.completed_at,
    createdAt: row.created_at,
  };
}

export class TurnRepository {
  constructor(private readonly db: Database.Database) {}

  create(input: { id?: string; sessionId: string; input: string }): Turn {
    const timestamp = now();
    const id = input.id ?? generateId();
    try {
      this.db
        .prepare(
          `INSERT INTO turns (id, session_id, input, status, current_step, created_at)
           VALUES (?, ?, ?, 'PENDING', 0, ?)`,
        )
        .run(id, input.sessionId, input.input, timestamp);
    } catch (error) {
      throw new DatabaseError("创建 Turn 失败", error);
    }
    return this.getById(id)!;
  }

  getById(id: string): Turn | null {
    const row = this.db.prepare("SELECT * FROM turns WHERE id = ?").get(id) as TurnRow | undefined;
    return row ? toTurn(row) : null;
  }

  requireById(id: string): Turn {
    const turn = this.getById(id);
    if (!turn) {
      throw new NotFoundError(`Turn 不存在: ${id}`);
    }
    return turn;
  }

  listBySession(sessionId: string): Turn[] {
    const rows = this.db
      .prepare("SELECT * FROM turns WHERE session_id = ? ORDER BY created_at ASC")
      .all(sessionId) as TurnRow[];
    return rows.map(toTurn);
  }

  markRunning(id: string): void {
    const result = this.db
      .prepare(
        "UPDATE turns SET status = 'RUNNING', started_at = COALESCE(started_at, ?) WHERE id = ? AND status = 'PENDING'",
      )
      .run(now(), id);
    if (result.changes === 0) {
      const turn = this.getById(id);
      if (!turn) {
        throw new NotFoundError(`Turn 不存在: ${id}`);
      }
      throw new InvalidStateError(`Turn 无法从 ${turn.status} 转为 RUNNING`);
    }
  }

  markCompleted(id: string): void {
    const result = this.db
      .prepare(
        "UPDATE turns SET status = 'COMPLETED', completed_at = ?, error = NULL WHERE id = ? AND status = 'RUNNING'",
      )
      .run(now(), id);
    if (result.changes === 0) {
      const turn = this.getById(id);
      if (!turn) {
        throw new NotFoundError(`Turn 不存在: ${id}`);
      }
      throw new InvalidStateError(`Turn 无法从 ${turn.status} 转为 COMPLETED`);
    }
  }

  markFailed(id: string, reason: string): void {
    const result = this.db
      .prepare(
        "UPDATE turns SET status = 'FAILED', completed_at = ?, error = ? WHERE id = ? AND status IN ('PENDING', 'RUNNING')",
      )
      .run(now(), reason, id);
    if (result.changes === 0) {
      const turn = this.getById(id);
      if (!turn) {
        throw new NotFoundError(`Turn 不存在: ${id}`);
      }
      throw new InvalidStateError(`Turn 无法从 ${turn.status} 转为 FAILED`);
    }
  }

  advanceStep(id: string): number {
    const result = this.db
      .prepare("UPDATE turns SET current_step = current_step + 1 WHERE id = ?")
      .run(id);
    if (result.changes === 0) {
      throw new NotFoundError(`Turn 不存在: ${id}`);
    }
    return this.requireById(id).currentStep;
  }
}
