import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type Database from "better-sqlite3";
import { openDatabase } from "../src/db/database.js";
import { runMigrations } from "../src/db/migration.js";
import { migrations } from "../src/db/migrations/index.js";
import {
  SessionRepository,
  TurnRepository,
  StepRepository,
  MessageRepository,
  ToolExecutionRepository,
} from "../src/repositories/index.js";
import { ToolRegistry } from "../src/tools/registry.js";
import { ToolExecutor } from "../src/tools/executor.js";
import { ToolDispatcher } from "../src/tools/dispatcher.js";
import { readFileTool, writeFileTool } from "../src/tools/file-tools.js";
import { AgentLoop } from "../src/agent/agent-loop.js";
import { LLMError, ToolError } from "../src/errors/index.js";
import type { LlmMessage, LlmProvider, LlmResponse } from "../src/llm/types.js";

interface Harness {
  db: Database.Database;
  sessions: SessionRepository;
  turns: TurnRepository;
  steps: StepRepository;
  messages: MessageRepository;
  tools: ToolRegistry;
  executions: ToolExecutionRepository;
  dispatcher: ToolDispatcher;
  workspaceRoot: string;
}

let h: Harness;
let dbFile: string;
let workspaceRoot: string;

beforeEach(async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "agent-loop-test-"));
  workspaceRoot = path.join(dir, "workspace");
  dbFile = path.join(dir, "data", "runtime.db");
  await fs.mkdir(workspaceRoot, { recursive: true });
  await fs.writeFile(
    path.join(workspaceRoot, "package.json"),
    JSON.stringify({ name: "mini-agent-runtime", version: "0.1.0" }),
  );

  const db = openDatabase({ filePath: dbFile });
  runMigrations(db, migrations);
  const sessions = new SessionRepository(db);
  const turns = new TurnRepository(db);
  const steps = new StepRepository(db);
  const messages = new MessageRepository(db);
  const tools = new ToolRegistry();
  tools.register(readFileTool);
  tools.register(writeFileTool);
  const executions = new ToolExecutionRepository(db);
  const executor = new ToolExecutor({ registry: tools, executions });
  const dispatcher = new ToolDispatcher({ executions, executor });
  h = { db, sessions, turns, steps, messages, tools, executions, dispatcher, workspaceRoot };
});

afterEach(async () => {
  h.db.close();
  await fs.rm(path.dirname(dbFile), { recursive: true, force: true });
});

function makeLoop(llm: LlmProvider): AgentLoop {
  return new AgentLoop({
    llm,
    messages: h.messages,
    steps: h.steps,
    turns: h.turns,
    tools: h.tools,
    dispatcher: h.dispatcher,
    workspaceRoot,
  });
}

/** 脚本化 LLM：第一次返回 read_file tool call，第二次返回最终回答。 */
class ScriptedLlm implements LlmProvider {
  readonly calls: LlmMessage[][] = [];
  private index = 0;

  constructor(private readonly responses: LlmResponse[]) {}

  async chat(messages: LlmMessage[]): Promise<LlmResponse> {
    this.calls.push(structuredClone(messages));
    const response = this.responses[this.index];
    if (!response) {
      throw new LLMError("脚本化 LLM 没有更多响应");
    }
    this.index += 1;
    return response;
  }
}

