// src/server.ts
//
// Build a fresh McpServer instance bound to a specific ToolContext (one
// per HTTP request). The server registers all tools from src/tools/index.ts
// and routes each call through ctx.motion (the per-user Motion client).

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { allTools } from './tools/index.js';
import type { ToolContext } from './tools/index.js';
import { z, type ZodRawShape } from 'zod';

const SERVER_NAME = 'Cential Motion MCP';
const SERVER_VERSION = '0.1.0';

export function buildMcpServerForRequest(ctx: ToolContext): McpServer {
  const server = new McpServer({
    name: SERVER_NAME,
    version: SERVER_VERSION,
  });

  for (const tool of allTools) {
    // Use registerTool (the non-deprecated API). We close over `ctx` so
    // each tool sees the right Motion client for THIS request. The SDK's
    // expected return type carries an index signature; ours doesn't, so
    // we cast the callback to satisfy structural compatibility.
    server.registerTool(
      tool.name,
      {
        description: tool.description,
        inputSchema: tool.inputShape as ZodRawShape,
      },
      (async (input: Record<string, unknown>) => {
        return await tool.handler(input ?? {}, ctx);
      }) as never,
    );
  }

  return server;
}

export { SERVER_NAME, SERVER_VERSION };
