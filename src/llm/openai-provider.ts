import OpenAI from "openai";
import { LLMError } from "../errors/index.js";
import type { ToolCall } from "../types/index.js";
import type { LlmChatOptions, LlmMessage, LlmProvider, LlmResponse } from "./types.js";

export interface OpenAIProviderConfig {
  apiKey: string;
  baseUrl?: string;
  model: string;
  defaultTimeoutMs?: number;
  maxRetries?: number;
  fetch?: typeof fetch;
}

function toOpenAIMessage(message: LlmMessage): Record<string, unknown> {
  const base: Record<string, unknown> = { role: message.role, content: message.content };
  if (message.role === "tool" && message.toolCallId) {
    base.tool_call_id = message.toolCallId;
  }
  if (message.role === "assistant" && message.toolCalls && message.toolCalls.length > 0) {
    base.tool_calls = message.toolCalls.map((call) => ({
      id: call.id,
      type: "function",
      function: { name: call.name, arguments: JSON.stringify(call.arguments) },
    }));
  }
  return base;
}

function parseToolCalls(raw: unknown): ToolCall[] {
  if (raw == null) {
    return [];
  }
  if (!Array.isArray(raw)) {
    throw new LLMError("LLM 返回的 tool_calls 格式无效");
  }
  return raw.map((item, index) => {
    const call = item as {
      id?: unknown;
      function?: { name?: unknown; arguments?: unknown };
    };
    if (typeof call.id !== "string" || !call.function || typeof call.function.name !== "string") {
      throw new LLMError(`LLM 返回的 tool_call[${index}] 缺少 id 或 name`);
    }
    let args: Record<string, unknown> = {};
    if (typeof call.function.arguments === "string" && call.function.arguments.trim() !== "") {
      try {
        const parsed: unknown = JSON.parse(call.function.arguments);
        if (parsed == null || typeof parsed !== "object" || Array.isArray(parsed)) {
          throw new Error("arguments 不是对象");
        }
        args = parsed as Record<string, unknown>;
      } catch (error) {
        throw new LLMError(`LLM 返回的 tool_call[${index}] arguments 不是合法 JSON`, error);
      }
    }
    return { id: call.id, name: call.function.name, arguments: args };
  });
}

export class OpenAIProvider implements LlmProvider {
  private readonly client: OpenAI;
  private readonly model: string;
  private readonly defaultTimeoutMs: number;

  constructor(config: OpenAIProviderConfig) {
    this.client = new OpenAI({
      apiKey: config.apiKey,
      ...(config.baseUrl ? { baseURL: config.baseUrl } : {}),
      timeout: config.defaultTimeoutMs ?? 60000,
      maxRetries: config.maxRetries ?? 0,
      ...(config.fetch ? { fetch: config.fetch } : {}),
    });
    this.model = config.model;
    this.defaultTimeoutMs = config.defaultTimeoutMs ?? 60000;
  }

  async chat(messages: LlmMessage[], options: LlmChatOptions = {}): Promise<LlmResponse> {
    const tools = options.tools?.map((tool) => ({
      type: "function" as const,
      function: {
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters,
      },
    }));

    try {
      const response = await this.client.chat.completions.create(
        {
          model: this.model,
          messages: messages.map(toOpenAIMessage) as unknown as OpenAI.Chat.Completions.ChatCompletionMessageParam[],
          ...(tools && tools.length > 0 ? { tools } : {}),
        },
        { timeout: options.timeoutMs ?? this.defaultTimeoutMs },
      );

      const choice = response.choices[0];
      if (!choice) {
        throw new LLMError("LLM 返回空 choices");
      }

      return {
        content: choice.message.content,
        toolCalls: parseToolCalls(choice.message.tool_calls),
        ...(response.usage
          ? {
              usage: {
                promptTokens: response.usage.prompt_tokens,
                completionTokens: response.usage.completion_tokens,
              },
            }
          : {}),
      };
    } catch (error) {
      if (error instanceof LLMError) {
        throw error;
      }
      const message = error instanceof Error ? error.message : String(error);
      throw new LLMError(`LLM 请求失败: ${message}`, error);
    }
  }
}
