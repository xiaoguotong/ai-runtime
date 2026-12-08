import path from "node:path";
import {
  openDatabase,
  runMigrations,
  migrations,
  SessionRepository,
  TurnRepository,
  StepRepository,
  MessageRepository,
  ToolExecutionRepository,
  ToolRegistry,
  ToolExecutor,
  ToolDispatcher,
  readFileTool,
  writeFileTool,
  AgentLoop,
  loadConfig,
  OpenAIProvider,
  type LlmProvider,
} from "./index.js";

const DEMO_DB_PATH = "./data/demo.db";
const TASK = "读取 package.json 并告诉我项目名和版本";

/** 无需 API Key 的脚本化 LLM：第一次请求返回 read_file 工具调用，第二次给出最终回答。 */
function createScriptedLlm(): LlmProvider {
  let callCount = 0;
  return {
    async chat() {
      callCount += 1;
      if (callCount === 1) {
        return {
          content: null,
          toolCalls: [
            { id: "demo-call-1", name: "read_file", arguments: { path: "package.json" } },
          ],
        };
      }
      return {
        content: "根据 package.json，项目名是 mini-agent-runtime，版本 0.1.0。",
        toolCalls: [],
      };
    },
  };
}

function createLlm(useReal: boolean): { provider: LlmProvider; mode: string } {
  if (!useReal) {
    return { provider: createScriptedLlm(), mode: "脚本模式（无需 API Key）" };
  }
  const config = loadConfig();
  return {
    provider: new OpenAIProvider({
      apiKey: config.llm.apiKey,
      ...(config.llm.baseUrl ? { baseUrl: config.llm.baseUrl } : {}),
      model: config.llm.model,
      defaultTimeoutMs: config.llm.timeoutMs,
    }),
    mode: `真实模型（${config.llm.provider} / ${config.llm.model}）`,
  };
}

async function main(): Promise<void> {
  const useReal = process.argv.includes("--real");
  const { provider, mode } = createLlm(useReal);

  console.log("Mini Agent Runtime Demo");
  console.log(`LLM: ${mode}`);
  console.log(`任务: ${TASK}\n`);

  const db = openDatabase({ filePath: DEMO_DB_PATH });
  const applied = runMigrations(db, migrations);
  const sessions = new SessionRepository(db);
  const turns = new TurnRepository(db);
  const steps = new StepRepository(db);
  const messages = new MessageRepository(db);
  const executions = new ToolExecutionRepository(db);
  const tools = new ToolRegistry();
  tools.register(readFileTool);
  tools.register(writeFileTool);
  const executor = new ToolExecutor({ registry: tools, executions });
  const dispatcher = new ToolDispatcher({ executions, executor });

  const session = sessions.create({ title: "CLI Demo" });
  const turn = turns.create({ sessionId: session.id, input: TASK });
  messages.append({ sessionId: session.id, turnId: turn.id, role: "user", content: TASK });

  const loop = new AgentLoop({
    llm: provider,
    messages,
    steps,
    turns,
    tools,
    dispatcher,
    workspaceRoot: process.cwd(),
  });

  try {
    const result = await loop.run(turn.id);

    console.log(`回答: ${result.answer}\n`);
    console.log(`Turn 状态: ${turns.requireById(turn.id).status}`);
    console.log(`迁移版本数: ${applied}`);
    console.log("Step 记录:");
    for (const step of steps.listByTurn(turn.id)) {
      console.log(`  #${step.stepIndex} ${step.type} -> ${step.status}`);
    }
    console.log("消息记录:");
    for (const message of messages.listByTurn(turn.id)) {
      console.log(`  [${message.role}] ${(message.content ?? "").slice(0, 80)}`);
    }
    console.log("ToolExecution 记录:");
    for (const execution of executions.listByTurn(turn.id)) {
      console.log(`  ${execution.toolName} [${execution.status}] attempt=${execution.attempt}`);
    }
    console.log(`\n数据库: ${path.resolve(DEMO_DB_PATH)}`);
  } finally {
    db.close();
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`Demo 失败: ${message}`);
  process.exitCode = 1;
});
