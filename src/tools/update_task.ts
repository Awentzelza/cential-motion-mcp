// src/tools/update_task.ts
import { z } from 'zod';
import { okJson, err, type ToolDefinition } from './types.js';
import { safeErrorMessage } from '../log.js';
import { RateLimitError } from '../motion/rate-limiter.js';

const inputShape = {
  taskId: z.string().min(1).describe('Motion task id to update.'),
  name: z.string().optional().describe('New title.'),
  description: z.string().optional().describe('New description.'),
  dueDate: z.string().optional().describe('New ISO 8601 due date.'),
  priority: z
    .enum(['ASAP', 'HIGH', 'MEDIUM', 'LOW'])
    .optional()
    .describe('New priority.'),
  status: z
    .string()
    .optional()
    .describe(
      'New status name. Must match a status in the task\'s workspace. To mark complete use the complete_task tool instead.',
    ),
  projectId: z.string().optional().describe('Move task to this project.'),
  assigneeId: z
    .string()
    .optional()
    .describe('Re-assign to this Motion user id.'),
  duration: z
    .union([z.number().int().positive(), z.literal('NONE'), z.literal('REMINDER')])
    .optional()
    .describe('New duration in minutes, or "NONE", or "REMINDER".'),
  labels: z
    .array(z.string())
    .optional()
    .describe('Replace labels with this set. Pass [] to clear all labels.'),
};

export const updateTaskTool: ToolDefinition<typeof inputShape> = {
  name: 'update_task',
  description:
    'Update one or more fields on a Motion task. Pass `taskId` plus any fields you want to change. Motion\'s PATCH requires name+workspaceId — this tool pulls those automatically if you omit them.',
  inputShape,
  handler: async (raw, ctx) => {
    const parsed = z.object(inputShape).safeParse(raw);
    if (!parsed.success) {
      return err(`Invalid input: ${parsed.error.message}`);
    }
    const { taskId, ...updates } = parsed.data;
    const cleaned: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(updates)) {
      if (v !== undefined) cleaned[k] = v;
    }
    if (Object.keys(cleaned).length === 0) {
      return err('No fields to update — pass at least one updatable field.');
    }
    try {
      const task = await ctx.motion.updateTask(taskId, cleaned);
      return okJson(task);
    } catch (e) {
      if (e instanceof RateLimitError) {
        return err(
          `Motion rate limit hit. Try again in ${e.retryAfterSec}s.`,
        );
      }
      return err(safeErrorMessage(e));
    }
  },
};
