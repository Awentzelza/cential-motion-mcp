// src/motion/rate-limiter.ts
//
// Per-API-key rate limiter for the Motion API.
//
// Motion's documented limits:
//   - Individual accounts: 12 requests / 3 minutes
//   - Team accounts:      120 requests / 3 minutes
//
// We bucket requests by API key (the Motion key, not our bearer token) so
// users with different Motion keys never share a bucket. Within a key's
// bucket we maintain a sliding 3-min window of request timestamps.
//
// When a request arrives and the window is full, the caller awaits until
// either (a) the oldest request ages out of the window (and we can admit),
// or (b) RATE_LIMIT_MAX_WAIT_MS elapses, in which case we throw a
// RateLimitError carrying a retry-after seconds value derived from the
// window edge.
//
// Tier discovery: we start at 'unknown' (which uses the conservative
// individual budget) and let the Motion client upgrade us to 'team' the
// first time we see a Motion response that indicates a team account.
// (Motion doesn't return a direct tier flag — see motion/client.ts for
// the team-detection heuristic.)

import { log } from '../log.js';

export type AccountTier = 'individual' | 'team' | 'unknown';

export class RateLimitError extends Error {
  public readonly retryAfterSec: number;
  public readonly tier: AccountTier;
  constructor(retryAfterSec: number, tier: AccountTier) {
    super(
      `Motion rate limit exceeded for this user (${tier} tier). ` +
        `Retry after ${retryAfterSec}s.`,
    );
    this.name = 'RateLimitError';
    this.retryAfterSec = retryAfterSec;
    this.tier = tier;
  }
}

interface KeyBucket {
  tier: AccountTier;
  // Timestamps (ms epoch) of requests within the current window.
  hits: number[];
  // Queue of pending acquire() resolvers waiting on slots.
  waiters: Array<{
    resolve: () => void;
    reject: (e: Error) => void;
    deadline: number;
    timeout: ReturnType<typeof setTimeout>;
  }>;
}

export interface RateLimiterConfig {
  windowMs: number;
  individualLimit: number;
  teamLimit: number;
  maxWaitMs: number;
}

const defaultConfig: RateLimiterConfig = {
  windowMs: Number(process.env.RATE_LIMIT_WINDOW_MS ?? 180_000),
  individualLimit: Number(process.env.RATE_LIMIT_INDIVIDUAL ?? 12),
  teamLimit: Number(process.env.RATE_LIMIT_TEAM ?? 120),
  maxWaitMs: Number(process.env.RATE_LIMIT_MAX_WAIT_MS ?? 30_000),
};

export class MotionRateLimiter {
  private readonly cfg: RateLimiterConfig;
  private readonly buckets = new Map<string, KeyBucket>();

  constructor(cfg: Partial<RateLimiterConfig> = {}) {
    this.cfg = { ...defaultConfig, ...cfg };
  }

  private limitFor(tier: AccountTier): number {
    // 'unknown' uses the conservative individual budget until the client
    // upgrades us. This prevents accidental burst on a new key whose tier
    // we haven't probed yet.
    return tier === 'team' ? this.cfg.teamLimit : this.cfg.individualLimit;
  }

  private getBucket(apiKey: string): KeyBucket {
    let b = this.buckets.get(apiKey);
    if (!b) {
      b = { tier: 'unknown', hits: [], waiters: [] };
      this.buckets.set(apiKey, b);
    }
    return b;
  }

  /**
   * Update the account tier for a given key (called by motion/client once
   * we detect team vs individual). Wakes any waiters that may now fit.
   */
  setTier(apiKey: string, tier: AccountTier): void {
    const b = this.getBucket(apiKey);
    if (b.tier === tier) return;
    b.tier = tier;
    log.info('rate-limiter tier updated', {
      tier,
      // We log a stable opaque fingerprint instead of the key itself, so
      // we never leak the Motion key into logs. Short hash is fine here.
      key_fp: shortFingerprint(apiKey),
    });
    this.drain(apiKey);
  }

