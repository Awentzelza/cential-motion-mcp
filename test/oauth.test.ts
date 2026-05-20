// test/oauth.test.ts
//
// OAuth flow tests using the in-memory Hono app. We don't go through a
// real Supabase — instead we mock the supabase module via a small
// shim so the test exercises the route logic end-to-end without
// network calls.

import { describe, it, before, mock } from 'node:test';
import assert from 'node:assert/strict';

// Required envs the modules check on import / first call.
process.env.PUBLIC_URL = 'https://test.example.com';
process.env.ENCRYPTION_KEY =
  '00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff';
process.env.SUPABASE_URL = 'https://fake.supabase.co';
process.env.SUPABASE_SERVICE_KEY = 'service-key-fake';

// ─── Mock Supabase module BEFORE importing anything that uses it ───────────

interface Row {
  token_hash: string;
  motion_key_encrypted: string;
  account_type: string;
  label: string | null;
  revoked_at: string | null;
  last_used_at: string | null;
}

const fakeTable = new Map<string, Row>();

const fakeClient = {
  from(_table: string) {
    return {
      insert(row: Partial<Row>) {
        fakeTable.set(row.token_hash!, {
          token_hash: row.token_hash!,
          motion_key_encrypted: row.motion_key_encrypted!,
          account_type: row.account_type ?? 'unknown',
          label: row.label ?? null,
          revoked_at: null,
          last_used_at: null,
        });
        return Promise.resolve({ data: row, error: null });
      },
      select(_cols: string) {
        return {
          eq(_col: string, val: string) {
            return {
              maybeSingle() {
                const row = fakeTable.get(val);
                if (!row) return Promise.resolve({ data: null, error: null });
                return Promise.resolve({
                  data: {
                    motion_key_encrypted: row.motion_key_encrypted,
                    account_type: row.account_type,
                    revoked_at: row.revoked_at,
                  },
                  error: null,
                });
              },
              single() {
                const row = fakeTable.get(val);
                if (!row)
                  return Promise.resolve({ data: null, error: { message: 'not found' } });
                return Promise.resolve({ data: row, error: null });
              },
            };
          },
        };
      },
      update(patch: Partial<Row>) {
        return {
          eq(_col: string, val: string) {
            const row = fakeTable.get(val);
            if (row) Object.assign(row, patch);
            return {
              select() {
                return {
                  maybeSingle() {
                    return Promise.resolve({
                      data: row ? { token_hash: row.token_hash } : null,
                      error: null,
                    });
                  },
                };
              },
              // The non-chained form used by setTokenAccountType / fire-and-forget
              then: (resolve: (v: { error: null }) => void) =>
                resolve({ error: null }),
            };
          },
        };
      },
    };
  },
};

mock.module('@supabase/supabase-js', {
  namedExports: {
    createClient: () => fakeClient,
  },
});

const { buildApp } = await import('../src/http.js');
const { initCrypto } = await import('../src/auth/crypto.js');

describe('OAuth flow', () => {
  before(async () => {
    await initCrypto();
  });

  it('GET /.well-known/oauth-authorization-server returns expected fields', async () => {
    const app = buildApp();
    const res = await app.request('/.well-known/oauth-authorization-server');
    assert.equal(res.status, 200);
    const json = await res.json() as Record<string, unknown>;
    assert.equal(json.issuer, 'https://test.example.com');
    assert.equal(
      json.authorization_endpoint,
      'https://test.example.com/oauth/authorize',
    );
    assert.equal(json.token_endpoint, 'https://test.example.com/oauth/token');
  });

  it('GET /oauth/authorize renders the form', async () => {
    const app = buildApp();
    const res = await app.request(
      '/oauth/authorize?redirect_uri=https%3A%2F%2Fclaude.ai%2Fcallback&state=abc',
    );
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.match(html, /Motion API key/);
    assert.match(html, /redirect_uri/);
  });

  it('POST /oauth/authorize → /oauth/token issues an access_token', async () => {
    const app = buildApp();

    // Step 1: submit the form
    const form = new URLSearchParams({
      motion_key: 'mk_test_abcdefghijklmnop',
      redirect_uri: 'https://claude.ai/callback',
      state: 'xyz',
    });
    const submitRes = await app.request('/oauth/authorize', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
    });
    assert.equal(submitRes.status, 302);
    const location = submitRes.headers.get('location')!;
    const url = new URL(location);
    const code = url.searchParams.get('code');
    assert.ok(code, 'no code in redirect');
    assert.equal(url.searchParams.get('state'), 'xyz');

    // Step 2: exchange code for token
    const tokenRes = await app.request('/oauth/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
      }).toString(),
    });
    assert.equal(tokenRes.status, 200);
    const tokJson = await tokenRes.json() as Record<string, string>;
    assert.equal(tokJson.token_type, 'Bearer');
    assert.ok(tokJson.access_token, 'no access_token in response');
    assert.equal(tokJson.access_token.length, 64);
  });

  it('rejects /oauth/token replay of a used code', async () => {
    const app = buildApp();

    const form = new URLSearchParams({
      motion_key: 'mk_test_replayer1234567890',
      redirect_uri: 'https://claude.ai/callback',
    });
    const submit = await app.request('/oauth/authorize', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
    });
    const code = new URL(submit.headers.get('location')!).searchParams.get('code')!;

    const first = await app.request('/oauth/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'authorization_code', code }).toString(),
    });
    assert.equal(first.status, 200);

    const replay = await app.request('/oauth/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'authorization_code', code }).toString(),
    });
    assert.equal(replay.status, 400);
    const body = await replay.json() as Record<string, string>;
    assert.equal(body.error, 'invalid_grant');
  });

  it('GET / responds 200 with an HTML landing page', async () => {
    const app = buildApp();
    const res = await app.request('/');
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.match(html, /Cential Motion MCP/);
  });

  it('GET /health responds 200 with {ok:true}', async () => {
    const app = buildApp();
    const res = await app.request('/health');
    assert.equal(res.status, 200);
    const body = await res.json() as Record<string, unknown>;
    assert.equal(body.ok, true);
  });

  it('POST /mcp without Bearer returns 401', async () => {
    const app = buildApp();
    const res = await app.request('/mcp', { method: 'POST' });
    assert.equal(res.status, 401);
  });

  it('POST /mcp with unknown Bearer returns 401', async () => {
    const app = buildApp();
    const res = await app.request('/mcp', {
      method: 'POST',
      headers: { authorization: 'Bearer not-a-real-token-aaaaaaaaaaaaaaaaaaaaaa' },
    });
    assert.equal(res.status, 401);
  });
});
