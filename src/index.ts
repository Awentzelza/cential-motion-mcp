// src/index.ts
//
// Entry point. Validates required env, boots the Hono app on
// @hono/node-server, and logs startup.

import { serve } from '@hono/node-server';
import { buildApp } from './http.js';
import { initCrypto } from './auth/crypto.js';
import { log } from './log.js';

async function main() {
  // Fail fast on missing config rather than at first request.
  const required = ['PUBLIC_URL', 'SUPABASE_URL', 'SUPABASE_SERVICE_KEY', 'ENCRYPTION_KEY'];
  const missing = required.filter((k) => !process.env[k]);
  if (missing.length) {
    // eslint-disable-next-line no-console
    console.error(`Missing required env vars: ${missing.join(', ')}`);
    process.exit(1);
  }

  await initCrypto();

  const port = Number(process.env.PORT ?? 3000);
  const app = buildApp();

  serve(
    {
      fetch: app.fetch,
      port,
      // We bind to 0.0.0.0 implicitly — Railway needs it.
    },
    (info) => {
      log.info('cential-motion-mcp started', {
        port: info.port,
        public_url: process.env.PUBLIC_URL,
      });
    },
  );
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error('Fatal startup error:', err);
  process.exit(1);
});
