// src/auth/tokens.ts
//
// Token store: issue, look up, and revoke per-user bearer tokens that
// map to encrypted Motion API keys.
//
// Threat model: an attacker with read access to the Supabase tokens table
// gets ciphertexts and BLAKE2b hashes of bearer tokens. Without
// ENCRYPTION_KEY (env-only) they can't decrypt Motion keys. Without the
// raw bearer they can't authenticate against /mcp.
//
// Privacy: this module never logs Motion keys, bearer tokens, or
// ciphertexts. It logs token_id (an alias for token_hash, prefixed-truncated
// for human readability) only.

import { getSupabase } from '../db/supabase.js';
import {
  encryptMotionKey,
  decryptMotionKey,
  generateBearerToken,
  hashBearerToken,
} from './crypto.js';
import { log } from '../log.js';

export interface IssuedToken {
  /** The opaque bearer the user pastes / claude.ai stores. Show ONCE. */
  bearer: string;
  /** Human-readable id for logs. NOT a secret. */
  tokenId: string;
}

export interface ResolvedToken {
  motionKey: string;
  tokenId: string;
  accountType: 'individual' | 'team' | 'unknown';
}

/**
 * Create a new bearer token for `motionKey` and persist it (encrypted).
 * Returns the raw bearer — the caller MUST hand it to the user and
 * forget it; it's not retrievable later.
 */
export async function issueToken(opts: {
  motionKey: string;
  label?: string;
}): Promise<IssuedToken> {
  const bearer = await generateBearerToken();
  const tokenHash = await hashBearerToken(bearer);
  const encrypted = await encryptMotionKey(opts.motionKey);

  const { error } = await getSupabase().from('tokens').insert({
    token_hash: tokenHash,
    motion_key_encrypted: encrypted,
    account_type: 'unknown',
    label: opts.label ?? null,
  });
  if (error) {
    throw new Error(`Failed to persist token: ${error.message}`);
  }

  const tokenId = tokenIdFromHash(tokenHash);
  log.info('token issued', { token_id: tokenId, has_label: !!opts.label });
  return { bearer, tokenId };
}

/**
 * Look up a bearer token. Returns the decrypted Motion key + cached tier
 * if the token is valid and not revoked; null if not found / revoked.
 */
export async function resolveBearer(bearer: string): Promise<ResolvedToken | null> {
  if (!bearer || bearer.length < 32) return null;
  const tokenHash = await hashBearerToken(bearer);

  const { data, error } = await getSupabase()
    .from('tokens')
    .select('motion_key_encrypted, account_type, revoked_at')
    .eq('token_hash', tokenHash)
    .maybeSingle();

  if (error || !data) return null;
  if (data.revoked_at) return null;

  let motionKey: string;
  try {
    motionKey = await decryptMotionKey(data.motion_key_encrypted as string);
  } catch (e) {
    log.error('token decrypt failed', {
      token_id: tokenIdFromHash(tokenHash),
      reason: e instanceof Error ? e.message : 'unknown',
    });
    return null;
  }

  // Best-effort last_used update — fire and forget, don't block requests.
  void getSupabase()
    .from('tokens')
    .update({ last_used_at: new Date().toISOString() })
    .eq('token_hash', tokenHash);

  return {
    motionKey,
    tokenId: tokenIdFromHash(tokenHash),
    accountType: (data.account_type as ResolvedToken['accountType']) ?? 'unknown',
  };
}

/**
 * Persist a discovered tier so subsequent calls hit the right rate-limit
 * budget without re-probing. Best effort — failure is logged, not fatal.
 */
export async function setTokenAccountType(
  bearer: string,
  accountType: 'individual' | 'team',
): Promise<void> {
  const tokenHash = await hashBearerToken(bearer);
  const { error } = await getSupabase()
    .from('tokens')
    .update({ account_type: accountType })
    .eq('token_hash', tokenHash);
  if (error) {
    log.warn('failed to persist account_type', {
      token_id: tokenIdFromHash(tokenHash),
      reason: error.message,
    });
  }
}

/**
 * Soft-revoke a bearer. Used by the /oauth/revoke endpoint (and tests).
 */
export async function revokeBearer(bearer: string): Promise<boolean> {
  const tokenHash = await hashBearerToken(bearer);
  const { error, data } = await getSupabase()
    .from('tokens')
    .update({ revoked_at: new Date().toISOString() })
    .eq('token_hash', tokenHash)
    .select('token_hash')
    .maybeSingle();
  if (error) {
    log.warn('revoke failed', { reason: error.message });
    return false;
  }
  return !!data;
}

/**
 * Stable, non-secret id for logs: first 12 hex chars of the token hash.
 */
function tokenIdFromHash(tokenHash: string): string {
  return tokenHash.slice(0, 12);
}
