# Morning summary — Cential Motion MCP overnight build

**TL;DR**: All the code is written, tested, and ready. 30 tests pass. The GitHub repo and Supabase project are provisioned. To finish, you do three things in ~10 minutes: `git push`, deploy on Railway, install in claude.ai.

---

## What's done (autonomously, overnight)

- **Code**: Full TypeScript implementation in `./` — 8 Motion tools, OAuth flow, per-user encrypted token storage, rate limiter, MCP HTTP server.
- **Tests**: 30 tests passing. `npm test` from this folder.
- **Docs**: `README.md`, `docs/TEAM_INSTALL.md`, `docs/SHIPPED.md`.
- **GitHub repo**: Created at https://github.com/Awentzelza/cential-motion-mcp (public, empty).
- **Supabase**: Project `cential-motion-mcp` provisioned at https://xaqjcrgasnfvkbhhilvk.supabase.co. `tokens` table created and migration applied.
- **Credentials captured**: See `~/Library/Application Support/Claude/local-agent-mode-sessions/*/outputs/secrets/deploy-credentials.md` — Supabase URL/key/password, fresh encryption key. **Move to 1Password and delete that file.**

## What you need to do (3 steps, ~10 minutes)

### Step 1 — Push code to GitHub (30 seconds)

```bash
cd "/Users/andre/Documents/andre-mcp-server/cential-motion-mcp"
# Wipe the broken .git folder from my failed init attempt (sandbox couldn't
# clean up after itself). Safe — there's nothing in it you want.
rm -rf .git
git init -b main
git add .
git commit -m "feat: initial implementation

Cential Motion MCP v0.1.0 — 8 Motion tools, per-user OAuth,
AES-256-GCM encrypted token storage, sliding-window rate
limiter, 30 tests passing."
git remote add origin https://github.com/Awentzelza/cential-motion-mcp.git
git push -u origin main
```

### Step 2 — Deploy on Railway (~5 minutes)

1. Open https://railway.com/dashboard, sign in with GitHub.
2. **New Project → Deploy from GitHub repo → `Awentzelza/cential-motion-mcp`**.
3. Once the service is created, open it → **Variables** tab → paste these 4 env vars. **Get the real values from `.private-do-not-commit/deploy-credentials.md`** (that file is .gitignored so it stays out of the repo):
   - `SUPABASE_URL` — see credentials file
   - `SUPABASE_SERVICE_KEY` — see credentials file
   - `ENCRYPTION_KEY` — see credentials file
   - `PUBLIC_URL` — set this to the Railway public URL after you generate the domain (next step)
4. **Settings → Networking → Generate Domain**. Copy the URL. Edit `PUBLIC_URL` env var to that URL (with `https://`). The service will redeploy.
5. Verify: open `<your-railway-url>/health` — should return `{"ok":true,...}`.

If Railway doesn't auto-detect Node, the build settings:
- Builder: Nixpacks
- Build command: `npm ci && npm run build`
- Start command: `npm start`

(That's already in `railway.json`, so it should pick up automatically.)

### Step 3 — Install in claude.ai (~1 minute)

1. https://claude.ai/settings/connectors → **Add custom connector**.
2. Paste your Railway URL.
3. Click **Connect** → claude.ai opens the OAuth page.
4. Paste your Motion API key (https://app.usemotion.com/settings/api).
5. Submit. Done.

Ask Claude: *"What's on my Motion schedule today?"* — you should see real Motion data.

### Step 4 — Verify per-user isolation (the acceptance test)

1. Have a teammate add the connector with their own Motion key.
2. They run the same query. They should see THEIR data, not yours.
3. Check that they can't see workspaces/projects/tasks you have but they don't.

If both pass, you've met the v1 "definition of done".

## What I tried and didn't finish

- **GitHub push via Chrome web upload**: file_upload tool got stuck on the first file. Not worth fighting; `git push` from your terminal is faster than any browser-driven workaround.
- **Railway sign-in**: That tab wasn't actually logged in when you went to bed (it showed the generic landing page, not the dashboard). Couldn't proceed without your credentials.
- **claude.ai connector install**: Blocked on Railway URL.

## Files of note

- `README.md` — public-facing, ready for repo home
- `docs/TEAM_INSTALL.md` — give to teammates after you have the Railway URL (search/replace the `<FILL_IN_DEPLOYED_RAILWAY_URL>` placeholder)
- `docs/SHIPPED.md` — what shipped, what's deferred, known sharp edges
- `migrations/0001_tokens.sql` — already applied to Supabase, but kept in repo for fork-and-deploy reproducibility

## Test it locally first (optional)

```bash
cd "/Users/andre/Documents/andre-mcp-server/cential-motion-mcp"
npm install
cp .env.example .env
# Fill in .env with the values above + PUBLIC_URL=http://localhost:3000
npm test    # should print "tests 30, pass 30, fail 0"
npm run dev # starts on localhost:3000
```

Then visit http://localhost:3000/ to see the landing page, and http://localhost:3000/oauth/authorize?redirect_uri=http://localhost:6274/oauth/callback to see the Motion-key form.

## Definition-of-done checklist

When all four are checked, ship it:

- [ ] Connector installed in your claude.ai, "what's on my schedule" returns real Motion data scoped to your permissions
- [ ] Second teammate's connector returns their data, different from yours
- [ ] Burst-test 13 questions in 3 minutes from one account; 13th fails cleanly with "retry after Xs", not a 500
- [ ] Supabase `revoked_at` flag on a row makes subsequent `/mcp` calls from that bearer 401

## Don't forget

- **Delete `.private-do-not-commit/deploy-credentials.md`** after copying to 1Password.
- **Save the encryption key forever** — rotating it invalidates every stored Motion key with no recovery path.
- The repo is currently **public**. Switch to private at github.com/Awentzelza/cential-motion-mcp/settings if you'd rather.

## A note about location

I had to put this folder *inside* the andre-context working tree (`/Users/andre/Documents/andre-mcp-server/`) because that's the folder you connected. That means `git status` inside andre-context will show `cential-motion-mcp/` as an untracked directory. Three options:

1. **Move the folder** out: `mv "/Users/andre/Documents/andre-mcp-server/cential-motion-mcp" "/Users/andre/Documents/cential-motion-mcp"`, then re-run Step 1 with the new path. *Recommended.*
2. **Add to andre-context .gitignore**: append `cential-motion-mcp/` to `/Users/andre/Documents/andre-mcp-server/.gitignore`. Leaves the folder in place but hidden from andre-context's git.
3. **Ignore it** — the folder has its own .git, so it's independent. Just annoying in `git status` output.

I deliberately didn't pick for you because option 2 modifies andre-context, which you told me not to do.
