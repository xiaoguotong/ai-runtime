import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Workspace } from "../src/tools/workspace.js";
import { ToolRegistry } from "../src/tools/registry.js";
import { readFileTool, writeFileTool } from "../src/tools/file-tools.js";
import { ValidationError, ToolError } from "../src/errors/index.js";

let root: string;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "agent-runtime-ws-"));
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

describe("Workspace", () => {
  it("rejects absolute paths and traversal", () => {
    const workspace = new Workspace(root);
    expect(() => workspace.resolve(path.resolve(root, "file.txt"))).toThrow(ValidationError);
    expect(() => workspace.resolve("../outside.txt")).toThrow(ValidationError);
    expect(() => workspace.resolve("sub/../../outside.txt")).toThrow(ValidationError);
  });

  it("resolves paths inside the workspace", () => {
    const workspace = new Workspace(root);
    expect(workspace.resolve("sub/file.txt")).toBe(path.join(root, "sub/file.txt"));
  });

  it("reads and writes files within the workspace", async () => {
    const workspace = new Workspace(root);
    await workspace.writeFile("sub/note.txt", "hello");
    expect(await workspace.readFile("sub/note.txt")).toBe("hello");
  });
});

describe("ToolRegistry", () => {
  let registry: ToolRegistry;

  beforeEach(() => {
    registry = new ToolRegistry();
    registry.register(readFileTool);
    registry.register(writeFileTool);
  });

  it("registers, gets and lists tools", () => {
    expect(registry.get("read_file")?.name).toBe("read_file");
    expect(registry.list().map((t) => t.name).sort()).toEqual(["read_file", "write_file"]);
    expect(registry.listDefinitions()).toHaveLength(2);
  });

  it("rejects duplicate registration", () => {
    expect(() => registry.register(readFileTool)).toThrow(ValidationError);
  });

  it("validates arguments with Zod before execution", async () => {
    await expect(
      registry.execute("read_file", {}, { workspaceRoot: root }),
    ).rejects.toThrow(ValidationError);
    await expect(
      registry.execute("read_file", { path: 123 }, { workspaceRoot: root }),
    ).rejects.toThrow(ValidationError);
  });

  it("executes read_file and write_file within the workspace", async () => {
    await registry.execute(
      "write_file",
      { path: "package.json", content: '{"name":"demo"}' },
      { workspaceRoot: root },
    );
    const content = await registry.execute(
      "read_file",
      { path: "package.json" },
      { workspaceRoot: root },
    );
    expect(content).toBe('{"name":"demo"}');
  });

  it("refuses path traversal at execution time", async () => {
    await expect(
      registry.execute("read_file", { path: "../secret.txt" }, { workspaceRoot: root }),
    ).rejects.toThrow(ValidationError);
  });

  it("throws for unknown tools", async () => {
    await expect(registry.execute("nope", {}, { workspaceRoot: root })).rejects.toThrow(ToolError);
  });
});