describe("AgentLoop integration", () => {
  it("completes a read_file task with full Session/Turn/Step/Message records", async () => {
    const session = h.sessions.create({ title: "读取 package.json" });
    const turn = h.turns.create({ sessionId: session.id, input: "读取 package.json 并告诉我项目名" });
    h.messages.append({ sessionId: session.id, turnId: turn.id, role: "user", content: turn.input });

    const llm = new ScriptedLlm([
      {
        content: null,
        toolCalls: [
          { id: "call-read-1", name: "read_file", arguments: { path: "package.json" } },
        ],
      },
      { content: "项目名是 mini-agent-runtime", toolCalls: [] },
    ]);

    const result = await makeLoop(llm).run(turn.id);
    expect(result.answer).toBe("项目名是 mini-agent-runtime");

    // Turn 完成
    const savedTurn = h.turns.requireById(turn.id);
    expect(savedTurn.status).toBe("COMPLETED");
    expect(savedTurn.currentStep).toBe(3);

    // Step：LLM_REQUEST -> TOOL_BATCH -> LLM_REQUEST
    const steps = h.steps.listByTurn(turn.id);
    expect(steps.map((s) => s.stepIndex)).toEqual([1, 2, 3]);
    expect(steps.map((s) => s.type)).toEqual(["LLM_REQUEST", "TOOL_BATCH", "LLM_REQUEST"]);
    expect(steps.every((s) => s.status === "COMPLETED")).toBe(true);

    // Message：user -> assistant(tool_calls) -> tool(tool_call_id) -> assistant(final)
    const messages = h.messages.listByTurn(turn.id);
    expect(messages.map((m) => m.role)).toEqual(["user", "assistant", "tool", "assistant"]);
    expect(messages[1]?.toolCalls?.[0]).toEqual({
      id: "call-read-1",
      name: "read_file",
      arguments: { path: "package.json" },
    });
    expect(messages[2]?.toolCallId).toBe("call-read-1");
    expect(messages[2]?.content).toContain("mini-agent-runtime");
    expect(messages[3]?.content).toBe("项目名是 mini-agent-runtime");

    // LLM 第二轮确实收到了 tool result
    expect(JSON.stringify(llm.calls[1])).toContain("mini-agent-runtime");

    // V2：ToolExecution 独立持久化，并关联到 TOOL_BATCH Step
    const executions = h.executions.listByTurn(turn.id);
    expect(executions).toHaveLength(1);
    expect(executions[0]?.status).toBe("SUCCEEDED");
    expect(executions[0]?.toolName).toBe("read_file");
    expect(executions[0]?.attempt).toBe(1);
    const toolBatchStep = steps.find((s) => s.type === "TOOL_BATCH");
    expect(executions[0]?.stepId).toBe(toolBatchStep?.id);
  });

  it("persists a FAILED turn and step when the LLM fails", async () => {
    const session = h.sessions.create({});
    const turn = h.turns.create({ sessionId: session.id, input: "will fail" });
    h.messages.append({ sessionId: session.id, turnId: turn.id, role: "user", content: "will fail" });

    const failingLlm: LlmProvider = {
      async chat() {
        throw new LLMError("LLM down");
      },
    };

    await expect(makeLoop(failingLlm).run(turn.id)).rejects.toThrow(LLMError);
    expect(h.turns.requireById(turn.id).status).toBe("FAILED");
    expect(h.turns.requireById(turn.id).error).toContain("LLM down");
    const steps = h.steps.listByTurn(turn.id);
    expect(steps[0]?.status).toBe("FAILED");
    expect(steps[0]?.error).toContain("LLM down");
  });

  it("records tool errors as tool messages without failing the turn", async () => {
    const session = h.sessions.create({});
    const turn = h.turns.create({ sessionId: session.id, input: "read missing file" });
    h.messages.append({ sessionId: session.id, turnId: turn.id, role: "user", content: turn.input });

    const llm = new ScriptedLlm([
      {
        content: null,
        toolCalls: [{ id: "call-missing", name: "read_file", arguments: { path: "nope.txt" } }],
      },
      { content: "文件不存在", toolCalls: [] },
    ]);

    const result = await makeLoop(llm).run(turn.id);
    expect(result.answer).toBe("文件不存在");
    const toolMessage = h.messages.listByTurn(turn.id).find((m) => m.role === "tool");
    expect(toolMessage?.content).toContain("ERROR:");
    expect(h.turns.requireById(turn.id).status).toBe("COMPLETED");
  });

  it("enforces maxSteps", async () => {
    const session = h.sessions.create({});
    const turn = h.turns.create({ sessionId: session.id, input: "loop forever" });
    h.messages.append({ sessionId: session.id, turnId: turn.id, role: "user", content: turn.input });

    const loopingLlm: LlmProvider = {
      async chat() {
        return {
          content: null,
          toolCalls: [{ id: `c-${Date.now()}`, name: "read_file", arguments: { path: "package.json" } }],
        };
      },
    };

    await expect(makeLoop(loopingLlm).run(turn.id, { maxSteps: 2 })).rejects.toThrow(/最大步数/);
    expect(h.turns.requireById(turn.id).status).toBe("FAILED");
  });

  it("survives a simulated restart: history is queryable from a reopened database", async () => {
    const session = h.sessions.create({});
    const turn = h.turns.create({ sessionId: session.id, input: "read" });
    h.messages.append({ sessionId: session.id, turnId: turn.id, role: "user", content: "read" });

    const llm = new ScriptedLlm([
      {
        content: null,
        toolCalls: [{ id: "c1", name: "read_file", arguments: { path: "package.json" } }],
      },
      { content: "done", toolCalls: [] },
    ]);
    await makeLoop(llm).run(turn.id);

    h.db.close();
    const reopened = openDatabase({ filePath: dbFile });
    const reopenedSessions = new SessionRepository(reopened);
    const reopenedTurns = new TurnRepository(reopened);
    const reopenedMessages = new MessageRepository(reopened);
    const reopenedSteps = new StepRepository(reopened);
    const reopenedExecutions = new ToolExecutionRepository(reopened);

    expect(reopenedSessions.requireById(session.id).title).toBeNull();
    expect(reopenedTurns.requireById(turn.id).status).toBe("COMPLETED");
    expect(reopenedMessages.listByTurn(turn.id)).toHaveLength(4);
    expect(reopenedSteps.listByTurn(turn.id)).toHaveLength(3);
    const reopenedExecs = reopenedExecutions.listByTurn(turn.id);
    expect(reopenedExecs).toHaveLength(1);
    expect(reopenedExecs[0]?.status).toBe("SUCCEEDED");
    reopened.close();
  });
});
