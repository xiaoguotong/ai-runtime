import { createHash } from "node:crypto";
import type { ToolCall, ToolResult } from "../types/index.js";
import type { ToolExecutionRepository } from "../repositories/tool-execution-repository.js";
import type { ToolContext } from "./types.js";
import type { ToolExecutor } from "./executor.js";

export interface DispatchToolOptions extends ToolContext {
  turnId: string;
  stepId?: string | null;
  /** 调用方可显式提供幂等键；缺省时由 (turnId, toolName, 参数) 自动派生。 */
  idempotencyKey?: string;
}

export interface ToolDispatcherDeps {
  executions: ToolExecutionRepository;
  executor: ToolExecutor;
  /** 是否自动派生基础幂等键，默认 true。 */
  deriveIdempotencyKey?: boolean;
}

/** 递归排序对象键，保证相同参数生成相同的 JSON 字符串。 */
function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  if (value != null && typeof value === "object") {
    const source = value as Record<string, unknown>;
    const entries = Object.keys(source)
      .sort()
      .map((key) => [key, canonicalize(source[key])] as const);
    return Object.fromEntries(entries);
  }
  return value;
}

function stableStringify(value: unknown): string {
  return JSON.stringify(canonicalize(value));
}

function deriveIdempotencyKey(
  turnId: string,
  toolName: string,
  args: Record<string, unknown>,
): string {
  return createHash("sha256")
    .update(`${turnId}\u0000${toolName}\u0000${stableStringify(args)}`)
    .digest("hex");
}

function unknownGuardContent(): string {
  return (
    "ERROR: tool execution status is UNKNOWN（无法确认上次执行是否成功）。" +
    "禁止盲目重试，请先通过 ToolExecutionRepository 的核查接口（reconcileSucceeded/reconcileFailed）确认结果。"
  );
}

/**
 * 工具调用统一入口：AgentLoop 不直接调用具体 Tool，所有调用必须经过 Dispatcher。
 *
 * 状态路由：
 * - PENDING / FAILED → 执行（FAILED 重试 attempt+1）
 * - SUCCEEDED → 返回缓存结果（去重，不重复执行）
 * - RUNNING → 异常退出遗留记录，标记 UNKNOWN，不重跑
 * - UNKNOWN / CANCELLED → 返回错误结果，禁止盲目重试
 */
export class ToolDispatcher {
  private readonly deriveKey: boolean;

  constructor(private readonly deps: ToolDispatcherDeps) {
    this.deriveKey = deps.deriveIdempotencyKey ?? true;
  }

  async dispatch(call: ToolCall, options: DispatchToolOptions): Promise<ToolResult> {
    const idempotencyKey =
      options.idempotencyKey ??
      (this.deriveKey ? deriveIdempotencyKey(options.turnId, call.name, call.arguments) : null);

    const execution = this.deps.executions.createOrGet({
      turnId: options.turnId,
      stepId: options.stepId ?? null,
      toolCallId: call.id,
      toolName: call.name,
      arguments: call.arguments,
      idempotencyKey,
    });

    switch (execution.status) {
      case "SUCCEEDED":
        return { toolCallId: call.id, content: execution.result ?? "" };
      case "PENDING":
      case "FAILED": {
        const outcome = await this.deps.executor.execute(execution, options);
        if (outcome.status === "SUCCEEDED") {
          return { toolCallId: call.id, content: outcome.result ?? "" };
        }
        return {
          toolCallId: call.id,
          content: `ERROR: ${outcome.error ?? "tool execution failed"}`,
          isError: true,
        };
      }
      case "RUNNING": {
        // 场景：执行中进程异常退出。RUNNING 不能简单当作 PENDING 重跑。
        this.deps.executions.markUnknown(
          execution.id,
          "检测到遗留的 RUNNING 记录（执行方可能已异常退出），标记为 UNKNOWN 待核查",
        );
        return { toolCallId: call.id, content: unknownGuardContent(), isError: true };
      }
      case "CANCELLED":
        return {
          toolCallId: call.id,
          content: "ERROR: tool execution was cancelled",
          isError: true,
        };
      case "UNKNOWN":
      default:
        return { toolCallId: call.id, content: unknownGuardContent(), isError: true };
    }
  }
}
