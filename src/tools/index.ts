// src/tools/index.ts
//
// Registry of all tools the server exposes. Adding a tool: write a file
// in this dir, import it here, append to allTools. The server.ts file
// uses this list to register everything with the MCP server instance.

import type { ToolDefinition } from './types.js';
import { listTasksTool } from './list_tasks.js';
import { getTaskTool } from './get_task.js';
import { createTaskTool } from './create_task.js';
import { updateTaskTool } from './update_task.js';
import { completeTaskTool } from './complete_task.js';
import { listProjectsTool } from './list_projects.js';
import { listWorkspacesTool } from './list_workspaces.js';
import { getMyScheduleTool } from './get_my_schedule.js';

export const allTools: ReadonlyArray<ToolDefinition> = [
  listTasksTool,
  getTaskTool,
  createTaskTool,
  updateTaskTool,
  completeTaskTool,
  listProjectsTool,
  listWorkspacesTool,
  getMyScheduleTool,
] as const;

export { type ToolDefinition, type ToolContext, type ToolResponse, ok, okJson, err } from './types.js';
