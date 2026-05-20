// src/tools/list_workspaces.ts
import { z } from 'zod';
import { okJson, err, type ToolDefinition } from './types.js';
import { safeErrorMessage } from '../log.js';
import { RateLimitError } from '../motion/rate-limiter.js';

const inputShape = {};

export const listWorkspacesTool: ToolDefinition<typeof inputShape> = {
  name: 'list_workspaces',
  description:
    'List all Motion workspaces the user has access to. Call this first to discover workspace ids needed by other tools.',
  inputShape,
  handler: async (_raw, ctx) => {
    try {
      const workspaces = await ctx.motion.listWorkspaces();
      return okJson({ count: workspaces.length, workspaces });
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
