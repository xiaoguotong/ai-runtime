import { z } from "zod";
import { ConfigurationError } from "../errors/index.js";

const configSchema = z.object({
  llmProvider: z.enum(["openai", "deepseek"]).default("openai"),
  llmApiKey: z.string().min(1),
  llmBaseUrl: z.string().url().optional(),
  llmModel: z.string().min(1).default("gpt-4o-mini"),
  llmTimeoutMs: z.coerce.number().int().positive().default(60000),
});

export interface AppConfig {
  llm: {
    provider: "openai" | "deepseek";
    apiKey: string;
    baseUrl?: string;
    model: string;
    timeoutMs: number;
  };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = configSchema.safeParse({
    llmProvider: env.LLM_PROVIDER ?? "openai",
    llmApiKey: env.LLM_API_KEY ?? env.DEEPSEEK_API_KEY,
    llmBaseUrl: env.LLM_BASE_URL ?? env.DEEPSEEK_BASE_URL,
    llmModel: env.LLM_MODEL,
    llmTimeoutMs: env.LLM_TIMEOUT_MS,
  });

  if (!parsed.success) {
    throw new ConfigurationError(
      `环境变量配置无效: ${parsed.error.issues.map((i) => i.path.join(".") || "root").join(", ")}`,
      parsed.error,
    );
  }

  const data = parsed.data;
  return {
    llm: {
      provider: data.llmProvider,
      apiKey: data.llmApiKey,
      ...(data.llmBaseUrl ? { baseUrl: data.llmBaseUrl } : {}),
      model: data.llmModel,
      timeoutMs: data.llmTimeoutMs,
    },
  };
}
