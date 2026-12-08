import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import type Database from "better-sqlite3";
import { openDatabase } from "../src/db/database.js";
import { runMigrations } from "../src/db/migration.js";
import { migrations } from "../src/db/migrations/index.js";
import {
  SessionRepository,
  TurnRepository,
  ToolExecutionRepository,
} from "../src/repositories/index.js";
import { ToolRegistry } from "../src/tools/registry.js";
import { ToolExecutor } from "../src/tools/executor.js";
import { ToolDispatcher } from "../src/tools/dispatcher.js";
import { readFileTool } from "../src/tools/file-tools.js";
import { ToolError, InvalidStateError } from "../src/errors/index.js";
import type { Tool, ToolContext } from "../src/tools/types.js";
import type { ToolCall } from "../src/types/index.js";

interface Harness {
  db: Database.Database;
  sessions: SessionRepository;
  turns: TurnRepository;
  executions: ToolExecutionRepository;
  registry: ToolRegistry;
  executor: ToolExecutor;
  dispatcher: ToolDispatcher;
  workspaceRoot: string;
}

let h: Harness;
let db: Database.Database;
let dbFile: string;
let workspaceRoot: string;

beforeEach(async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "tool-exec-test-"));
  workspaceRoot = path.join(dir, "workspace");
  dbFile = path.join(dir, "data", "runtime.db");
  await fs.mkdir(workspaceRoot, { recursive: true });
  db = openDatabase({ filePath: dbFile });
  runMigrations(db, migrations);
  const sessions = new SessionRepository(db);
  const turns = new TurnRepository(db);
  const executions = new ToolExecutionRepository(db);
  const registry = new ToolRegistry();
  registry.register(readFileTool);
  const executor = new ToolExecutor({ registry, executions });
  const dispatcher = new ToolDispatcher({ executions, executor });
  h = { db, sessions, turns, executions, registry, executor, dispatcher, workspaceRoot };
});

afterEach(async () => {
  db.close();
  await fs.rm(path.dirname(dbFile), { recursive: true, force: true });
});

function makeTurn(): string {
  const session = h.sessions.create({});
  const turn = h.turns.create({ sessionId: session.id, input: "test" });
  return turn.id;
}

function context(): ToolContext {
  return { workspaceRoot };
}

async function dispatch(turnId: string, call: ToolCall) {
  return h.dispatcher.dispatch(call, { turnId, workspaceRoot });
}

const readFileCall: ToolCall = {
  id: "call-read-1",
  name: "read_file",
  arguments: { path: "package.json" },
};

const countingSchema = z.object({});

function makeCountingTool(onExecute: () => void): Tool<z.infer<typeof countingSchema>> {
  return {
    name: "counting_read",
    description: "counts executions",
    parameters: countingSchema,
    jsonSchema: { type: "object", properties: {}, additionalProperties: false },
    async execute() {
      onExecute();
      return "package-content";
    },
  };
}

describe("ToolExecutionRepository", () => {
  it("dedups by (turnId, toolCallId): repeated submission reuses the same record", () => {
    const turnId = makeTurn();
    const first = h.executions.createOrGet({
      turnId,
      toolCallId: "call-1",
      toolName: "read_file",
      arguments: { path: "a.txt" },
    });
    const second = h.executions.createOrGet({
      turnId,
      toolCallId: "call-1",
      toolName: "read_file",
      arguments: { path: "a.txt" },
    });

    expect(second.id).toBe(first.id);
    expect(h.executions.listByTurn(turnId)).toHaveLength(1);
    expect(first.status).toBe("PENDING");
    expect(first.attempt).toBe(1);
  });

  it("reuses the execution with the same idempotency key even when the tool call id differs", () => {
    const turnId = makeTurn();
    const first = h.executions.createOrGet({
      turnId,
      toolCallId: "call-1",
      toolName: "write_file",
      arguments: { path: "a.txt", content: "hello" },
      idempotencyKey: "idem-key-1",
    });
    const second = h.executions.createOrGet({
      turnId,
      toolCallId: "call-2",
      toolName: "write_file",
      arguments: { path: "a.txt", content: "hello" },
      idempotencyKey: "idem-key-1",
    });

    expect(second.id).toBe(first.id);
    expect(second.toolCallId).toBe("call-1");
    expect(h.executions.listByTurn(turnId)).toHaveLength(1);
  });

  it("allows different turns to use the same tool call id", () => {
    const turnA = makeTurn();
    const turnB = makeTurn();
    const a = h.executions.createOrGet({ turnId: turnA, toolCallId: "call-1", toolName: "read_file", arguments: {} });
    const b = h.executions.createOrGet({ turnId: turnB, toolCallId: "call-1", toolName: "read_file", arguments: {} });
    expect(a.id).not.toBe(b.id);
  });

  it("enforces state transitions and rejects invalid ones", () => {
    const turnId = makeTurn();
    const execution = h.executions.createOrGet({
      turnId,
      toolCallId: "call-1",
      toolName: "read_file",
      arguments: {},
    });

    h.executions.markRunning(execution.id);
    h.executions.markSucceeded(execution.id, "ok");
    expect(h.executions.requireById(execution.id).status).toBe("SUCCEEDED");

    expect(() => h.executions.markFailed(execution.id, "late")).toThrow(InvalidStateError);
    expect(() => h.executions.markRunning(execution.id)).toThrow(InvalidStateError);
    expect(() => h.executions.reconcileSucceeded(execution.id, "again")).toThrow(InvalidStateError);
  });

  it("lists executions by status with an optional turn filter", () => {
    const turnA = makeTurn();
    const turnB = makeTurn();
    const a = h.executions.createOrGet({ turnId: turnA, toolCallId: "call-1", toolName: "t", arguments: {} });
    h.executions.createOrGet({ turnId: turnB, toolCallId: "call-1", toolName: "t", arguments: {} });
    h.executions.markRunning(a.id);

    const runningInA = h.executions.listByStatuses(["RUNNING"], { turnId: turnA });
    expect(runningInA).toHaveLength(1);
    expect(runningInA[0]?.id).toBe(a.id);
    expect(h.executions.listByStatuses(["RUNNING"])).toHaveLength(1);
    expect(h.executions.listByStatuses([])).toHaveLength(0);
  });
});

