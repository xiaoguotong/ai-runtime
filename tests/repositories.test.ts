import { describe, it, expect, beforeEach, afterEach } from "vitest";
import type Database from "better-sqlite3";
import { openDatabase } from "../src/db/database.js";
import { runMigrations } from "../src/db/migration.js";
import { migrations } from "../src/db/migrations/index.js";
import {
  SessionRepository,
  TurnRepository,
  StepRepository,
  MessageRepository,
} from "../src/repositories/index.js";
import { InvalidStateError, ValidationError, DatabaseError } from "../src/errors/index.js";

let db: Database.Database;
let sessions: SessionRepository;
let turns: TurnRepository;
let steps: StepRepository;
let messages: MessageRepository;

beforeEach(() => {
  db = openDatabase({ filePath: ":memory:" });
  runMigrations(db, migrations);
  sessions = new SessionRepository(db);
  turns = new TurnRepository(db);
  steps = new StepRepository(db);
  messages = new MessageRepository(db);
});

afterEach(() => db.close());

describe("SessionRepository", () => {
  it("creates and retrieves a session", () => {
    const session = sessions.create({ title: "test session" });
    expect(session.status).toBe("ACTIVE");
    expect(sessions.getById(session.id)).toEqual(session);
    expect(sessions.list()).toHaveLength(1);
  });

  it("enforces status updates", () => {
    const session = sessions.create({});
    sessions.updateStatus(session.id, "ARCHIVED");
    expect(sessions.requireById(session.id).status).toBe("ARCHIVED");
  });
});

describe("TurnRepository", () => {
  it("creates a turn under a session with PENDING status", () => {
    const session = sessions.create({});
    const turn = turns.create({ sessionId: session.id, input: "hello" });
    expect(turn.status).toBe("PENDING");
    expect(turn.currentStep).toBe(0);
    expect(turns.listBySession(session.id)).toHaveLength(1);
  });

  it("enforces valid status transitions", () => {
    const session = sessions.create({});
    const turn = turns.create({ sessionId: session.id, input: "hi" });
    expect(() => turns.markCompleted(turn.id)).toThrow(InvalidStateError);
    turns.markRunning(turn.id);
    expect(turns.requireById(turn.id).status).toBe("RUNNING");
    turns.markCompleted(turn.id);
    expect(turns.requireById(turn.id).completedAt).not.toBeNull();
  });

  it("marks failure with a reason", () => {
    const session = sessions.create({});
    const turn = turns.create({ sessionId: session.id, input: "hi" });
    turns.markRunning(turn.id);
    turns.markFailed(turn.id, "LLM timeout");
    expect(turns.requireById(turn.id).error).toBe("LLM timeout");
  });
});

describe("StepRepository", () => {
  it("keeps step_index unique and stable per turn", () => {
    const session = sessions.create({});
    const turn = turns.create({ sessionId: session.id, input: "hi" });
    const s1 = steps.create({ turnId: turn.id, stepIndex: 0, type: "LLM_REQUEST" });
    const s2 = steps.create({ turnId: turn.id, stepIndex: 1, type: "TOOL_BATCH" });
    expect(s1.stepIndex).toBe(0);
    expect(s2.stepIndex).toBe(1);
    expect(() =>
      steps.create({ turnId: turn.id, stepIndex: 1, type: "LLM_REQUEST" }),
    ).toThrow(DatabaseError);
    expect(steps.listByTurn(turn.id)).toHaveLength(2);
  });

  it("enforces step status transitions and records output/error", () => {
    const session = sessions.create({});
    const turn = turns.create({ sessionId: session.id, input: "hi" });
    const step = steps.create({ turnId: turn.id, stepIndex: 0, type: "LLM_REQUEST" });
    expect(() => steps.markCompleted(step.id, "x")).toThrow(InvalidStateError);
    steps.markRunning(step.id);
    steps.markCompleted(step.id, "answer");
    expect(steps.getById(step.id)?.output).toBe("answer");

    const step2 = steps.create({ turnId: turn.id, stepIndex: 1, type: "TOOL_BATCH" });
    steps.markRunning(step2.id);
    steps.markFailed(step2.id, "tool boom");
    expect(steps.getById(step2.id)?.error).toBe("tool boom");
  });
});

describe("MessageRepository", () => {
  it("persists role, content, tool_calls and tool_call_id", () => {
    const session = sessions.create({});
    const turn = turns.create({ sessionId: session.id, input: "read package.json" });
    messages.append({
      sessionId: session.id,
      turnId: turn.id,
      role: "user",
      content: "read package.json",
    });
    messages.append({
      sessionId: session.id,
      turnId: turn.id,
      role: "assistant",
      content: null,
      toolCalls: [{ id: "call-1", name: "read_file", arguments: { path: "package.json" } }],
    });
    messages.append({
      sessionId: session.id,
      turnId: turn.id,
      role: "tool",
      content: '{"name":"mini-agent-runtime"}',
      toolCallId: "call-1",
      createdAt: Date.now() + 1,
    });

    const list = messages.listByTurn(turn.id);
    expect(list.map((m) => m.role)).toEqual(["user", "assistant", "tool"]);
    expect(list[1]?.toolCalls?.[0]?.id).toBe("call-1");
    expect(list[1]?.toolCalls?.[0]?.name).toBe("read_file");
    expect(list[2]?.toolCallId).toBe("call-1");
  });

  it("rejects tool messages without toolCallId", () => {
    const session = sessions.create({});
    const turn = turns.create({ sessionId: session.id, input: "hi" });
    expect(() =>
      messages.append({ sessionId: session.id, turnId: turn.id, role: "tool", content: "x" }),
    ).toThrow(ValidationError);
  });
});
