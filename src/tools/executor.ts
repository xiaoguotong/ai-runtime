import type { ToolExecution } from "../types/index.js";
import type { ToolExecutionRepository } from "../repositories/tool-execution-repository.js";
import type { ToolContext, ToolRegistry } from "./index.js";

export interface ToolExecutorDeps {
  registry: ToolRegistry;
  executions: ToolExecutionRepository;
}

export interface ToolExecutionOutcome {
  status: "SUCCEEDED" | "FAILED";
  result: string | null;
  error: string | null;
}

function errorReason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * 单条 ToolExecution 的执行器。
 *
 * 职责：把一条持久化的执行记录推进到终态（SUCCEEDED / FAILED）。
 * 不负责管理 Session/Turn，也不决定是否重试（由 ToolDispatcher 路由）。
 * 参数 Zod 校验由 ToolRegistry.execute 统一完成。
 */
export class ToolExecutor {
  constructor(private readonly deps: ToolExecutorDeps) {}

  async execute(execution: ToolExecution, context: ToolContext): Promise<ToolExecutionOutcome> {
    // FAILED 记录是"已确认失败"的终态，重试是安全的；attempt 递增。
    // PENDING 记录从未开始执行，直接进入 RUNNING。
    if (execution.status === "FAILED") {
      this.deps.executions.retryFailed(execution.id);
    } else {
      this.deps.executions.markRunning(execution.id);
    }

    try {
      const result = await this.deps.registry.execute(execution.toolName, execution.arguments, context);
      this.deps.executions.markSucceeded(execution.id, result);
      return { status: "SUCCEEDED", result, error: null };
    } catch (error) {
      const reason = errorReason(error);
      this.deps.executions.markFailed(execution.id, reason);
      return { status: "FAILED", result: null, error: reason };
    }
  }
}