  /**
   * Try to acquire a slot for `apiKey`. Resolves when a slot is available
   * (immediately if room exists, or after waiting for the window to
   * advance). Rejects with RateLimitError if we wait longer than
   * maxWaitMs without a slot opening.
   */
  async acquire(apiKey: string): Promise<void> {
    const b = this.getBucket(apiKey);
    this.evict(b);
    const limit = this.limitFor(b.tier);

    if (b.hits.length < limit) {
      b.hits.push(Date.now());
      return;
    }

    const oldest = b.hits[0]!;
    const retryAfterMs = oldest + this.cfg.windowMs - Date.now();
    if (retryAfterMs <= 0) {
      // Race: window edge just moved. Try again on next tick.
      return this.acquire(apiKey);
    }

    if (retryAfterMs > this.cfg.maxWaitMs) {
      const retryAfterSec = Math.ceil(retryAfterMs / 1000);
      log.warn('rate-limit fail-fast', {
        key_fp: shortFingerprint(apiKey),
        retry_after_sec: retryAfterSec,
        tier: b.tier,
      });
      throw new RateLimitError(retryAfterSec, b.tier);
    }

    return new Promise<void>((resolve, reject) => {
      const deadline = Date.now() + this.cfg.maxWaitMs;
      const timeout = setTimeout(() => {
        // Pull self out of waiters and reject.
        const i = b.waiters.findIndex((w) => w.resolve === resolve);
        if (i >= 0) b.waiters.splice(i, 1);
        const retryAfterSec = Math.max(
          1,
          Math.ceil((b.hits[0]! + this.cfg.windowMs - Date.now()) / 1000),
        );
        reject(new RateLimitError(retryAfterSec, b.tier));
      }, this.cfg.maxWaitMs);

      b.waiters.push({ resolve, reject, deadline, timeout });
      // Wake on the next eviction window edge.
      this.scheduleDrain(apiKey, retryAfterMs);
    });
  }

  /**
   * Evict timestamps older than the window. O(n) but n is tiny (<=120).
   */
  private evict(b: KeyBucket): void {
    const cutoff = Date.now() - this.cfg.windowMs;
    let drop = 0;
    while (drop < b.hits.length && b.hits[drop]! <= cutoff) drop++;
    if (drop > 0) b.hits.splice(0, drop);
  }

  private scheduleDrain(apiKey: string, ms: number): void {
    setTimeout(() => this.drain(apiKey), Math.max(1, ms));
  }

  /**
   * Try to admit waiters now that the window has advanced.
   */
  private drain(apiKey: string): void {
    const b = this.buckets.get(apiKey);
    if (!b) return;
    this.evict(b);
    const limit = this.limitFor(b.tier);
    while (b.waiters.length > 0 && b.hits.length < limit) {
      const w = b.waiters.shift()!;
      clearTimeout(w.timeout);
      b.hits.push(Date.now());
      w.resolve();
    }
    if (b.waiters.length > 0) {
      const oldest = b.hits[0]!;
      const next = oldest + this.cfg.windowMs - Date.now();
      this.scheduleDrain(apiKey, Math.max(1, next));
    }
  }

  /**
   * Test/observability helper. Returns a snapshot — not a live view.
   */
  snapshot(apiKey: string) {
    const b = this.buckets.get(apiKey);
    if (!b) return null;
    this.evict(b);
    return {
      tier: b.tier,
      inFlight: b.hits.length,
      waiters: b.waiters.length,
      limit: this.limitFor(b.tier),
      windowMs: this.cfg.windowMs,
    };
  }
}

/**
 * Lightweight opaque fingerprint for logging — NOT a cryptographic hash.
 * Just enough to distinguish keys in logs without ever logging the key.
 */
function shortFingerprint(s: string): string {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h.toString(16).padStart(8, '0');
}

// Module-level singleton — same Motion key from any caller hits the same
// bucket. (Per-process; if we ever scale to multiple Railway replicas we'll
// need to move state to Redis. v1 is single-replica.)
export const motionRateLimiter = new MotionRateLimiter();
