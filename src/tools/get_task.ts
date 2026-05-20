// src/tools/get_task.ts
import { z } from 'zod';
import { okJson, err, type ToolDefinition } from './types.js';
import { safeErrorMessage } from '../log.js';
import { RateLimitError } from '../motion/rate-limiter.js';

const inputShape = {
  taskId: z
    .string()
    .min(1)
    .describe('Motion task id (returned by list_tasks).'),
};

export const getTaskTool: ToolDefinition<typeof inputShape> = {
  name: 'get_task',
  description:
    'Fetch one Motion task by id, including all fields (status, project, workspace, schedule, labels, assignees). Use this when you have an id from list_tasks and want full detail.',
  inputShape,
  handler: async (raw, ctx) => {
    const parsed = z.object(inputShape).safeParse(raw);
    if (!parsed.success) {
      return err(`Invalid input: ${parsed.error.message}`);
    }
    try {
      const task = await ctx.motion.getTask(parsed.data.taskId);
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
