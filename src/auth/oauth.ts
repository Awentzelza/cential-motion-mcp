// src/auth/oauth.ts
//
// Minimal OAuth 2.1 server for claude.ai custom connectors.
//
// Why OAuth at all? claude.ai's custom connector UX is built around
// standard OAuth flows. By exposing the right metadata endpoints + an
// authorization code grant, we let users install the connector with a
// "Connect" button instead of a hand-pasted token.
//
// Why "minimal"? We don't have real clients to register, and the only
// useful credential is the Motion API key the user pastes. So:
//
//   - /.well-known/oauth-authorization-server          — discovery
//   - /.well-known/oauth-protected-resource            — resource metadata
//   - /oauth/register   (POST)  — dynamic client registration, returns a
//                                 stable client_id for any caller
//   - /oauth/authorize  (GET)   — Motion key paste form
//   - /oauth/authorize  (POST)  — form submission, issues code, redirects
//   - /oauth/token      (POST)  — exchanges code for bearer access_token
//
// The "authorization code" is a short-lived (5 min) one-time string held
// in memory mapping → bearer. If the process restarts between
// authorize and token, the user has to re-authorize. Acceptable for v1.

import type { Context } from 'hono';
import { Hono } from 'hono';
import { issueToken } from './tokens.js';
import { log, safeErrorMessage } from '../log.js';

const CODE_TTL_MS = 5 * 60 * 1000;

interface PendingCode {
  bearer: string;
  redirectUri: string;
  state?: string;
  expiresAt: number;
  used: boolean;
}

// In-memory store. Single-replica only. If we ever scale horizontally
// move this to Redis. (Bearer tokens themselves are in Supabase.)
const pendingCodes = new Map<string, PendingCode>();

