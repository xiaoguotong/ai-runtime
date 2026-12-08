import type { Migration } from "../migration.js";
import { migration001CoreTables } from "./001-core-tables.js";
import { migration002ToolExecutions } from "./002-tool-executions.js";

/**
 * 按版本升序排列的 migration 列表。
 */
export const migrations: readonly Migration[] = [migration001CoreTables, migration002ToolExecutions];
