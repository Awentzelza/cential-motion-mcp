// test/rate-limiter.test.ts
//
// Tests for the per-key sliding-window rate limiter. We use a short
// window and small limits so the test runs in real time without sleeps
// dominating the suite.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { MotionRateLimiter, RateLimitError } from '../src/motion/rate-limiter.js';

function sleep(ms: number) {
  return new Promise<void>((r) => setTimeout(r, ms));
}

describe('MotionRateLimiter', () => {
  it('admits up to the individual limit immediately', async () => {
    const rl = new MotionRateLimiter({
      windowMs: 1000,
      individualLimit: 3,
      teamLimit: 30,
      maxWaitMs: 100,
    });
    const key = 'key-a';
    await rl.acquire(key);
    await rl.acquire(key);
    await rl.acquire(key);
    const snap = rl.snapshot(key)!;
    assert.equal(snap.inFlight, 3);
    assert.equal(snap.limit, 3);
  });

  it('makes the 4th request wait and then admits it after the window advances', async () => {
    const rl = new MotionRateLimiter({
      windowMs: 200,
      individualLimit: 2,
      teamLimit: 20,
      maxWaitMs: 5000,
    });
    const key = 'key-b';
    await rl.acquire(key);
    await rl.acquire(key);

    const t0 = Date.now();
    await rl.acquire(key); // should wait ~200ms
    const waited = Date.now() - t0;
    assert.ok(
      waited >= 150,
      `expected wait around 200ms, got ${waited}ms`,
    );
    assert.ok(
      waited <= 600,
      `expected wait under 600ms, got ${waited}ms`,
    );
  });

  it('fails fast with RateLimitError when wait would exceed maxWaitMs', async () => {
    const rl = new MotionRateLimiter({
      windowMs: 5000, // long
      individualLimit: 1,
      teamLimit: 10,
      maxWaitMs: 50, // short
    });
    const key = 'key-c';
    await rl.acquire(key);
    await assert.rejects(
      () => rl.acquire(key),
      (err: unknown) => {
        assert.ok(err instanceof RateLimitError);
        // Unprobed buckets report 'unknown' tier but use the
        // conservative individual budget for limit decisions.
        const tier = (err as RateLimitError).tier;
        assert.ok(
          tier === 'individual' || tier === 'unknown',
          `tier was ${tier}`,
        );
        assert.ok((err as RateLimitError).retryAfterSec >= 1);
        return true;
      },
    );
  });

  it('isolates buckets per key — two keys do not share quota', async () => {
    const rl = new MotionRateLimiter({
      windowMs: 1000,
      individualLimit: 2,
      teamLimit: 20,
      maxWaitMs: 50,
    });
    await rl.acquire('k1');
    await rl.acquire('k1');
    // k1 is full, but k2 should still be admitted.
    await rl.acquire('k2');
    const s1 = rl.snapshot('k1')!;
    const s2 = rl.snapshot('k2')!;
    assert.equal(s1.inFlight, 2);
    assert.equal(s2.inFlight, 1);
  });

  it('uses the team limit after setTier("team")', async () => {
    const rl = new MotionRateLimiter({
      windowMs: 1000,
      individualLimit: 2,
      teamLimit: 5,
      maxWaitMs: 50,
    });
    const key = 'team-key';
    await rl.acquire(key);
    await rl.acquire(key);
    rl.setTier(key, 'team');
    // Now we should be able to fit up to 5 total.
    await rl.acquire(key);
    await rl.acquire(key);
    await rl.acquire(key);
    const snap = rl.snapshot(key)!;
    assert.equal(snap.inFlight, 5);
    assert.equal(snap.tier, 'team');
    // 6th should fail fast.
    await assert.rejects(() => rl.acquire(key), RateLimitError);
  });

  it('drains waiters in FIFO order when slots free up', async () => {
    const rl = new MotionRateLimiter({
      windowMs: 200,
      individualLimit: 1,
      teamLimit: 10,
      maxWaitMs: 5000,
    });
    const key = 'fifo';
    await rl.acquire(key);
    const order: string[] = [];

    const p1 = rl.acquire(key).then(() => order.push('p1'));
    await sleep(5);
    const p2 = rl.acquire(key).then(() => order.push('p2'));
    await sleep(5);
    const p3 = rl.acquire(key).then(() => order.push('p3'));

    await p1;
    await p2;
    await p3;
    assert.deepEqual(order, ['p1', 'p2', 'p3']);
  });
});
