# Development Tasks

## 项目初始化

- [x] INIT-01 初始化 TypeScript 项目
- [x] INIT-02 配置 Vitest 与 typecheck
- [x] INIT-03 SQLite 初始化与 Migration
- [x] INIT-04 基础类型、错误类型与日志
- [x] INIT-05 README 与架构文档

## V1

- [x] V1-01 数据库 Schema：sessions / turns / steps / messages
- [x] V1-02 Session Repository
- [x] V1-03 Turn Repository
- [x] V1-04 Step Repository
- [x] V1-05 Message Repository
- [x] V1-06 LLM Provider
- [x] V1-07 Tool Registry
- [x] V1-08 read_file / write_file Workspace 安全限制
- [x] V1-09 Agent Loop
- [x] V1-10 集成测试与验收

## V2

- [x] V2-01 ToolExecution Schema
- [x] V2-02 ToolExecution Repository
- [x] V2-03 Tool Dispatcher
- [x] V2-04 Tool Executor
- [x] V2-05 Zod 参数校验
- [x] V2-06 Tool Call 去重
- [x] V2-07 幂等机制
- [x] V2-08 UNKNOWN 状态与核查接口
- [x] V2-09 Agent Loop 改造
- [x] V2-10 故障测试与验收

## V3

- [ ] V3-01 Turn 状态机
- [ ] V3-02 CancellationManager
- [ ] V3-03 LLM AbortSignal
- [ ] V3-04 Tool AbortSignal
- [ ] V3-05 Stop
- [ ] V3-06 Pause
- [ ] V3-07 Resume
- [ ] V3-08 安全断点与执行退出等待
- [ ] V3-09 Tool 状态核查
- [ ] V3-10 生命周期测试与验收

## V4

- [ ] V4-01 Event Store
- [ ] V4-02 Runtime Events
- [ ] V4-03 事务一致性
- [ ] V4-04 Event Replay
- [ ] V4-05 Snapshot
- [ ] V4-06 Recovery Manager
- [ ] V4-07 Tool Reconciliation
- [ ] V4-08 Startup Recovery
- [ ] V4-09 故障注入
- [ ] V4-10 恢复集成测试与验收
