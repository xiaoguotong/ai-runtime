import type Database from "better-sqlite3";
import type { Step, StepId, StepStatus, StepType, TurnId } from "../types/index.js";
import { DatabaseError, InvalidStateError, NotFoundError } from "../errors/index.js";
import { generateId, now } from "./util.js";

interface StepRow {
  id: string;
  turn_id: string;
  step_index: number;
  type: StepType;
  status: StepStatus;
  input: string | null;
  output: string | null;
  error: string | null;
  started_at: number | null;
  completed_at: number | null;
}

function toStep(row: StepRow): Step {
  return {
    id: row.id as StepId,
    turnId: row.turn_id as TurnId,
    stepIndex: row.step_index,
    type: row.type,
    status: row.status,
    input: row.input,
    output: row.output,
    error: row.error,
    startedAt: row.started_at,
    completedAt: row.completed_at,
  };
}

export class StepRepository {
  constructor(private readonly db: Database.Database) {}

  create(input: {
    id?: string;
    turnId: string;
    stepIndex: number;
    type: StepType;
    input?: string | null;
  }): Step {
    const id = input.id ?? generateId();
    try {
      this.db
        .prepare(
          `INSERT INTO steps (id, turn_id, step_index, type, status, input)
           VALUES (?, ?, ?, ?, 'PENDING', ?)`,
        )
        .run(id, input.turnId, input.stepIndex, input.type, input.input ?? null);
    } catch (error) {
      throw new DatabaseError("创建 Step 失败（step_index 可能重复）", error);
    }
    return this.getById(id)!;
  }

  getById(id: string): Step | null {
    const row = this.db.prepare("SELECT * FROM steps WHERE id = ?").get(id) as StepRow | undefined;
    return row ? toStep(row) : null;
  }

  listByTurn(turnId: string): Step[] {
    const rows = this.db
      .prepare("SELECT * FROM steps WHERE turn_id = ? ORDER BY step_index ASC")
      .all(turnId) as StepRow[];
    return rows.map(toStep);
  }

  markRunning(id: string): void {
    const result = this.db
      .prepare(
        "UPDATE steps SET status = 'RUNNING', started_at = COALESCE(started_at, ?) WHERE id = ? AND status = 'PENDING'",
      )
      .run(now(), id);
    if (result.changes === 0) {
      throw new InvalidStateError(`Step 无法转为 RUNNING: ${id}`);
    }
  }

  markCompleted(id: string, output: string): void {
    const result = this.db
      .prepare(
        "UPDATE steps SET status = 'COMPLETED', output = ?, error = NULL, completed_at = ? WHERE id = ? AND status = 'RUNNING'",
      )
      .run(output, now(), id);
    if (result.changes === 0) {
      throw new InvalidStateError(`Step 无法转为 COMPLETED: ${id}`);
    }
  }

  markFailed(id: string, error: string): void {
    const result = this.db
      .prepare(
        "UPDATE steps SET status = 'FAILED', error = ?, completed_at = ? WHERE id = ? AND status IN ('PENDING', 'RUNNING')",
      )
      .run(error, now(), id);
    if (result.changes === 0) {
      const step = this.getById(id);
      if (!step) {
        throw new NotFoundError(`Step 不存在: ${id}`);
      }
      throw new InvalidStateError(`Step 无法从 ${step.status} 转为 FAILED`);
    }
  }
}
