// src/tools/list_tasks.ts
import { z } from 'zod';
import { okJson, err, type ToolDefinition } from './types.js';
import { safeErrorMessage } from '../log.js';
import { RateLimitError } from '../motion/rate-limiter.js';

const inputShape = {
  status: z
    .string()
    .optional()
    .describe(
      'Filter by Motion status name (workspace-specific, e.g. "In Progress", "Backlog"). Omit for all statuses.',
    ),
  assigneeId: z
    .string()
    .optional()
    .describe('Motion user id to filter by. Omit for all assignees.'),
  projectId: z
    .string()
    .optional()
    .describe('Motion project id to filter by. Omit for all projects.'),
  workspaceId: z
    .string()
    .optional()
    .describe(
      'Motion workspace id to filter by. Strongly recommended — Motion lists across all workspaces otherwise.',
    ),
  dueDateBefore: z
    .string()
    .optional()
    .describe('ISO 8601 date or datetime — only tasks due before this.'),
  dueDateAfter: z
    .string()
    .optional()
    .describe('ISO 8601 date or datetime — only tasks due after this.'),
  limit: z
    .number()
    .int()
    .min(1)
    .max(250)
    .optional()
    .describe('Max tasks to return. Defaults to 50, hard cap 250.'),
};

export const listTasksTool: ToolDefinition<typeof inputShape> = {
  name: 'list_tasks',
  description:
    'List tasks from the user\'s Motion account, optionally filtered by status, assignee, project, workspace, or due date range. Returns up to `limit` tasks with full Motion task fields. Use workspaceId when known — it\'s significantly faster and avoids cross-workspace pagination.',
  inputShape,
  handler: async (raw, ctx) => {
    const parsed = z.object(inputShape).safeParse(raw);
    if (!parsed.success) {
      return err(`Invalid input: ${parsed.error.message}`);
    }
    try {
      const tasks = await ctx.motion.listTasks(parsed.data);
      return okJson({ count: tasks.length, tasks });
    } catch (e) {
      if (e instanceof RateLimitError) {
        return err(
          `Motion rate limit hit. Try again in ${e.retryAfterSec}s. (tier: ${e.tier})`,
        );
      }
      return err(safeErrorMessage(e));
    }
  },
};
