// src/tools/list_projects.ts
import { z } from 'zod';
import { okJson, err, type ToolDefinition } from './types.js';
import { safeErrorMessage } from '../log.js';
import { RateLimitError } from '../motion/rate-limiter.js';

const inputShape = {
  workspaceId: z
    .string()
    .optional()
    .describe(
      'Motion workspace id to filter by. Omit to list projects across all workspaces.',
    ),
};

export const listProjectsTool: ToolDefinition<typeof inputShape> = {
  name: 'list_projects',
  description:
    'List projects in the user\'s Motion account, optionally filtered to one workspace.',
  inputShape,
  handler: async (raw, ctx) => {
    const parsed = z.object(inputShape).safeParse(raw);
    if (!parsed.success) {
      return err(`Invalid input: ${parsed.error.message}`);
    }
    try {
      const projects = await ctx.motion.listProjects(parsed.data.workspaceId);
      return okJson({ count: projects.length, projects });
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
