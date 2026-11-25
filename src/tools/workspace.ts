import fs from "node:fs/promises";
import path from "node:path";
import { ValidationError, ToolError } from "../errors/index.js";

export class Workspace {
  readonly root: string;

  constructor(rootDir: string) {
    this.root = path.resolve(rootDir);
  }

  resolve(relativePath: string): string {
    if (typeof relativePath !== "string" || relativePath.trim() === "") {
      throw new ValidationError("路径必须是非空字符串");
    }
    if (path.isAbsolute(relativePath)) {
      throw new ValidationError("禁止使用绝对路径");
    }

    const resolved = path.resolve(this.root, relativePath);
    const relativeToRoot = path.relative(this.root, resolved);
    if (relativeToRoot.startsWith("..") || path.isAbsolute(relativeToRoot)) {
      throw new ValidationError("路径穿越 workspace 边界");
    }
    return resolved;
  }

  async readFile(relativePath: string): Promise<string> {
    const target = this.resolve(relativePath);
    try {
      return await fs.readFile(target, "utf8");
    } catch (error) {
      throw new ToolError(`读取文件失败: ${relativePath}`, error);
    }
  }

  async writeFile(relativePath: string, content: string): Promise<void> {
    const target = this.resolve(relativePath);
    try {
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(target, content, "utf8");
    } catch (error) {
      throw new ToolError(`写入文件失败: ${relativePath}`, error);
    }
  }
}
