# Mini Agent Runtime

基于 TypeScript、Node.js 和 SQLite 的渐进式 Mini Agent Runtime。

项目按 V1 → V2 → V3 → V4 分阶段实现，当前已完成 **V1（Session / Turn / Step / Message + 最小 Agent Loop）** 与 **V2（ToolExecution 独立持久化生命周期）**。

## 技术栈

- Node.js / TypeScript（strict）
- SQLite + better-sqlite3
- OpenAI SDK / DeepSeek 兼容 API
- Zod
- Vitest
- Pino

## 安装与运行

```bash
npm install
cp .env.example .env

npm run typecheck
npm test
npm run build
```

> Windows 下复制环境变量文件：`copy .env.example .env`

## 目录结构

```
ai-runtime/
├── AGENTS.md                    项目全局规则与架构约束
├── prompts/                     分阶段开发 Prompt（00 ~ 05）
├── docs/
│   ├── tasks.md                 任务清单
│   └── architecture.md          架构文档
├── src/
│   ├── types/                   基础与领域类型
│   ├── errors/                  统一错误类型
│   ├── config/                  环境变量配置（Zod 校验）
│   ├── db/
│   │   ├── database.ts          SQLite 初始化
│   │   ├── migration.ts         Migration 机制
│   │   └── migrations/          迁移注册表（V1 核心表 + V2 tool_executions）
│   ├── repositories/            Session / Turn / Step / Message / ToolExecution Repository
│   ├── llm/                     LLM Provider 接口与 OpenAI/DeepSeek 实现
│   ├── tools/                   Tool Registry、ToolExecutor、ToolDispatcher、Workspace 安全、read/write_file
│   ├── agent/                   AgentLoop 编排
│   └── index.ts                 包入口
└── tests/                       单元测试与 V1/V2 集成测试
```

## 已实现功能（V1）

- 核心表 Migration：sessions / turns / steps / messages，step_index 唯一稳定
- 四个 Repository：参数化 SQL，显式状态转换约束
- LLM Provider：统一接口，OpenAI/DeepSeek 兼容，支持文本响应与 Tool Calling、超时、错误包装；API Key 仅从环境变量读取
- Tool Registry：register/get/list、Zod 参数校验、LLM tool 定义生成
- Workspace 安全：拒绝绝对路径与 `..` 穿越，read_file / write_file 限制在根目录内
- AgentLoop：加载历史 → LLM 请求 → 保存 assistant 消息 → 执行工具 → 保存 tool result → 再次请求；每次 LLM/Tool 创建 Step，失败时 Step/Turn 记录明确错误，maxSteps 上限
- 集成测试：读取 package.json 的完整工具往返，验证 Session/Turn/Step/Message 落库与重启后查询

### 已实现功能（V2）

- `tool_executions` 表（002 迁移）：`(turn_id, tool_call_id)` UNIQUE 去重 + `(turn_id, idempotency_key)` 部分唯一幂等索引 + status 索引
- ToolExecutionRepository：createOrGet 去重/幂等、显式状态转换约束、`markStaleAsUnknown` / `reconcileSucceeded` / `reconcileFailed` 核查接口
- ToolExecutor：把单条执行记录推进到终态（SUCCEEDED / FAILED），Zod 参数校验由 Registry 统一完成
- ToolDispatcher：所有工具调用的唯一入口，按记录状态路由（执行 / 返回缓存 / UNKNOWN 保护），FAILED 重试 attempt+1
- AgentLoop 改造：不再直接调用 Tool，工具执行全部经过 ToolDispatcher，执行记录关联 TOOL_BATCH Step
- UNKNOWN 语义：RUNNING 中崩溃的记录不会被当作 PENDING 重跑，必须经核查接口确认后收敛
- 故障测试：去重、幂等键、非法状态转换拒绝、五个必测场景、FAILED 重试、启动检查

当前测试：`npm test` → 8 个文件、55 个测试全部通过。

## 开发路线

- V1：✅ 已完成
- V2：✅ 已完成（ToolExecution、ToolExecutor/Dispatcher、幂等与 UNKNOWN 状态）
- V3：停止 / 暂停 / 恢复、状态机与安全断点
- V4：Event Store、Snapshot、Recovery Manager

详细规则见 `AGENTS.md`，任务清单见 `docs/tasks.md`。
