// src/tools/create_task.ts
import { z } from 'zod';
import { okJson, err, type ToolDefinition } from './types.js';
import { safeErrorMessage } from '../log.js';
import { RateLimitError } from '../motion/rate-limiter.js';

const inputShape = {
  name: z.string().min(1).describe('Task title. Required.'),
  workspaceId: z
    .string()
    .min(1)
    .describe(
      'Motion workspace id where the task should live. Required. Use list_workspaces to look up ids.',
    ),
  description: z
    .string()
    .optional()
    .describe('Optional markdown description.'),
  dueDate: z
    .string()
    .optional()
    .describe('ISO 8601 date or datetime when the task is due.'),
  priority: z
    .enum(['ASAP', 'HIGH', 'MEDIUM', 'LOW'])
    .optional()
    .describe('Motion priority bucket. Defaults to MEDIUM if omitted.'),
  projectId: z
    .string()
    .optional()
    .describe('Motion project id to attach the task to.'),
  assigneeId: z
    .string()
    .optional()
    .describe('Motion user id to assign. Defaults to the api key owner.'),
  duration: z
    .union([z.number().int().positive(), z.literal('NONE'), z.literal('REMINDER')])
    .optional()
    .describe(
      'Estimated duration in minutes, or "NONE", or "REMINDER" for a zero-duration reminder.',
    ),
  labels: z
    .array(z.string())
    .optional()
    .describe('Motion label names to attach. Labels must already exist in the workspace.'),
};

export const createTaskTool: ToolDefinition<typeof inputShape> = {
  name: 'create_task',
  description:
    'Create a new Motion task in the user\'s account. `name` and `workspaceId` are required; everything else is optional. Motion will auto-schedule the task per the workspace\'s settings.',
  inputShape,
  handler: async (raw, ctx) => {
    const parsed = z.object(inputShape).safeParse(raw);
    if (!parsed.success) {
      return err(`Invalid input: ${parsed.error.message}`);
    }
    try {
      const task = await ctx.motion.createTask(parsed.data);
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