describe("ToolExecutor", () => {
  it("runs a PENDING record to SUCCEEDED and persists the result", async () => {
    const turnId = makeTurn();
    const execution = h.executions.createOrGet({
      turnId,
      toolCallId: "call-1",
      toolName: "read_file",
      arguments: { path: "package.json" },
    });
    await fs.writeFile(path.join(workspaceRoot, "package.json"), '{"name":"demo"}', "utf8");

    const outcome = await h.executor.execute(execution, context());

    expect(outcome.status).toBe("SUCCEEDED");
    expect(outcome.result).toContain("demo");
    const saved = h.executions.requireById(execution.id);
    expect(saved.status).toBe("SUCCEEDED");
    expect(saved.result).toContain("demo");
    expect(saved.startedAt).not.toBeNull();
    expect(saved.completedAt).not.toBeNull();
  });

  it("marks a record FAILED with the error reason when the tool throws", async () => {
    const turnId = makeTurn();
    const execution = h.executions.createOrGet({
      turnId,
      toolCallId: "call-1",
      toolName: "read_file",
      arguments: { path: "missing.txt" },
    });

    const outcome = await h.executor.execute(execution, context());

    expect(outcome.status).toBe("FAILED");
    expect(outcome.error).toContain("读取文件失败");
    const saved = h.executions.requireById(execution.id);
    expect(saved.status).toBe("FAILED");
    expect(saved.error).toContain("读取文件失败");
  });

  it("marks a record FAILED when Zod validation rejects the arguments", async () => {
    const turnId = makeTurn();
    const execution = h.executions.createOrGet({
      turnId,
      toolCallId: "call-1",
      toolName: "read_file",
      arguments: { path: 123 },
    });

    const outcome = await h.executor.execute(execution, context());

    expect(outcome.status).toBe("FAILED");
    expect(outcome.error).toContain("参数无效");
    expect(h.executions.requireById(execution.id).status).toBe("FAILED");
  });
});

