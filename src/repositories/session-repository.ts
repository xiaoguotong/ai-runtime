import type Database from "better-sqlite3";
import type { Session, SessionId, SessionStatus } from "../types/index.js";
import { DatabaseError, NotFoundError } from "../errors/index.js";
import { generateId, now } from "./util.js";

interface SessionRow {
  id: string;
  title: string | null;
  status: SessionStatus;
  created_at: number;
  updated_at: number;
}

function toSession(row: SessionRow): Session {
  return {
    id: row.id as SessionId,
    title: row.title,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class SessionRepository {
  constructor(private readonly db: Database.Database) {}

  create(input: { id?: string; title?: string | null }): Session {
    const timestamp = now();
    const id = input.id ?? generateId();
    try {
      this.db
        .prepare(
          `INSERT INTO sessions (id, title, status, created_at, updated_at)
           VALUES (?, ?, 'ACTIVE', ?, ?)`,
        )
        .run(id, input.title ?? null, timestamp, timestamp);
    } catch (error) {
      throw new DatabaseError("创建 Session 失败", error);
    }
    return this.getById(id)!;
  }

  getById(id: string): Session | null {
    const row = this.db
      .prepare("SELECT * FROM sessions WHERE id = ?")
      .get(id) as SessionRow | undefined;
    return row ? toSession(row) : null;
  }

  requireById(id: string): Session {
    const session = this.getById(id);
    if (!session) {
      throw new NotFoundError(`Session 不存在: ${id}`);
    }
    return session;
  }

  list(options: { limit?: number; offset?: number } = {}): Session[] {
    const limit = options.limit ?? 100;
    const offset = options.offset ?? 0;
    const rows = this.db
      .prepare("SELECT * FROM sessions ORDER BY created_at DESC LIMIT ? OFFSET ?")
      .all(limit, offset) as SessionRow[];
    return rows.map(toSession);
  }

  updateStatus(id: string, status: SessionStatus): void {
    const result = this.db
      .prepare("UPDATE sessions SET status = ?, updated_at = ? WHERE id = ?")
      .run(status, now(), id);
    if (result.changes === 0) {
      throw new NotFoundError(`Session 不存在: ${id}`);
    }
  }
}
