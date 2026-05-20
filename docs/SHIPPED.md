# What shipped — v0.1.0 build summary

Written: 2026-05-19 / overnight build.

## What's in the box

A working Node 20 / TypeScript MCP server that:

- Exposes 8 Motion tools over Streamable HTTP transport.
- Authenticates each request with a per-user bearer token mapped to an AES-256-GCM-encrypted Motion API key.
- Rate-limits Motion calls per API key (12 / 3 min individual, auto-upgraded to 120 / 3 min when a team account is detected).
- Provides an OAuth 2.1 flow with discovery and dynamic client registration so claude.ai can install it as a standard custom connector.
- Has 30 passing tests covering crypto, rate limiting, every tool's happy path, the OAuth flow, and per-user data isolation.
- Builds clean under strict TypeScript (`tsc --noEmit` passes).

The code is in `/Users/andre/Documents/andre-mcp-server/cential-motion-mcp/`. Treat it as a fresh repo — it's deliberately isolated from `andre-context` (the surrounding folder).

## Architecture choices worth knowing

- **Per-request `MotionClient` instance, never shared.** Each MCP request resolves the bearer to a Motion key, builds a fresh client, and dispatches. There is no path in the code where one user's key serves another user's request.
- **Native `node:crypto` instead of libsodium.** Originally specced libsodium, but its ESM resolution broke under Node 22 + tsx. AES-256-GCM provides the same authenticated-encryption guarantees, ships in core Node, and removed a dependency.
- **Stateless MCP transport.** Each `/mcp` POST gets its own `StreamableHTTPServerTransport`. No session resumption — fine for v1, can revisit if we need long-lived sessions for streaming responses.
- **OAuth codes live in memory.** The 5-minute one-time authorization code map is a `Map` in the running process. Single Railway replica only. If we ever go multi-replica, move to Redis.
- **Token storage is hash-only.** The raw bearer is never persisted; we store `sha256(bearer)`. Even with a Supabase compromise an attacker can't make `/mcp` calls.

## What's deliberately deferred

- Recurring tasks, comments, custom fields, project creation, user management — all explicitly out of scope for v1 per the brief.
- Self-serve token revocation (a `/oauth/revoke` page). The backend already supports it (`revokeBearer`); we just don't have a UI. Andre can run revokes via Supabase SQL until then.
- Token rotation / refresh tokens. Bearers are long-lived until soft-revoked.
- Multi-replica deploys. Rate-limiter and OAuth code map are in-process.

## Limitations and known sharp edges

- **First Motion call per session always costs a `/workspaces` round-trip** for tier detection. The probe counts against the rate budget. Fine because conservative budget would apply anyway, but worth knowing.
- **Motion's `/schedules` response shape varies.** We surface it as raw JSON; the model handles it. If teammates report schedule output looking weird, that's the first place to look.
- **Update tool always re-fetches the task** if `name`/`workspaceId` aren't passed, because Motion's PATCH requires them. Two API calls per update; acceptable.
- **No Supabase connection pool tuning.** Each request makes a Supabase round trip. At Cential's scale this is fine, but if we ever go big we'd want to revisit.

## Deploy status as of overnight

I left these tabs queued in Claude in Chrome for you to confirm in the morning before I drove them:

- `https://github.com/new` — for creating `andrewentzel/cential-motion-mcp`
- `https://supabase.com/dashboard/organizations` — for provisioning the Supabase project
- `https://railway.com/dashboard` — for the deploy
- `https://claude.ai/settings/connectors` — for installing the connector

Whether I got further than that overnight is logged in the chat. If I didn't reach a step, the README has copy-paste-grade instructions for finishing it manually.

## Adding the connector for a teammate

See `docs/TEAM_INSTALL.md` for the user-facing version. Short answer: they paste the deployed URL into claude.ai → Settings → Connectors → Add custom connector, then paste their Motion API key in the OAuth form that pops up.

## What to test once it's live

1. Add the connector with your own Motion key. Ask "what's on my Motion schedule today?" Expect real data.
2. Ask another Cential teammate to add the connector with their key. Have them ask the same question. Expect different data scoped to *their* permissions — and verify they can't see anything you created in a workspace they don't have access to.
3. Burst-test: ask 13 successive Motion-touching questions in 3 minutes from one account. Expect the 13th to either wait briefly or fail with a clean "retry after Xs" message — not a server error.
4. Revoke: in Supabase SQL Editor, `update tokens set revoked_at = now() where token_hash = '...';`. The next claude.ai request from that user should 401.

If all four work, ship it.