describe("ToolDispatcher (V2 required scenarios)", () => {
  it("scenario 1: successful execution is persisted as SUCCEEDED", async () => {
    const turnId = makeTurn();
    await fs.writeFile(path.join(workspaceRoot, "package.json"), '{"name":"demo"}', "utf8");

    const result = await dispatch(turnId, readFileCall);

    expect(result.isError).toBeUndefined();
    expect(result.content).toContain("demo");
    expect(h.executions.getByToolCallId(turnId, "call-read-1")?.status).toBe("SUCCEEDED");
  });

  it("scenario 2: failed execution is persisted as FAILED with the error", async () => {
    const turnId = makeTurn();
    const call: ToolCall = { id: "call-missing", name: "read_file", arguments: { path: "nope.txt" } };

    const result = await dispatch(turnId, call);

    expect(result.isError).toBe(true);
    expect(result.content).toContain("ERROR:");
    const saved = h.executions.getByToolCallId(turnId, "call-missing");
    expect(saved?.status).toBe("FAILED");
    expect(saved?.error).toContain("读取文件失败");
  });

  it("scenario 3: the same tool call submitted twice creates exactly one record and executes once", async () => {
    const turnId = makeTurn();
    let executeCount = 0;
    h.registry.register(makeCountingTool(() => {
      executeCount += 1;
    }));

    const call: ToolCall = { id: "call-count-1", name: "counting_read", arguments: {} };
    const first = await dispatch(turnId, call);
    const second = await dispatch(turnId, call);

    expect(executeCount).toBe(1);
    expect(second.content).toBe(first.content);
    expect(h.executions.listByTurn(turnId)).toHaveLength(1);
    expect(h.executions.getByToolCallId(turnId, call.id)?.status).toBe("SUCCEEDED");
  });

  it("scenario 4: a stale RUNNING record from a crashed process becomes UNKNOWN and is not re-run", async () => {
    const turnId = makeTurn();
    let executeCount = 0;
    h.registry.register(makeCountingTool(() => {
      executeCount += 1;
    }));

    // 模拟进程崩溃：执行记录停在 RUNNING
    const execution = h.executions.createOrGet({
      turnId,
      toolCallId: "call-crash",
      toolName: "counting_read",
      arguments: {},
    });
    h.executions.markRunning(execution.id);

    const result = await dispatch(turnId, { id: "call-crash", name: "counting_read", arguments: {} });

    expect(executeCount).toBe(0);
    expect(result.isError).toBe(true);
    expect(result.content).toContain("UNKNOWN");
    const saved = h.executions.requireById(execution.id);
    expect(saved.status).toBe("UNKNOWN");
    expect(saved.attempt).toBe(1);
  });

  it("scenario 5: UNKNOWN records are never blindly retried; verification reconciles them", async () => {
    const turnId = makeTurn();
    let executeCount = 0;
    h.registry.register(makeCountingTool(() => {
      executeCount += 1;
    }));

    const execution = h.executions.createOrGet({
      turnId,
      toolCallId: "call-unknown",
      toolName: "counting_read",
      arguments: {},
    });
    // 外部操作可能已成功，但本地未保存结果
    h.executions.markRunning(execution.id);
    h.executions.markUnknown(execution.id, "simulated crash");

    // 1) 直接重派发：禁止盲目重试
    const guarded = await dispatch(turnId, { id: "call-unknown", name: "counting_read", arguments: {} });
    expect(guarded.isError).toBe(true);
    expect(guarded.content).toContain("UNKNOWN");
    expect(executeCount).toBe(0);
    expect(h.executions.requireById(execution.id).status).toBe("UNKNOWN");

    // 2) 核查接口确认外部副作用已成功
    h.executions.reconcileSucceeded(execution.id, "external-op-result");

    // 3) 再次派发：返回核查结果，不重复执行
    const verified = await dispatch(turnId, { id: "call-unknown", name: "counting_read", arguments: {} });
    expect(verified.isError).toBeUndefined();
    expect(verified.content).toBe("external-op-result");
    expect(executeCount).toBe(0);
    expect(h.executions.requireById(execution.id).status).toBe("SUCCEEDED");
  });

  it("retries a FAILED record with an incremented attempt and can succeed", async () => {
    const turnId = makeTurn();
    let attempts = 0;
    const flakyTool: Tool<Record<string, never>> = {
      name: "flaky",
      description: "fails on the first attempt",
      parameters: z.object({}),
      jsonSchema: { type: "object", properties: {}, additionalProperties: false },
      async execute() {
        attempts += 1;
        if (attempts === 1) {
          throw new ToolError("flaky failure");
        }
        return "recovered";
      },
    };
    h.registry.register(flakyTool);

    const call: ToolCall = { id: "call-flaky", name: "flaky", arguments: {} };
    const first = await dispatch(turnId, call);
    expect(first.isError).toBe(true);

    const second = await dispatch(turnId, call);
    expect(second.isError).toBeUndefined();
    expect(second.content).toBe("recovered");

    const saved = h.executions.getByToolCallId(turnId, "call-flaky");
    expect(saved?.status).toBe("SUCCEEDED");
    expect(saved?.attempt).toBe(2);
  });

  it("supports a caller-provided idempotency key instead of the derived one", async () => {
    const turnId = makeTurn();
    let executeCount = 0;
    h.registry.register(makeCountingTool(() => {
      executeCount += 1;
    }));

    const options = { turnId, workspaceRoot, idempotencyKey: "manual-key" };
    await h.dispatcher.dispatch({ id: "call-a", name: "counting_read", arguments: {} }, options);
    const second = await h.dispatcher.dispatch({ id: "call-b", name: "counting_read", arguments: {} }, options);

    expect(executeCount).toBe(1);
    expect(second.content).toBe("package-content");
    expect(h.executions.listByTurn(turnId)).toHaveLength(1);
  });
});

describe("Startup check (UNKNOWN 核查接口)", () => {
  it("markStaleAsUnknown converts RUNNING records to UNKNOWN and leaves others untouched", () => {
    const turnA = makeTurn();
    const turnB = makeTurn();
    const runningA = h.executions.createOrGet({ turnId: turnA, toolCallId: "c1", toolName: "t", arguments: {} });
    const runningB = h.executions.createOrGet({ turnId: turnB, toolCallId: "c1", toolName: "t", arguments: {} });
    const pending = h.executions.createOrGet({ turnId: turnA, toolCallId: "c2", toolName: "t", arguments: {} });
    h.executions.markRunning(runningA.id);
    h.executions.markRunning(runningB.id);
    h.executions.markRunning(pending.id);
    h.executions.markSucceeded(pending.id, "done");

    const changed = h.executions.markStaleAsUnknown({ turnId: turnA });

    expect(changed).toBe(1);
    expect(h.executions.requireById(runningA.id).status).toBe("UNKNOWN");
    expect(h.executions.requireById(runningB.id).status).toBe("RUNNING");
    expect(h.executions.requireById(pending.id).status).toBe("SUCCEEDED");
  });
});
