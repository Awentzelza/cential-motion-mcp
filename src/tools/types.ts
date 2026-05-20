// src/tools/types.ts
//
// Common shapes used by every MCP tool in this server.

import type { ZodRawShape } from 'zod';
import type { MotionClient } from '../motion/client.js';

/**
 * Per-request context handed to every tool. Carries the per-user Motion
 * client. The MCP transport layer is responsible for resolving the
 * bearer token to a Motion key and constructing this client BEFORE
 * dispatching the tool call.
 */
export interface ToolContext {
  motion: MotionClient;
  // Opaque token id used only for logging. Not the bearer itself, not
  // the Motion key. Helps correlate logs without leaking secrets.
  tokenId: string;
}

/**
 * Standard MCP tool response shape.
 */
export interface ToolResponse {
  content: Array<{ type: 'text'; text: string }>;
  isError?: boolean;
}

export interface ToolDefinition<TShape extends ZodRawShape = ZodRawShape> {
  name: string;
  description: string;
  inputShape: TShape;
  handler: (
    input: Record<string, unknown>,
    ctx: ToolContext,
  ) => Promise<ToolResponse>;
}

export function ok(text: string): ToolResponse {
  return { content: [{ type: 'text', text }] };
}

export function okJson(value: unknown): ToolResponse {
  return ok(JSON.stringify(value, null, 2));
}

export function err(text: string): ToolResponse {
  return { content: [{ type: 'text', text: `Error: ${text}` }], isError: true };
}
