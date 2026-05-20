// test/tools.test.ts
//
// Happy-path test for each of the 8 tools. We use a fake Motion HTTP
// server (test/helpers.ts) and a fresh per-test API key so the rate
// limiter state doesn't bleed between tests.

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

function freshKey() {
  return 'mk_test_' + Math.random().toString(36).slice(2, 10);
}

function ctxFor(apiKey: string): ToolContext {
  return { motion: new MotionClient(apiKey), tokenId: 'tok_' + apiKey.slice(-6) };
}

let fm: FakeMotionServer;
beforeEach(() => {
  fm = installFakeMotion();
});
afterEach(() => {
  fm.restore();
});

describe('tools — happy paths', () => {
  it('list_workspaces returns workspaces from Motion', async () => {
    const k = freshKey();
    queue(fm, k, {
      body: { workspaces: [{ id: 'ws_1', name: 'Personal', type: 'INDIVIDUAL' }] },
    });
    const tool = findTool('list_workspaces');
    const res = await tool.handler({}, ctxFor(k));
    assert.ok(!res.isError);
    const parsed = JSON.parse(res.content[0]!.text);
    assert.equal(parsed.count, 1);
    assert.equal(parsed.workspaces[0].id, 'ws_1');
  });

  it('list_projects passes workspaceId filter and returns projects', async () => {
    const k = freshKey();
    // The client probes /workspaces first for tier; queue that.
    queue(fm, k, { body: { workspaces: [{ id: 'ws_1', name: 'P', type: 'INDIVIDUAL' }] } });
    queue(fm, k, { body: { projects: [{ id: 'p1', name: 'Proj' }] } });
    const tool = findTool('list_projects');
    const res = await tool.handler({ workspaceId: 'ws_1' }, ctxFor(k));
    assert.ok(!res.isError);
    const parsed = JSON.parse(res.content[0]!.text);
    assert.equal(parsed.count, 1);
    assert.equal(parsed.projects[0].id, 'p1');
    // Verify workspaceId went on the query string.
    const projectsCall = fm.calls.find((c) => c.path === '/projects');
    assert.ok(projectsCall);
    assert.ok(projectsCall!.queryString!.includes('workspaceId=ws_1'));
  });

  it('list_tasks paginates and respects limit', async () => {
    const k = freshKey();
    queue(fm, k, { body: { workspaces: [{ id: 'ws_1', name: 'P' }] } });
    queue(fm, k,
      { body: { tasks: [{ id: 't1', name: 'T1' }, { id: 't2', name: 'T2' }], meta: { nextCursor: 'c2' } } },
      { body: { tasks: [{ id: 't3', name: 'T3' }], meta: {} } },
    );
    const tool = findTool('list_tasks');
    const res = await tool.handler({ workspaceId: 'ws_1' }, ctxFor(k));
    assert.ok(!res.isError);
    const parsed = JSON.parse(res.content[0]!.text);
    assert.equal(parsed.count, 3);
  });

  it('get_task returns one task', async () => {
    const k = freshKey();
    queue(fm, k, { body: { workspaces: [{ id: 'ws_1', name: 'P' }] } });
    queue(fm, k, { body: { id: 't1', name: 'Hello', workspace: { id: 'ws_1' } } });
    const tool = findTool('get_task');
    const res = await tool.handler({ taskId: 't1' }, ctxFor(k));
    assert.ok(!res.isError);
    const parsed = JSON.parse(res.content[0]!.text);
    assert.equal(parsed.id, 't1');
  });

  it('create_task POSTs the body', async () => {
    const k = freshKey();
    queue(fm, k, { body: { workspaces: [{ id: 'ws_1' }] } });
    queue(fm, k, {
      body: { id: 'tNew', name: 'New', workspace: { id: 'ws_1' } },
    });
    const tool = findTool('create_task');
    const res = await tool.handler(
      { name: 'New', workspaceId: 'ws_1', priority: 'HIGH' },
      ctxFor(k),
    );
    assert.ok(!res.isError);
    const created = JSON.parse(res.content[0]!.text);
    assert.equal(created.id, 'tNew');
    const postCall = fm.calls.find((c) => c.method === 'POST' && c.path === '/tasks');
    assert.ok(postCall);
    assert.equal((postCall!.body as { name: string }).name, 'New');
    assert.equal((postCall!.body as { priority: string }).priority, 'HIGH');
  });

  it('update_task hydrates name+workspaceId from the existing task', async () => {
    const k = freshKey();
    queue(fm, k, { body: { workspaces: [{ id: 'ws_1' }] } });
    // First the GET inside updateTask
    queue(fm, k, { body: { id: 't1', name: 'Existing', workspace: { id: 'ws_1' } } });
    // Then the PATCH
    queue(fm, k, { body: { id: 't1', name: 'Existing', description: 'NEW DESC' } });
    const tool = findTool('update_task');
    const res = await tool.handler(
      { taskId: 't1', description: 'NEW DESC' },
      ctxFor(k),
    );
    assert.ok(!res.isError);
    const patchCall = fm.calls.find((c) => c.method === 'PATCH');
    assert.ok(patchCall);
    const body = patchCall!.body as Record<string, unknown>;
    assert.equal(body.name, 'Existing');
    assert.equal(body.workspaceId, 'ws_1');
    assert.equal(body.description, 'NEW DESC');
  });

  it('complete_task finds the resolved status and PATCHes to it', async () => {
    const k = freshKey();
    queue(fm, k, { body: { workspaces: [{ id: 'ws_1' }] } });
    // get_task inside completeTask
    queue(fm, k, {
      body: {
        id: 't1',
        name: 'Foo',
        workspace: {
          id: 'ws_1',
          statuses: [
            { name: 'Todo' },
            { name: 'Completed', isResolvedStatus: true },
          ],
        },
      },
    });
    // getTask inside updateTask (because update needs name+workspaceId)
    queue(fm, k, {
      body: {
        id: 't1',
        name: 'Foo',
        workspace: { id: 'ws_1' },
      },
    });
    // PATCH itself
    queue(fm, k, { body: { id: 't1', name: 'Foo' } });
    const tool = findTool('complete_task');
    const res = await tool.handler({ taskId: 't1' }, ctxFor(k));
    assert.ok(!res.isError);
    const parsed = JSON.parse(res.content[0]!.text);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.status, 'Completed');
    const patch = fm.calls.find((c) => c.method === 'PATCH');
    assert.ok(patch);
    assert.equal((patch!.body as { status: string }).status, 'Completed');
  });

  it('get_my_schedule passes the date window', async () => {
    const k = freshKey();
    queue(fm, k, { body: { workspaces: [{ id: 'ws_1' }] } });
    queue(fm, k, { body: { schedules: [{ id: 's1' }, { id: 's2' }] } });
    const tool = findTool('get_my_schedule');
    const res = await tool.handler(
      { startDate: '2026-05-19', endDate: '2026-05-20' },
      ctxFor(k),
    );
    assert.ok(!res.isError);
    const parsed = JSON.parse(res.content[0]!.text);
    assert.equal(parsed.count, 2);
    const sched = fm.calls.find((c) => c.path === '/schedules');
    assert.ok(sched);
    assert.ok(sched!.queryString!.includes('startDate=2026-05-19'));
    assert.ok(sched!.queryString!.includes('endDate=2026-05-20'));
  });

  it('rejects invalid input with a descriptive error', async () => {
    const tool = findTool('create_task');
    const res = await tool.handler({}, ctxFor(freshKey()));
    assert.ok(res.isError);
    assert.match(res.content[0]!.text, /Invalid input/i);
  });
});
