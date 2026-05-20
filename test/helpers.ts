// test/helpers.ts
//
// Lightweight test helpers — a fake Motion HTTP layer that records calls
// and lets each test inject a per-API-key response map. We intercept at
// the global fetch level (Node 20+ has native fetch) so we don't need
// nock or msw.

type FetchInit = RequestInit & { url?: string };

export interface RecordedCall {
  method: string;
  path: string;
  apiKey: string;
  body?: unknown;
  queryString?: string;
}

export interface FakeMotionServer {
  /** Map from apiKey → ordered list of responses (or response generator). */
  responses: Map<string, Array<MotionResponse | MotionResponseFn>>;
  /** All recorded calls. */
  calls: RecordedCall[];
  /** Restore the real global fetch. */
  restore: () => void;
}

export interface MotionResponse {
  status?: number;
  body: unknown;
  headers?: Record<string, string>;
}

type MotionResponseFn = (call: RecordedCall) => MotionResponse;

/**
 * Install a fake fetch that intercepts api.usemotion.com calls.
 * Returns the fake-server handle. Calling restore() unwires it.
 */
export function installFakeMotion(base = 'https://api.usemotion.com/v1'): FakeMotionServer {
  const realFetch = globalThis.fetch;
  const calls: RecordedCall[] = [];
  const responses = new Map<string, Array<MotionResponse | MotionResponseFn>>();

  globalThis.fetch = (async (input: RequestInfo | URL, init?: FetchInit) => {
    const url = typeof input === 'string'
      ? input
      : input instanceof URL
        ? input.toString()
        : input.url;

    if (!url.startsWith(base)) {
      // Passthrough — anything that's not Motion goes to the real fetch.
      return realFetch(input as RequestInfo, init as RequestInit | undefined);
    }

    const u = new URL(url);
    const apiKey = (init?.headers && (
      (init.headers as Record<string, string>)['X-API-Key']
      ?? (init.headers as Record<string, string>)['x-api-key']
    )) || '';
    const method = (init?.method ?? 'GET').toUpperCase();
    const call: RecordedCall = {
      method,
      path: u.pathname.replace(/^\/v1/, ''),
      apiKey,
      body: init?.body ? safeJson(init.body as string) : undefined,
      queryString: u.search,
    };
    calls.push(call);

    const queue = responses.get(apiKey);
    if (!queue || queue.length === 0) {
      return jsonResponse(404, { error: 'no fake response queued', call });
    }
    const next = queue.shift()!;
    const r = typeof next === 'function' ? next(call) : next;
    return jsonResponse(r.status ?? 200, r.body, r.headers);
  }) as typeof fetch;

  return {
    responses,
    calls,
    restore: () => {
      globalThis.fetch = realFetch;
    },
  };
}

export function queue(
  fm: FakeMotionServer,
  apiKey: string,
  ...rs: Array<MotionResponse | MotionResponseFn>
): void {
  const existing = fm.responses.get(apiKey) ?? [];
  existing.push(...rs);
  fm.responses.set(apiKey, existing);
}

function jsonResponse(status: number, body: unknown, headers: Record<string, string> = {}) {
  const h = new Headers({ 'content-type': 'application/json', ...headers });
  return new Response(JSON.stringify(body), { status, headers: h });
}

function safeJson(s: string) {
  try { return JSON.parse(s); } catch { return s; }
}
