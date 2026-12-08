# 架构文档

## 1. 分层结构

```
Runtime (编排)
   ├── Agent            管理 Agent 行为
   ├── AgentLoop        LLM 与 Tool 循环
   ├── SessionManager / TurnManager / StepManager
   ├── ToolRegistry / ToolExecutor
   ├── Persistence      Repository，负责数据持久化
   └── RecoveryManager  异常恢复（V4）
```

规则来源：`AGENTS.md`。禁止把所有逻辑写进一个 Agent 类；Runtime 负责执行，Repository 负责持久化；AgentLoop 中禁止直接编写 SQL。

## 2. V1 已落地的模块

| 模块 | 路径 | 职责 |
| --- | --- | --- |
| 基础/领域类型 | `src/types/index.ts` | ID 品牌类型、Session/Turn/Step/Message、状态、ToolCall/ToolResult |
| 错误类型 | `src/errors/index.ts` | `RuntimeError` 及各类具体错误，统一 `code` |
| 配置 | `src/config/index.ts` | 从 env 读取 LLM 配置，Zod 校验，API Key 不入库不入源码 |
| 数据库初始化 | `src/db/database.ts` | 建目录、打开连接、设置 pragma（外键 / WAL / busy timeout） |
| Migration | `src/db/migration.ts` | 建迁移表、按版本事务执行、记录与幂等校验 |
| 迁移注册表 | `src/db/migrations/index.ts` | V1 核心表 Migration（001-core-tables） |
| Repository | `src/repositories/` | Session / Turn / Step / Message 数据访问，参数化 SQL，状态转换约束 |
| LLM Provider | `src/llm/` | 统一接口 + OpenAI/DeepSeek 兼容实现，文本/Tool Calling、超时与错误包装 |
| Tool | `src/tools/` | Registry（Zod 校验）、Workspace 路径安全、read_file/write_file |
| ToolExecution Repository | `src/repositories/tool-execution-repository.ts` | 工具执行记录持久化：createOrGet 去重/幂等、显式状态转换、UNKNOWN 核查接口 |
| ToolExecutor | `src/tools/executor.ts` | 把单条 ToolExecution 推进到终态（SUCCEEDED/FAILED），不管 Session/Turn |
| ToolDispatcher | `src/tools/dispatcher.ts` | 工具调用统一入口：去重、幂等键、按状态路由、UNKNOWN 禁止盲目重试 |
| AgentLoop | `src/agent/agent-loop.ts` | 编排 LLM 与工具往返（工具执行只经 Dispatcher），Step/Message 持久化，失败状态记录 |
| 包入口 | `src/index.ts` | 统一导出 |

## 3. 状态模型

- Session：`ACTIVE` | `ARCHIVED`
- Turn：`PENDING` | `RUNNING` | `COMPLETED` | `FAILED`（V1 使用）
- Turn 完整状态（V3+）：`WAITING` | `PAUSING` | `PAUSED` | `CANCELLING` | `CANCELLED` | `INTERRUPTED`
- Step：`PENDING` | `RUNNING` | `COMPLETED` | `FAILED` | `CANCELLED`
- ToolExecution：`PENDING` | `RUNNING` | `SUCCEEDED` | `FAILED` | `CANCELLED` | `UNKNOWN`（V2 使用）

状态使用明确类型定义；Repository 的 `markXxx` 方法强制合法状态转换，非法转换抛 `InvalidStateError`。

ToolExecution 状态流转（V2）：

```
PENDING → RUNNING → SUCCEEDED
                  → FAILED → RUNNING（重试，attempt+1）
RUNNING → UNKNOWN（执行中异常退出 / 核查标记）
UNKNOWN → SUCCEEDED（reconcileSucceeded 核查确认）
        → FAILED   （reconcileFailed 核查确认）
PENDING | RUNNING → CANCELLED（V3 生命周期控制使用）
```

## 4. 持久化设计

- 表：`sessions`、`turns`、`steps`、`messages`（`001-core-tables`）、`tool_executions`（`002-tool-executions`）。
- `steps` 对 `(turn_id, step_index)` 有 UNIQUE 约束，保证序号稳定唯一；`turns.current_step` 递增分配序号。
- `tool_executions` 对 `(turn_id, tool_call_id)` 有 UNIQUE 约束（同一次 LLM 调用内的 Tool Call 去重）；`(turn_id, idempotency_key)` 部分唯一索引（基础幂等键）；`status` 单列索引支持核查查询。
- `messages.tool_calls` 以 JSON 存储完整 ToolCall（id/name/arguments），`tool_call_id` 关联 tool 结果消息。
- 使用参数化 SQL；Migration 执行使用事务；AgentLoop 不直接访问数据库，只通过 Repository。
- 不持久化 Promise、调用栈或 AbortController；进程重启后通过持久化数据查询历史。

## 5. AgentLoop 控制流程（V1）

```
加载消息历史 → LLM 请求（记录 LLM_REQUEST Step）
  → 保存 assistant 消息（含 tool_calls）
  → 无 tool_calls：标记 Turn COMPLETED，返回回答
  → 有 tool_calls：记录 TOOL_BATCH Step → 逐个调用 ToolDispatcher.dispatch
       Dispatcher.createOrGet 去重/幂等 → 按记录状态路由：
         PENDING/FAILED → ToolExecutor 执行（FAILED 重试 attempt+1）
         SUCCEEDED → 返回缓存结果
         RUNNING → 异常退出遗留，标记 UNKNOWN
         UNKNOWN/CANCELLED → 返回错误结果，禁止盲目重试
       → 保存 tool result 消息（含 tool_call_id）
       → 回到 LLM 请求，直到完成或达到 maxSteps
失败：当前 RUNNING Step 标记 FAILED，Turn 标记 FAILED 并记录错误原因
```

工具执行失败会转成 `isError` 的 tool result 交给 LLM 决策，不直接终止 Turn；UNKNOWN 状态同样以 isError 结果返回并提示核查，绝不盲目重试。

## 6. 测试策略

- 单元测试：错误类型、数据库 pragma/目录/异常、Migration 建表/顺序/幂等/重复版本、四个 Repository + ToolExecutionRepository、LLM Provider（fetch mock）、Tool Registry 与路径安全。
- 集成测试：`tests/agent-loop.test.ts` 覆盖读取 package.json 的完整工具往返、LLM 失败、工具错误、maxSteps 与重启后查询。
- V2 故障测试：`tests/tool-executions.test.ts` 覆盖去重、幂等键、状态转换非法拒绝、执行成功/失败/参数校验失败、五个必测场景（成功落库 / 失败记录错误 / 重复提交不重复执行 / RUNNING 崩溃遗留转 UNKNOWN / UNKNOWN 禁止盲目重试并经核查接口收敛）、FAILED 重试 attempt 递增、markStaleAsUnknown 启动检查。
- 每次阶段完成后运行 `npm run typecheck` 与 `npm test`，通过后才进入下一阶段。当前 8 个文件、55 个测试全部通过。
