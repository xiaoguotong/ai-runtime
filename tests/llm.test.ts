import { describe, it, expect, vi } from "vitest";
import { OpenAIProvider } from "../src/llm/openai-provider.js";
import { LLMError } from "../src/errors/index.js";
import { loadConfig } from "../src/config/index.js";

interface MockResponseInit {
  status?: number;
  body: unknown;
}

function jsonResponse(init: MockResponseInit): Response {
  return new Response(JSON.stringify(init.body), {
    status: init.status ?? 200,
    headers: { "content-type": "application/json" },
  });
}

function mockFetchOnce(response: Response, onRequest?: (init: RequestInit | undefined) => void): typeof fetch {
  return vi.fn(async (_input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    onRequest?.(init);
    return response;
  }) as unknown as typeof fetch;
}

function createProvider(fetchImpl: typeof fetch): OpenAIProvider {
  return new OpenAIProvider({
    apiKey: "test-key",
    baseUrl: "http://localhost/v1",
    model: "test-model",
    maxRetries: 0,
    fetch: fetchImpl,
  });
}

describe("OpenAIProvider", () => {
  it("handles plain text response", async () => {
    const fetchMock = mockFetchOnce(
      jsonResponse({
        body: {
          choices: [{ message: { role: "assistant", content: "hello" }, finish_reason: "stop" }],
          usage: { prompt_tokens: 5, completion_tokens: 2 },
        },
      }),
    );
    const result = await createProvider(fetchMock).chat([{ role: "user", content: "hi" }]);
    expect(result.content).toBe("hello");
    expect(result.toolCalls).toEqual([]);
    expect(result.usage?.promptTokens).toBe(5);
  });

  it("parses tool calls from the response", async () => {
    const fetchMock = mockFetchOnce(
      jsonResponse({
        body: {
          choices: [
            {
              message: {
                role: "assistant",
                content: null,
                tool_calls: [
                  {
                    id: "call-1",
                    type: "function",
                    function: {
                      name: "read_file",
                      arguments: JSON.stringify({ path: "package.json" }),
                    },
                  },
                ],
              },
              finish_reason: "tool_calls",
            },
          ],
        },
      }),
    );
    const result = await createProvider(fetchMock).chat([{ role: "user", content: "read" }]);
    expect(result.content).toBeNull();
    expect(result.toolCalls).toEqual([
      { id: "call-1", name: "read_file", arguments: { path: "package.json" } },
    ]);
  });

  it("sends tool definitions and converts assistant/tool messages", async () => {
    let captured: Record<string, unknown> = {};
    const fetchMock = mockFetchOnce(
      jsonResponse({ body: { choices: [{ message: { role: "assistant", content: "ok" } }] } }),
      (init) => {
        captured = JSON.parse(String(init?.body)) as Record<string, unknown>;
      },
    );
    await createProvider(fetchMock).chat(
      [
        { role: "assistant", content: null, toolCalls: [{ id: "c1", name: "t", arguments: {} }] },
        { role: "tool", content: "result", toolCallId: "c1" },
      ],
      { tools: [{ name: "t", description: "tool", parameters: { type: "object" } }] },
    );

    const messages = captured.messages as Array<Record<string, unknown>>;
    expect(messages[0]?.tool_calls).toBeDefined();
    expect(messages[1]?.tool_call_id).toBe("c1");
    expect(captured.tools).toBeDefined();
  });

  it("wraps API errors in LLMError", async () => {
    const fetchMock = mockFetchOnce(
      jsonResponse({ status: 500, body: { error: { message: "server exploded" } } }),
    );
    await expect(
      createProvider(fetchMock).chat([{ role: "user", content: "hi" }]),
    ).rejects.toThrow(LLMError);
  });

  it("rejects malformed tool call arguments", async () => {
    const fetchMock = mockFetchOnce(
      jsonResponse({
        body: {
          choices: [
            {
              message: {
                role: "assistant",
                content: null,
                tool_calls: [
                  { id: "c1", type: "function", function: { name: "t", arguments: "not-json" } },
                ],
              },
            },
          ],
        },
      }),
    );
    await expect(
      createProvider(fetchMock).chat([{ role: "user", content: "hi" }]),
    ).rejects.toThrow(LLMError);
  });
});

describe("loadConfig", () => {
  it("reads LLM settings from env without embedding keys", () => {
    const config = loadConfig({
      LLM_PROVIDER: "deepseek",
      LLM_API_KEY: "sk-test",
      LLM_BASE_URL: "https://api.deepseek.com/v1",
      LLM_MODEL: "deepseek-chat",
    } as NodeJS.ProcessEnv);
    expect(config.llm.provider).toBe("deepseek");
    expect(config.llm.apiKey).toBe("sk-test");
    expect(config.llm.baseUrl).toBe("https://api.deepseek.com/v1");
    expect(config.llm.model).toBe("deepseek-chat");
  });

  it("throws ConfigurationError when the API key is missing", () => {
    expect(() => loadConfig({} as NodeJS.ProcessEnv)).toThrow();
  });
});
