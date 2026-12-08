import type { LlmMessage, LlmProvider } from "../llm/types.js";
import type { MessageRepository } from "../repositories/message-repository.js";
import type { StepRepository } from "../repositories/step-repository.js";
import type { TurnRepository } from "../repositories/turn-repository.js";
import type { Message, ToolCall, ToolResult, TurnId } from "../types/index.js";
import { InvalidStateError } from "../errors/index.js";
import type { ToolRegistry } from "../tools/registry.js";
import type { ToolDispatcher } from "../tools/dispatcher.js";

export interface AgentLoopDeps {
  llm: LlmProvider;
  messages: MessageRepository;
  steps: StepRepository;
  turns: TurnRepository;
  /** 仅用于 listDefinitions；所有工具执行必须经过 dispatcher。 */
  tools: ToolRegistry;
  dispatcher: ToolDispatcher;
  workspaceRoot: string;
}

export interface RunTurnOptions {
  maxSteps?: number;
}

export interface RunTurnResult {
  answer: string;
  turnId: TurnId;
}

function toLlmMessage(message: Message): LlmMessage {
  const llmMessage: LlmMessage = {
    role: message.role,
    content: message.content,
  };
  if (message.toolCalls && message.toolCalls.length > 0) {
    llmMessage.toolCalls = message.toolCalls;
  }
  if (message.toolCallId) {
    llmMessage.toolCallId = message.toolCallId;
  }
  return llmMessage;
}

function errorReason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class AgentLoop {
  constructor(private readonly deps: AgentLoopDeps) {}

  async run(turnId: string, options: RunTurnOptions = {}): Promise<RunTurnResult> {
    const maxSteps = options.maxSteps ?? 20;
    const turn = this.deps.turns.requireById(turnId);
    this.deps.turns.markRunning(turnId);

    try {
      for (let i = 0; i < maxSteps; i += 1) {
        const stepIndex = this.deps.turns.advanceStep(turnId);

        // 1. 每次 LLM 请求创建 LLM_REQUEST Step
        const llmStep = this.deps.steps.create({
          turnId,
          stepIndex,
          type: "LLM_REQUEST",
          input: turn.input,
        });
        this.deps.steps.markRunning(llmStep.id);

        // 2. 加载消息历史并请求 LLM
        const history = this.deps.messages.listByTurn(turnId).map(toLlmMessage);
        const response = await this.deps.llm.chat(history, {
          tools: this.deps.tools.listDefinitions(),
        });
        this.deps.steps.markCompleted(llmStep.id, response.content ?? "");

        // 3. 保存 assistant message（含 tool_calls），先于工具执行
        this.deps.messages.append({
          sessionId: turn.sessionId,
          turnId,
          role: "assistant",
          content: response.content,
          toolCalls: response.toolCalls,
        });

        // 4. 无 Tool Calls：完成
        if (response.toolCalls.length === 0) {
          this.deps.turns.markCompleted(turnId);
          return { answer: response.content ?? "", turnId: turn.id };
        }

        // 5. 执行工具（每个工具批次创建 TOOL_BATCH Step）
        const toolStepIndex = this.deps.turns.advanceStep(turnId);
        const toolStep = this.deps.steps.create({
          turnId,
          stepIndex: toolStepIndex,
          type: "TOOL_BATCH",
          input: JSON.stringify(response.toolCalls),
        });
        this.deps.steps.markRunning(toolStep.id);

        const results = await this.executeToolCalls(response.toolCalls, turnId, toolStep.id);
        this.deps.steps.markCompleted(toolStep.id, JSON.stringify(results));

        // 6. 保存 tool result 消息
        for (const result of results) {
          this.deps.messages.append({
            sessionId: turn.sessionId,
            turnId,
            role: "tool",
            content: result.content,
            toolCallId: result.toolCallId,
          });
        }
        // 7/8. 下一轮循环会重新加载历史并再次请求 LLM
      }

      throw new Error(`Agent 超过最大步数 ${maxSteps}`);
    } catch (error) {
      const reason = errorReason(error);
      const failedStep = this.deps.steps.listByTurn(turnId).at(-1);
      if (failedStep && failedStep.status === "RUNNING") {
        this.deps.steps.markFailed(failedStep.id, reason);
      }
      this.deps.turns.markFailed(turnId, reason);
      throw error;
    }
  }

  private async executeToolCalls(calls: ToolCall[], turnId: string, toolStepId: string): Promise<ToolResult[]> {
    const results: ToolResult[] = [];
    for (const call of calls) {
      try {
        results.push(
          await this.deps.dispatcher.dispatch(call, {
            turnId,
            stepId: toolStepId,
            workspaceRoot: this.deps.workspaceRoot,
          }),
        );
      } catch (error) {
        if (error instanceof InvalidStateError) {
          throw error;
        }
        const content = `ERROR: ${errorReason(error)}`;
        results.push({ toolCallId: call.id, content, isError: true });
      }
    }
    return results;
  }
}
