import type Database from "better-sqlite3";
import type { Message, MessageRole, SessionId, ToolCall, TurnId } from "../types/index.js";
import { DatabaseError, ValidationError } from "../errors/index.js";
import { generateId, now } from "./util.js";

interface MessageRow {
  id: string;
  session_id: string;
  turn_id: string;
  role: MessageRole;
  content: string | null;
  tool_calls: string | null;
  tool_call_id: string | null;
  created_at: number;
}

function toMessage(row: MessageRow): Message {
  let toolCalls: ToolCall[] | null = null;
  if (row.tool_calls) {
    try {
      toolCalls = JSON.parse(row.tool_calls) as ToolCall[];
    } catch (error) {
      throw new DatabaseError(`消息 ${row.id} 的 tool_calls 无法解析`, error);
    }
  }
  return {
    id: row.id,
    sessionId: row.session_id as SessionId,
    turnId: row.turn_id as TurnId,
    role: row.role,
    content: row.content,
    toolCalls,
    toolCallId: row.tool_call_id,
    createdAt: row.created_at,
  };
}

export interface AppendMessageInput {
  id?: string;
  sessionId: string;
  turnId: string;
  role: MessageRole;
  content?: string | null;
  toolCalls?: ToolCall[] | null;
  toolCallId?: string | null;
  createdAt?: number;
}

export class MessageRepository {
  constructor(private readonly db: Database.Database) {}

  append(input: AppendMessageInput): Message {
    if (input.role === "tool" && !input.toolCallId) {
      throw new ValidationError("role 为 tool 的消息必须提供 toolCallId");
    }
    const id = input.id ?? generateId();
    const createdAt = input.createdAt ?? now();
    const toolCallsJson = input.toolCalls && input.toolCalls.length > 0
      ? JSON.stringify(input.toolCalls)
      : null;
    try {
      this.db
        .prepare(
          `INSERT INTO messages (id, session_id, turn_id, role, content, tool_calls, tool_call_id, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          input.sessionId,
          input.turnId,
          input.role,
          input.content ?? null,
          toolCallsJson,
          input.toolCallId ?? null,
          createdAt,
        );
    } catch (error) {
      throw new DatabaseError("写入 Message 失败", error);
    }
    return this.getById(id)!;
  }

  getById(id: string): Message | null {
    const row = this.db.prepare("SELECT * FROM messages WHERE id = ?").get(id) as MessageRow | undefined;
    return row ? toMessage(row) : null;
  }

  listByTurn(turnId: string): Message[] {
    const rows = this.db
      .prepare("SELECT * FROM messages WHERE turn_id = ? ORDER BY created_at ASC, rowid ASC")
      .all(turnId) as MessageRow[];
    return rows.map(toMessage);
  }

  listBySession(sessionId: string): Message[] {
    const rows = this.db
      .prepare("SELECT * FROM messages WHERE session_id = ? ORDER BY created_at ASC, rowid ASC")
      .all(sessionId) as MessageRow[];
    return rows.map(toMessage);
  }
}
