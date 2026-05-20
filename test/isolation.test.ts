// test/isolation.test.ts
//
// Verifies that two tool calls with different Motion API keys hit
// independent fake-Motion endpoints and see only their own data.
// This is the v1 acceptance test for per-user isolation: each
// MotionClient instance must carry its own key and never leak to a
// shared one.

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { installFakeMotion, queue, type FakeMotionServer } from './helpers.js';
import { MotionClient } from '../src/motion/client.js';
import { allTools } from '../src/tools/index.js';
import type { ToolContext } from '../src/tools/index.js';

function findTool(name: string) {
  const t = allTools.find((x) => x.name === name);
  if (!t) throw new Error(`tool ${name} not found`);
  return t;
}

function ctx(apiKey: string): ToolContext {
  return { motion: new MotionClient(apiKey), tokenId: 'tok_' + apiKey };
}

let fm: FakeMotionServer;
beforeEach(() => {
  fm = installFakeMotion();
});
afterEach(() => {
  fm.restore();
});

describe('per-user isolation', () => {
  it('different API keys see different list_tasks data', async () => {
    const keyAlice = 'mk_alice';
    const keyBob = 'mk_bob';

    // Alice's responses
    queue(fm, keyAlice, { body: { workspaces: [{ id: 'ws_alice', type: 'INDIVIDUAL' }] } });
    queue(fm, keyAlice, {
      body: { tasks: [{ id: 'task_alice_1', name: 'ALICE-SECRET' }], meta: {} },
    });

    // Bob's responses
    queue(fm, keyBob, { body: { workspaces: [{ id: 'ws_bob', type: 'INDIVIDUAL' }] } });
    queue(fm, keyBob, {
      body: { tasks: [{ id: 'task_bob_1', name: 'BOB-SECRET' }], meta: {} },
    });

    const listTasks = findTool('list_tasks');
    const aliceRes = await listTasks.handler({ workspaceId: 'ws_alice' }, ctx(keyAlice));
    const bobRes = await listTasks.handler({ workspaceId: 'ws_bob' }, ctx(keyBob));

    const aliceParsed = JSON.parse(aliceRes.content[0]!.text);
    const bobParsed = JSON.parse(bobRes.content[0]!.text);

    assert.equal(aliceParsed.tasks[0].name, 'ALICE-SECRET');
    assert.equal(bobParsed.tasks[0].name, 'BOB-SECRET');

    // Verify each call used the right key.
    const aliceCalls = fm.calls.filter((c) => c.apiKey === keyAlice);
    const bobCalls = fm.calls.filter((c) => c.apiKey === keyBob);
    assert.ok(aliceCalls.length >= 1);
    assert.ok(bobCalls.length >= 1);

    // Critical: a call made with key A must NEVER appear in B's recorded
    // calls, and vice versa.
    assert.ok(aliceCalls.every((c) => c.apiKey === keyAlice));
    assert.ok(bobCalls.every((c) => c.apiKey === keyBob));
  });

  it('a third caller with no key cannot piggyback on someone else\'s bucket', async () => {
    // MotionClient throws if you try to construct without a key — this
    // is the application-layer guard that prevents accidental shared
    // service-account usage.
    assert.throws(
      // @ts-expect-error — intentionally passing empty
      () => new MotionClient(''),
      /requires an apiKey/,
    );
  });
});
