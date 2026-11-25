import { ToolError, ValidationError } from "../errors/index.js";
import type { LlmToolDefinition } from "../llm/types.js";
import type { AnyTool, Tool, ToolContext } from "./types.js";

export class ToolRegistry {
  private readonly tools = new Map<string, AnyTool>();

  register<T>(tool: Tool<T>): void {
    if (!tool.name || tool.name.trim() === "") {
      throw new ValidationError("工具 name 不能为空");
    }
    if (this.tools.has(tool.name)) {
      throw new ValidationError(`工具已注册: ${tool.name}`);
    }
    this.tools.set(tool.name, tool as unknown as AnyTool);
  }

  get(name: string): AnyTool | undefined {
    return this.tools.get(name);
  }

  list(): AnyTool[] {
    return [...this.tools.values()];
  }

  listDefinitions(): LlmToolDefinition[] {
    return this.list().map((tool) => ({
      name: tool.name,
      description: tool.description,
      parameters: tool.jsonSchema,
    }));
  }

  async execute(name: string, rawArgs: Record<string, unknown>, context: ToolContext): Promise<string> {
    const tool = this.tools.get(name);
    if (!tool) {
      throw new ToolError(`工具不存在: ${name}`);
    }
    const parsed = tool.parameters.safeParse(rawArgs);
    if (!parsed.success) {
      throw new ValidationError(
        `工具 ${name} 参数无效: ${parsed.error.issues.map((i) => i.path.join(".") || "root").join(", ")}`,
        parsed.error,
      );
    }
    return tool.execute(parsed.data as never, context);
  }
}
