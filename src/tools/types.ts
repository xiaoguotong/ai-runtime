import type { ZodType } from "zod";

export interface ToolContext {
  workspaceRoot: string;
}

export interface Tool<TArgs = Record<string, unknown>> {
  name: string;
  description: string;
  /** Zod 校验器，执行前校验 LLM 传入的参数。 */
  parameters: ZodType<TArgs>;
  /** 提供给 LLM 的 JSON Schema（function calling）。 */
  jsonSchema: Record<string, unknown>;
  execute(args: TArgs, context: ToolContext): Promise<string>;
}

export type AnyTool = Tool<never>;
