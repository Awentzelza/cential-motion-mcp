// src/http.ts
//
// HTTP layer: Hono app that exposes:
//   GET  /                                  -> friendly landing page
//   GET  /health                            -> health check
//   GET  /.well-known/oauth-*               -> OAuth discovery (via oauth router)
//   GET  /oauth/authorize                   -> Motion key paste form
//   POST /oauth/authorize                   -> form submit → issue code
//   POST /oauth/token                       -> code → access_token
//   POST /oauth/register                    -> dynamic client reg
//   POST /mcp                               -> MCP Streamable HTTP transport
//   GET  /mcp                               -> SSE poll-back for transport
//   DELETE /mcp                             -> session close
//
// MCP requests authenticate via Bearer header. We resolve the bearer to
// a Motion key, build a per-request MotionClient, then dispatch to the
// MCP SDK's StreamableHTTPServerTransport with that context.

import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { logger as honoLogger } from 'hono/logger';
import { buildOAuthRouter } from './auth/oauth.js';
import { resolveBearer } from './auth/tokens.js';
import { MotionClient } from './motion/client.js';
import { buildMcpServerForRequest, SERVER_NAME, SERVER_VERSION } from './server.js';
import { log, safeErrorMessage } from './log.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { Context } from 'hono';

const DEFAULT_ALLOWED_ORIGINS = [
  'https://claude.ai',
  'https://*.claude.ai',
  'https://anthropic.com',
  'https://*.anthropic.com',
];

function getAllowedOrigins(): string[] {
  const raw = process.env.ALLOWED_ORIGINS;
  if (!raw) return DEFAULT_ALLOWED_ORIGINS;
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

export function buildApp(): Hono {
  const app = new Hono();

  // CORS — claude.ai needs to call /mcp from a browser context. We allow
  // the well-known claude.ai origins by default.
  app.use(
    '*',
    cors({
      origin: (origin) => {
        const allowed = getAllowedOrigins();
        if (!origin) return null;
        for (const pattern of allowed) {
          if (pattern === origin) return origin;
          if (pattern.includes('*')) {
            const re = new RegExp(
              '^' + pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$',
            );
            if (re.test(origin)) return origin;
          }
        }
        return null;
      },
      allowMethods: ['GET', 'POST', 'DELETE', 'OPTIONS'],
      allowHeaders: ['Content-Type', 'Authorization', 'Mcp-Session-Id'],
      exposeHeaders: ['Mcp-Session-Id'],
      credentials: false,
      maxAge: 86400,
    }),
  );

  // Light request logging — Hono's logger writes method+path+status, no
  // bodies. (Our safe logger is the one used inside tool handlers.)
  app.use('*', honoLogger((msg) => log.debug(msg)));

  // ─── Public endpoints ───────────────────────────────────────────────────

  app.get('/', (c) =>
    c.html(`<!doctype html><html><body style="font-family:system-ui;max-width:640px;margin:64px auto;padding:24px;line-height:1.5;color:#222">
<h1 style="margin:0 0 8px">${SERVER_NAME}</h1>
<p style="color:#666">Version ${SERVER_VERSION} · A remote MCP server that wraps the Motion API for use in claude.ai custom connectors.</p>
<h2>Install in claude.ai</h2>
<p>Add a custom connector pointing at this URL. claude.ai will walk you through the OAuth flow, which is just a one-page form where you paste your Motion API key.</p>
<h2>Privacy</h2>
<p>Your Motion API key is encrypted at rest using libsodium secretbox. Motion API response bodies are never logged. Each user's data is scoped to their own Motion permissions — this server never uses a shared service-account key.</p>
<p style="color:#888;font-size:13px">Source: <a href="https://github.com/andrewentzel/cential-motion-mcp">andrewentzel/cential-motion-mcp</a></p>
</body></html>`),
  );

  app.get('/health', (c) =>
    c.json({
      ok: true,
      name: SERVER_NAME,
      version: SERVER_VERSION,
      uptime_sec: Math.floor(process.uptime()),
    }),
  );

  // ─── OAuth router ───────────────────────────────────────────────────────

  app.route('/', buildOAuthRouter());

  // ─── /mcp ───────────────────────────────────────────────────────────────
  //
  // Bearer authenticate, resolve to per-user Motion key, build a fresh
  // MCP server + StreamableHTTP transport for this single request.

  const handleMcp = async (c: Context) => {
    const auth = c.req.header('authorization') ?? '';
    const m = /^Bearer\s+(.+)$/i.exec(auth);
    if (!m) {
      // Tell the client to authenticate via our OAuth flow.
      return c.json(
        { error: 'unauthorized', error_description: 'Missing Bearer token' },
        401,
        { 'WWW-Authenticate': `Bearer resource_metadata="${publicUrl()}/.well-known/oauth-protected-resource"` },
      );
    }
    const bearer = m[1]!.trim();

    const resolved = await resolveBearer(bearer);
    if (!resolved) {
      return c.json(
        { error: 'invalid_token', error_description: 'Bearer token not recognised or revoked' },
        401,
      );
    }

    const motion = new MotionClient(resolved.motionKey);
    const mcpServer = buildMcpServerForRequest({
      motion,
      tokenId: resolved.tokenId,
    });

    // The SDK's Streamable HTTP transport speaks node http req/res. Hono
    // gives us a Fetch Response; we adapt by piping through the node
    // wrapper that comes with @modelcontextprotocol/sdk. To keep this
    // simple and avoid pulling node:http types into Hono, we delegate
    // to the transport's request/response handling via Node's
    // IncomingMessage/ServerResponse — see http-node-bridge.ts.

    // Stateless mode: a new transport per request, no session resumption.
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined, // stateless
      enableJsonResponse: true,
    });

    await mcpServer.connect(transport);

    // Hono runs on @hono/node-server, so the underlying request/response
    // are Node's. We re-export them through the env binding the adapter
    // installs.
    const nodeReq = (c.env as { incoming?: import('node:http').IncomingMessage })
      .incoming;
    const nodeRes = (c.env as { outgoing?: import('node:http').ServerResponse })
      .outgoing;

    if (!nodeReq || !nodeRes) {
      log.error('mcp transport: node req/res unavailable', {
        token_id: resolved.tokenId,
      });
      return c.json({ error: 'internal_error' }, 500);
    }

    try {
      // For POST requests we need to also pass the parsed body. Stream the
      // raw request through to the SDK's transport.
      let parsedBody: unknown = undefined;
      if (c.req.method === 'POST') {
        try {
          parsedBody = await c.req.json();
        } catch {
          parsedBody = undefined;
        }
      }

      await transport.handleRequest(nodeReq, nodeRes, parsedBody);
    } catch (e) {
      log.error('mcp transport error', {
        token_id: resolved.tokenId,
        reason: safeErrorMessage(e),
      });
      if (!nodeRes.headersSent) {
        nodeRes.statusCode = 500;
        nodeRes.end(JSON.stringify({ error: 'internal_error' }));
      }
    }

    // Hono needs *some* Response. The transport has already written to
    // the underlying node res. Returning an empty Response is fine — the
    // adapter will see headersSent and won't double-write.
    return new Response(null, { status: 200 });
  };

  app.post('/mcp', handleMcp);
  app.get('/mcp', handleMcp);
  app.delete('/mcp', handleMcp);

  return app;
}

function publicUrl(): string {
  const u = process.env.PUBLIC_URL;
  if (!u) return '';
  return u.replace(/\/+$/, '');
}
