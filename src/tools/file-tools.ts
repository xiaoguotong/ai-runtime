import { z } from "zod";
import type { Tool } from "./types.js";
import { Workspace } from "./workspace.js";

const readFileSchema = z.object({
  path: z.string().min(1).describe("相对于 workspace 根目录的文件路径"),
});

const writeFileSchema = z.object({
  path: z.string().min(1).describe("相对于 workspace 根目录的文件路径"),
  content: z.string().describe("要写入的内容"),
});

export const readFileTool: Tool<z.infer<typeof readFileSchema>> = {
  name: "read_file",
  description: "读取 workspace 内的文本文件。路径必须相对于 workspace 根目录。",
  parameters: readFileSchema,
  jsonSchema: {
    type: "object",
    properties: {
      path: { type: "string", description: "相对于 workspace 根目录的文件路径" },
    },
    required: ["path"],
    additionalProperties: false,
  },
  async execute(args, context) {
    const workspace = new Workspace(context.workspaceRoot);
    return workspace.readFile(args.path);
  },
};

export const writeFileTool: Tool<z.infer<typeof writeFileSchema>> = {
  name: "write_file",
  description: "写入 workspace 内的文本文件。路径必须相对于 workspace 根目录。",
  parameters: writeFileSchema,
  jsonSchema: {
    type: "object",
    properties: {
      path: { type: "string", description: "相对于 workspace 根目录的文件路径" },
      content: { type: "string", description: "要写入的内容" },
    },
    required: ["path", "content"],
    additionalProperties: false,
  },
  async execute(args, context) {
    const workspace = new Workspace(context.workspaceRoot);
    await workspace.writeFile(args.path, args.content);
    return `OK: wrote ${args.path}`;
  },
};
