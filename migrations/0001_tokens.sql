-- 0001_tokens.sql
--
-- Cential Motion MCP — token storage.
--
-- We store opaque bearer tokens (as BLAKE2b hashes) mapped to
-- libsodium-encrypted Motion API keys. RLS is intentionally OFF on this
-- table — isolation is enforced in application code, and we connect with
-- the service-role key. Do not expose this table through the anon key.

create table if not exists tokens (
  -- BLAKE2b-32 hex digest of the bearer token. The raw token is never
  -- stored. 64 hex chars.
  token_hash text primary key,

  -- libsodium secretbox_easy wire format: nonce_hex || ciphertext_hex.
  -- The encryption key lives in the runtime env (ENCRYPTION_KEY) and not
  -- in the DB. Rotating ENCRYPTION_KEY invalidates this column.
  motion_key_encrypted text not null,

  -- 'individual' (12 req / 3min) | 'team' (120 req / 3min) | 'unknown'.
  -- We probe Motion on first call and persist the discovered tier so the
  -- rate limiter can pick the right budget without re-probing every time.
  account_type text not null default 'unknown'
    check (account_type in ('individual', 'team', 'unknown')),

  -- Optional human label so the user can recognise the token later. Set
  -- from the /oauth/authorize page (e.g. "MacBook claude.ai connector").
  label text,

  created_at timestamptz not null default now(),
  last_used_at timestamptz,

  -- Soft revoke flag. Hard-deleted rows make audit trails harder, so we
  -- prefer revocation by flag plus a periodic prune job (not yet built).
  revoked_at timestamptz
);

create index if not exists tokens_last_used_idx
  on tokens (last_used_at desc nulls last);

-- Defensive: never expose tokens table to anon role.
revoke all on tokens from anon;
revoke all on tokens from authenticated;

comment on table tokens is
  'Cential Motion MCP bearer tokens. Maps opaque bearer (by hash) to a per-user encrypted Motion API key. RLS intentionally OFF; access only via service role.';
