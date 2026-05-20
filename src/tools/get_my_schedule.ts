// src/tools/get_my_schedule.ts
import { z } from 'zod';
import { okJson, err, type ToolDefinition } from './types.js';
import { safeErrorMessage } from '../log.js';
import { RateLimitError } from '../motion/rate-limiter.js';

const inputShape = {
  startDate: z
    .string()
    .describe(
      'Start of the schedule window, ISO 8601 date (YYYY-MM-DD) or datetime. Required.',
    ),
  endDate: z
    .string()
    .describe(
      'End of the schedule window, ISO 8601 date or datetime. Required.',
    ),
  timezone: z
    .string()
    .optional()
    .describe(
      'IANA timezone (e.g. "America/New_York"). Defaults to the Motion account\'s configured timezone if omitted.',
    ),
};

export const getMyScheduleTool: ToolDefinition<typeof inputShape> = {
  name: 'get_my_schedule',
  description:
    'Return the user\'s AI-scheduled Motion calendar items for a date range. This is the auto-scheduled view (what Motion has planned for them), not raw tasks. Use list_tasks if you want unscheduled or backlog tasks.',
  inputShape,
  handler: async (raw, ctx) => {
    const parsed = z.object(inputShape).safeParse(raw);
    if (!parsed.success) {
      return err(`Invalid input: ${parsed.error.message}`);
    }
    try {
      const entries = await ctx.motion.getMySchedule(parsed.data);
      return okJson({
        startDate: parsed.data.startDate,
        endDate: parsed.data.endDate,
        count: entries.length,
        schedule: entries,
      });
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
