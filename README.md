# Cential Motion MCP

A remote [Model Context Protocol](https://modelcontextprotocol.io/) server that wraps the [Motion](https://www.usemotion.com/) API so the Cential team can manage Motion tasks, projects, and schedules from inside claude.ai — each person with their own Motion key, no shared service account, no data leakage between teammates.

This server installs as a **custom connector** in claude.ai. Each user pastes their own Motion API key once during OAuth, and Claude calls Motion on their behalf for the rest of the session.

---

## What it does

Eight tools, scoped to v1:

| Tool | What it does |
| --- | --- |
| `list_workspaces` | List Motion workspaces the user has access to |
| `list_projects` | List projects, optionally filtered by workspace |
| `list_tasks` | List tasks with filters: status, assignee, project, workspace, due-date window, limit |
| `get_task` | Fetch one task by id |
| `create_task` | Create a task (`name` + `workspaceId` required) |
| `update_task` | Update any field on a task |
| `complete_task` | Mark a task complete using its workspace's resolved status |
| `get_my_schedule` | Return Motion's auto-scheduled calendar items for a date range |

Deferred to a future version: recurring tasks, comments, custom fields, project creation, user management.

## Why a custom server (vs. existing community ones)

Several community Motion MCP servers exist (`h3ro-dev/motion-mcp`, `devondragon/MotionMCP`, `RF-D/motion-mcp`), but they're stdio servers for per-machine local installs. Cential needs:

- **HTTP transport** so claude.ai can connect remotely.
- **Per-user auth** so one connector URL serves the whole team with isolated data scopes.
- **Ownership** so we can iterate on Cential-specific behavior.

We built fresh, referencing the Motion endpoint patterns and the resolved-status workaround from Andre's personal `andre-context` MCP server.

## Access control model (the important part)

Each user provides their **own** Motion API key. The server never holds a shared/service-account key. Every Motion API call in a given MCP session is made with the requesting user's key, so Motion's own permission model — not ours — enforces what they can see. The server's job is to pass through.

Concretely:

- A user who isn't on a project in Motion will not see that project's tasks through this connector, ever.
- The server caches no Motion data across user sessions.
- Logs record metadata (tool name, HTTP status, latency) but **never** Motion API response bodies.

## How it works

1. User installs the connector in claude.ai using this server's public URL.
2. claude.ai walks them through OAuth: a single page where they paste their Motion API key.
3. The server encrypts the key with AES-256-GCM using a process-level encryption key, stores it in Supabase, and returns an opaque bearer token to claude.ai.
4. claude.ai sends `Authorization: Bearer <token>` on every `/mcp` call.
5. The server looks up the token, decrypts the Motion key, builds a fresh `MotionClient` for that request, and dispatches the tool.
6. The Motion client has a per-key rate limiter sliding-window-tracked at 12 req / 3 min (individual accounts) or 120 req / 3 min (team accounts). It probes the user's tier on the first `/workspaces` call and upgrades the budget.

## Tech stack

- TypeScript on Node 20+
- [`@modelcontextprotocol/sdk`](https://github.com/modelcontextprotocol/typescript-sdk) — Streamable HTTP transport
- [Hono](https://hono.dev/) HTTP framework
- [Zod](https://zod.dev/) for tool input validation
- [Supabase](https://supabase.com/) for encrypted token storage
- AES-256-GCM (node:crypto) for at-rest encryption
- Deployed on [Railway](https://railway.com/)

## Local development

```bash
# Install deps
npm install

# Copy and fill in env
cp .env.example .env

# Required:
#   PUBLIC_URL=http://localhost:3000
#   SUPABASE_URL=...
#   SUPABASE_SERVICE_KEY=...
#   ENCRYPTION_KEY=...   # generate with: node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"

# Run migrations against your Supabase project (one-time)
#   Paste migrations/0001_tokens.sql into Supabase SQL Editor and run.

# Start dev server
npm run dev

# Tests
npm test
```

### Inspecting tools

```bash
npx @modelcontextprotocol/inspector
# Point it at http://localhost:3000/mcp with a Bearer token issued through
# the /oauth/authorize flow (visit http://localhost:3000/oauth/authorize
# with redirect_uri=http://localhost:6274/oauth/callback).
```

## Deployment (Railway)

1. Create a Supabase project, get `Project URL` and `service_role` key.
2. Run `migrations/0001_tokens.sql` in the Supabase SQL Editor.
3. Generate an encryption key locally: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`. Save it — losing it invalidates every stored Motion key.
4. Create a Railway project from this GitHub repo.
5. Set these env vars in Railway:
   - `SUPABASE_URL`
   - `SUPABASE_SERVICE_KEY`
   - `ENCRYPTION_KEY`
   - `PUBLIC_URL` — your Railway public URL (e.g. `https://cential-motion-mcp.up.railway.app`)
6. Railway should auto-detect `nixpacks` and build. Verify `/health` returns `{ok:true}`.

## Adding the connector in claude.ai

1. Go to **claude.ai → Settings → Connectors → Add custom connector**.
2. Enter the deployed URL (e.g. `https://cential-motion-mcp.up.railway.app`).
3. Click **Connect** — claude.ai opens our `/oauth/authorize` page.
4. Paste your Motion API key (get it from [app.usemotion.com → Settings → API](https://app.usemotion.com/settings/api)).
5. Submit. claude.ai picks up the access token automatically.

After that, ask Claude things like:

- *"What's on my Motion schedule today?"*
- *"Create a Motion task in my Cential workspace for finishing the Q3 report, high priority, due Friday."*
- *"Mark the 'Draft proposal' task complete."*

## Privacy & security

- Motion API keys are encrypted at rest with AES-256-GCM. The encryption key is held in the runtime env (Railway env vars) and never committed.
- Bearer tokens are stored as SHA-256 hashes, not raw values.
- Motion API response bodies are never logged. Log records carry tool name, HTTP status, latency, and an opaque token id only.
- No cross-user data caching.

## Repo layout

```
src/
  index.ts            entry point
  http.ts             Hono app, OAuth + /mcp routes
  server.ts           builds an McpServer instance per request
  log.ts              safe structured logger
  auth/
    crypto.ts         AES-256-GCM helpers + bearer hashing
    oauth.ts          /oauth/authorize, /oauth/token, discovery
    tokens.ts         issue / resolve / revoke bearer tokens
  motion/
    client.ts         Motion API client (per-user)
    rate-limiter.ts   per-key sliding-window limiter
    types.ts          minimal Motion response types
  tools/              one file per MCP tool
  db/
    supabase.ts       lazy service-role Supabase client
migrations/
  0001_tokens.sql     tokens table + RLS-off note
test/
  rate-limiter.test.ts
  crypto.test.ts
  tools.test.ts
  oauth.test.ts
  isolation.test.ts
docs/
  TEAM_INSTALL.md     short non-engineering install guide
```

## Test suite

```
npm test
```

Runs:

- **rate-limiter** — sliding-window admission, fail-fast vs. wait, FIFO drain, per-key isolation, tier upgrade.
- **crypto** — encrypt/decrypt round-trip, random-nonce uniqueness, tamper rejection, bearer generation, token hashing.
- **tools** — happy path for each of the 8 tools using a fake Motion HTTP layer.
- **oauth** — discovery endpoint, form render, code → token exchange, replay rejection, `/mcp` auth failures.
- **isolation** — two API keys see independent data; constructing a `MotionClient` without a key throws.

All 30 tests pass on Node 20+.

## License

MIT.

## Author

Andre Wentzel · [andre.wentzel@centialconsulting.com](mailto:andre.wentzel@centialconsulting.com)
