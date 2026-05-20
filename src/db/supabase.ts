// src/db/supabase.ts
//
// Supabase client used for token storage. We use the SERVICE ROLE key
// because RLS is disabled on the `tokens` table — isolation is enforced
// at the application layer (every MCP request looks up the requesting
// user's encrypted Motion key from their bearer token).
//
// IMPORTANT: This client never holds Motion data, only encrypted bearer
// tokens. Motion data is fetched live from Motion's API on every request.

import { createClient, type SupabaseClient } from '@supabase/supabase-js';

let client: SupabaseClient | null = null;

export function getSupabase(): SupabaseClient {
  if (client) return client;

  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_KEY;
  if (!url || !key) {
    throw new Error('SUPABASE_URL and SUPABASE_SERVICE_KEY are required');
  }

  client = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  return client;
}

// Reset cached client — used by tests so they can swap env vars cleanly.
export function resetSupabaseForTesting(): void {
  client = null;
}
