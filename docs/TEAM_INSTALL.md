# Adding the Cential Motion connector in claude.ai

This is for Cential teammates who want to use Motion from inside claude.ai. Engineering already deployed the connector — you just need to add it to your claude.ai account.

You'll need a Motion API key and about 90 seconds.

## 1. Grab your Motion API key

1. Open [app.usemotion.com](https://app.usemotion.com) and sign in.
2. Click your avatar → **Settings**.
3. Open the **API** tab.
4. If you don't have a key yet, click **Generate API Key** and copy it. If you already have one, copy it.

Keep this key private — it has the same access to your Motion account as your password.

## 2. Add the connector in claude.ai

1. Open [claude.ai](https://claude.ai) and sign in with your Cential email.
2. Click your avatar (bottom-left) → **Settings**.
3. Open **Connectors**.
4. Click **Add custom connector**.
5. Paste the connector URL:

   ```
   <FILL_IN_DEPLOYED_RAILWAY_URL>
   ```

6. Click **Connect**.
7. claude.ai opens a one-page form titled **Connect your Motion account**.
8. Paste your Motion API key, optionally add a label (helps you recognise it later — e.g. "MacBook"), and click **Connect Motion**.
9. claude.ai will redirect you back. The connector should show as **Connected**.

That's it. You won't need to do this again unless you revoke the token or rotate your Motion key.

## 3. Try it

Start a new claude.ai chat and ask:

> "What's on my Motion schedule today?"

Claude should call the `get_my_schedule` tool, hit your Motion account with your key, and answer.

Other useful prompts:

- "List my Motion workspaces."
- "Create a Motion task in my Cential workspace for finishing the Q3 report, high priority, due Friday."
- "What Motion tasks are assigned to me with high priority that aren't done?"
- "Mark the 'Draft proposal' task complete."

## What this connector can and can't see

- It only sees your Motion data. Two teammates using this same connector see completely different data — there is no shared access.
- It can read tasks, projects, workspaces, schedules. It can create and update tasks, including marking them complete.
- It can't (yet) create projects, manage recurring tasks, post comments, or change workspace settings.

## Privacy

- Your Motion API key is encrypted at rest using AES-256-GCM. Only the running server can decrypt it, and only to make Motion API calls on your behalf.
- The server never logs Motion API response bodies.
- Andre can revoke any teammate's stored token if needed. To do that yourself in the meantime, rotate the API key inside Motion — that immediately makes the old one (the one this connector stored) useless.

## If something goes wrong

- **"Bearer token not recognised"** — the connector's token got out of sync. Remove the connector and add it again with a fresh Motion key.
- **"Motion rate limit hit"** — Motion limits individual accounts to 12 requests / 3 minutes. Wait the suggested number of seconds and try again. If you hit this a lot, ask Andre about upgrading to a team Motion account, which raises the limit to 120 / 3 minutes.
- **Anything else** — message Andre. Include the prompt you used and the error text Claude returned.