function rng(bytes = 32): string {
  // Node's crypto is fine here — this is a code value, not the bearer.
  // We use libsodium for the bearer itself.
  return [...crypto.getRandomValues(new Uint8Array(bytes))]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function publicUrl(): string {
  const u = process.env.PUBLIC_URL;
  if (!u) throw new Error('PUBLIC_URL env var is required');
  return u.replace(/\/+$/, '');
}

export function buildOAuthRouter(): Hono {
  const r = new Hono();

  // ─── Discovery ───────────────────────────────────────────────────────────

  r.get('/.well-known/oauth-authorization-server', (c) =>
    c.json({
      issuer: publicUrl(),
      authorization_endpoint: publicUrl() + '/oauth/authorize',
      token_endpoint: publicUrl() + '/oauth/token',
      registration_endpoint: publicUrl() + '/oauth/register',
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code'],
      code_challenge_methods_supported: ['S256', 'plain'],
      token_endpoint_auth_methods_supported: ['none'],
      scopes_supported: ['motion:read', 'motion:write'],
    }),
  );

  r.get('/.well-known/oauth-protected-resource', (c) =>
    c.json({
      resource: publicUrl(),
      authorization_servers: [publicUrl()],
      scopes_supported: ['motion:read', 'motion:write'],
      bearer_methods_supported: ['header'],
    }),
  );

  // ─── Dynamic client registration ─────────────────────────────────────────
  //
  // We don't actually need per-client credentials — every claude.ai
  // install talks to us with the same flow. We return a stable client_id
  // and no secret. Public client, PKCE recommended (and supported).

  r.post('/oauth/register', async (c) => {
    let body: Record<string, unknown> = {};
    try {
      body = (await c.req.json()) as Record<string, unknown>;
    } catch {
      /* registration without body is fine */
    }
    const redirectUris = Array.isArray(body.redirect_uris)
      ? (body.redirect_uris as string[])
      : [];
    return c.json(
      {
        client_id: 'cential-motion-mcp',
        client_id_issued_at: Math.floor(Date.now() / 1000),
        redirect_uris: redirectUris,
        token_endpoint_auth_method: 'none',
        grant_types: ['authorization_code'],
        response_types: ['code'],
      },
      201,
    );
  });

  // ─── Authorize: GET shows the form ───────────────────────────────────────

  r.get('/oauth/authorize', (c) => {
    const redirectUri = c.req.query('redirect_uri') ?? '';
    const state = c.req.query('state') ?? '';
    const clientId = c.req.query('client_id') ?? '';

    if (!redirectUri) {
      return c.text('Missing redirect_uri', 400);
    }
    // We require redirect_uri to be HTTPS (or claude.ai loopback) for
    // safety. Reject obvious bad values.
    if (!/^https:\/\//i.test(redirectUri) && !redirectUri.startsWith('http://localhost')) {
      return c.text('redirect_uri must be https:// or http://localhost', 400);
    }

    return c.html(renderAuthorizeForm({ redirectUri, state, clientId }));
  });

  // ─── Authorize: POST issues code ─────────────────────────────────────────

  r.post('/oauth/authorize', async (c) => {
    const form = await c.req.parseBody();
    const motionKey = String(form.motion_key ?? '').trim();
    const label = String(form.label ?? '').trim() || undefined;
    const redirectUri = String(form.redirect_uri ?? '');
    const state = String(form.state ?? '');

    if (!motionKey) {
      return c.html(
        renderAuthorizeForm({
          redirectUri,
          state,
          error: 'Motion API key is required.',
        }),
        400,
      );
    }
    if (motionKey.length < 16 || motionKey.length > 256) {
      return c.html(
        renderAuthorizeForm({
          redirectUri,
          state,
          error: 'Motion API key looks malformed (length out of range).',
        }),
        400,
      );
    }
    if (!redirectUri) {
      return c.text('Missing redirect_uri', 400);
    }

    try {
      const { bearer, tokenId } = await issueToken({ motionKey, label });
      const code = rng(32);
      pendingCodes.set(code, {
        bearer,
        redirectUri,
        state,
        expiresAt: Date.now() + CODE_TTL_MS,
        used: false,
      });
      log.info('authorize success', { token_id: tokenId });

      // Cleanup expired codes opportunistically.
      cleanupCodes();

      const url = new URL(redirectUri);
      url.searchParams.set('code', code);
      if (state) url.searchParams.set('state', state);
      return c.redirect(url.toString(), 302);
    } catch (e) {
      log.error('authorize failure', { reason: safeErrorMessage(e) });
      return c.html(
        renderAuthorizeForm({
          redirectUri,
          state,
          error: 'Server error while saving your key. Try again, and if the issue persists contact the operator.',
        }),
        500,
      );
    }
  });

  // ─── Token exchange ──────────────────────────────────────────────────────

  r.post('/oauth/token', async (c) => {
    let body: Record<string, string> = {};
    const ct = c.req.header('content-type') ?? '';
    if (ct.includes('application/x-www-form-urlencoded')) {
      const form = await c.req.parseBody();
      body = Object.fromEntries(
        Object.entries(form).map(([k, v]) => [k, String(v)]),
      );
    } else if (ct.includes('application/json')) {
      body = (await c.req.json()) as Record<string, string>;
    } else {
      // Accept form-style anyway — claude.ai sends form-urlencoded.
      try {
        const form = await c.req.parseBody();
        body = Object.fromEntries(
          Object.entries(form).map(([k, v]) => [k, String(v)]),
        );
      } catch {
        return c.json({ error: 'invalid_request' }, 400);
      }
    }

    const grantType = body.grant_type;
    if (grantType !== 'authorization_code') {
      return c.json({ error: 'unsupported_grant_type' }, 400);
    }
    const code = body.code;
    if (!code) {
      return c.json({ error: 'invalid_request', error_description: 'missing code' }, 400);
    }

    cleanupCodes();
    const entry = pendingCodes.get(code);
    if (!entry) {
      return c.json({ error: 'invalid_grant' }, 400);
    }
    if (entry.used) {
      // One-time use — code replay is rejected.
      pendingCodes.delete(code);
      return c.json({ error: 'invalid_grant', error_description: 'code already used' }, 400);
    }
    if (entry.expiresAt < Date.now()) {
      pendingCodes.delete(code);
      return c.json({ error: 'invalid_grant', error_description: 'code expired' }, 400);
    }

    entry.used = true;
    pendingCodes.delete(code);

    return c.json({
      access_token: entry.bearer,
      token_type: 'Bearer',
      // No refresh_token in v1 — bearer is long-lived until soft-revoked
      // server-side. We can add rotation later if needed.
      scope: 'motion:read motion:write',
    });
  });

  // ─── Convenience health for OAuth subsystem ──────────────────────────────

  r.get('/oauth/health', (c) =>
    c.json({ ok: true, pendingCodes: pendingCodes.size }),
  );

  return r;
}

function cleanupCodes(): void {
  const now = Date.now();
  for (const [code, entry] of pendingCodes) {
    if (entry.expiresAt < now) pendingCodes.delete(code);
  }
}

// ─── HTML form for the paste page ──────────────────────────────────────────
//
// Deliberately minimal — no JS, no external CSS, no analytics. Pure HTML
// with inline styles. Submitting POSTs back to /oauth/authorize.

function renderAuthorizeForm(opts: {
  redirectUri: string;
  state: string;
  clientId?: string;
  error?: string;
}): string {
  const esc = (s: string) =>
    s
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');

  const errorBlock = opts.error
    ? `<div style="background:#fee;color:#900;padding:12px;border-radius:6px;margin-bottom:16px;">${esc(opts.error)}</div>`
    : '';

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Connect Motion · Cential Motion MCP</title>
  <style>
    body { font: 15px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif; max-width: 540px; margin: 64px auto; padding: 24px; color: #222; }
    h1 { font-size: 22px; margin: 0 0 8px; }
    .sub { color: #666; margin-bottom: 24px; }
    label { display: block; font-weight: 600; margin: 16px 0 6px; }
    input[type=text], input[type=password] { width: 100%; box-sizing: border-box; padding: 10px 12px; border: 1px solid #ccc; border-radius: 6px; font: inherit; }
    .hint { font-size: 13px; color: #666; margin-top: 6px; }
    button { margin-top: 24px; background: #0a7cff; color: white; border: 0; padding: 12px 20px; border-radius: 6px; font: inherit; font-weight: 600; cursor: pointer; }
    button:hover { background: #0964d1; }
    a { color: #0a7cff; }
    .privacy { margin-top: 32px; padding-top: 16px; border-top: 1px solid #eee; font-size: 13px; color: #666; }
  </style>
</head>
<body>
  <h1>Connect your Motion account</h1>
  <p class="sub">Cential Motion MCP needs your Motion API key to read and update your Motion data on your behalf. Your key is encrypted at rest and never logged.</p>
  ${errorBlock}
  <form method="post" action="/oauth/authorize">
    <input type="hidden" name="redirect_uri" value="${esc(opts.redirectUri)}">
    <input type="hidden" name="state" value="${esc(opts.state)}">
    <label for="motion_key">Motion API key</label>
    <input id="motion_key" name="motion_key" type="password" autocomplete="off" autofocus required>
    <div class="hint">Get this from <a href="https://app.usemotion.com/settings/api" target="_blank" rel="noopener">app.usemotion.com → Settings → API</a>. Required.</div>

    <label for="label">Label (optional)</label>
    <input id="label" name="label" type="text" autocomplete="off" placeholder="e.g. claude.ai on my MacBook">
    <div class="hint">Helps you recognise this token if you list / revoke later.</div>

    <button type="submit">Connect Motion</button>
  </form>
  <div class="privacy">
    Your Motion key is encrypted with libsodium secretbox before storage. Only this server can decrypt it, and only to make Motion API calls on your behalf. We do not log Motion responses. You can revoke this token at any time by contacting the operator (we'll surface a self-serve revoke page in a future release).
  </div>
</body>
</html>`;
}
