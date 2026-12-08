export type Newtype<T, Brand extends string> = T & { readonly __brand: Brand };

export type SessionId = Newtype<string, "SessionId">;
export type TurnId = Newtype<string, "TurnId">;
export type StepId = Newtype<string, "StepId">;
export type ToolExecutionId = Newtype<string, "ToolExecutionId">;
export type EventId = Newtype<string, "EventId">;

export type SessionStatus = "ACTIVE" | "ARCHIVED";

export type TurnStatus =
  | "PENDING"
  | "RUNNING"
  | "WAITING"
  | "PAUSING"
  | "PAUSED"
  | "CANCELLING"
  | "CANCELLED"
  | "COMPLETED"
  | "FAILED"
  | "INTERRUPTED";

export type StepType = "LLM_REQUEST" | "TOOL_BATCH";

export type StepStatus =
  | "PENDING"
  | "RUNNING"
  | "COMPLETED"
  | "FAILED"
  | "CANCELLED";

export type ToolExecutionStatus =
  | "PENDING"
  | "RUNNING"
  | "SUCCEEDED"
  | "FAILED"
  | "CANCELLED"
  | "UNKNOWN";

export type MessageRole = "system" | "user" | "assistant" | "tool";

export interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface ToolResult {
  toolCallId: string;
  content: string;
  isError?: boolean;
}

export interface RuntimeEvent<T = Record<string, unknown>> {
  id: EventId;
  sessionId: SessionId;
  turnId: TurnId;
  type: string;
  payload: T;
  createdAt: number;
}

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

export interface Session {
  id: SessionId;
  title: string | null;
  status: SessionStatus;
  createdAt: number;
  updatedAt: number;
}

export interface Turn {
  id: TurnId;
  sessionId: SessionId;
  input: string;
  status: TurnStatus;
  currentStep: number;
  error: string | null;
  startedAt: number | null;
  completedAt: number | null;
  createdAt: number;
}

export interface Step {
  id: StepId;
  turnId: TurnId;
  stepIndex: number;
  type: StepType;
  status: StepStatus;
  input: string | null;
  output: string | null;
  error: string | null;
  startedAt: number | null;
  completedAt: number | null;
}

export interface Message {
  id: string;
  sessionId: SessionId;
  turnId: TurnId;
  role: MessageRole;
  content: string | null;
  toolCalls: ToolCall[] | null;
  toolCallId: string | null;
  createdAt: number;
}

export interface ToolExecution {
  id: ToolExecutionId;
  turnId: TurnId;
  /** 关联的 TOOL_BATCH Step，允许为空（例如在 Step 创建前登记的执行）。 */
  stepId: StepId | null;
  /** LLM 返回的 tool call id；同一 Turn 内唯一，用于去重。 */
  toolCallId: string;
  toolName: string;
  arguments: Record<string, unknown>;
  /** 基础幂等键：同一 Turn 内相同幂等键复用同一条执行记录。 */
  idempotencyKey: string | null;
  status: ToolExecutionStatus;
  result: string | null;
  error: string | null;
  /** 执行尝试次数：首次执行为 1，FAILED 重试时递增。 */
  attempt: number;
  startedAt: number | null;
  completedAt: number | null;
  createdAt: number;
}
