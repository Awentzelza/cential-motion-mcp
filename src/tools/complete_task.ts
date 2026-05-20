// src/tools/complete_task.ts
import { z } from 'zod';
import { okJson, err, type ToolDefinition } from './types.js';
import { safeErrorMessage } from '../log.js';
import { RateLimitError } from '../motion/rate-limiter.js';

const inputShape = {
  taskId: z.string().min(1).describe('Motion task id to mark complete.'),
};

export const completeTaskTool: ToolDefinition<typeof inputShape> = {
  name: 'complete_task',
  description:
    'Mark a Motion task complete. Motion uses workspace-specific resolved statuses (not a boolean), so this tool discovers the workspace\'s resolved status and sets it. Returns the resolved status name that was applied.',
  inputShape,
  handler: async (raw, ctx) => {
    const parsed = z.object(inputShape).safeParse(raw);
    if (!parsed.success) {
      return err(`Invalid input: ${parsed.error.message}`);
    }
    try {
      const result = await ctx.motion.completeTask(parsed.data.taskId);
      return okJson(result);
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
