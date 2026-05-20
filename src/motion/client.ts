// src/motion/client.ts
//
// Motion API client. One instance per request — never share between
// users, because the API key is the per-user secret and the rate-limit
// bucket is keyed on it.
//
// IMPORTANT INVARIANTS
//   1. The client NEVER falls back to a service-account key. If a caller
//      doesn't have a Motion key, the request fails with a clear error.
//   2. Response bodies are NEVER logged. Errors include the HTTP status
//      and a short reason string but not the response payload, because
//      Motion error responses can contain user content.
//   3. Every outbound call goes through motionRateLimiter.acquire() first.
//
// TEAM DETECTION
//   Motion doesn't expose a tier flag on /users/me. We detect a team
//   account by inspecting /workspaces — a workspace with `type === 'TEAM'`
//   or a non-null `teamId` indicates the key belongs to a team account,
//   which raises the rate-limit budget from 12→120 per 3 min.
//   On the very first call for a key we eagerly probe /workspaces and
//   call motionRateLimiter.setTier() so subsequent calls use the higher
//   budget. The probe itself counts against the budget — fine, the
//   conservative 12/3min budget is what we'd use anyway.

import { motionRateLimiter, RateLimitError } from './rate-limiter.js';
import type {
  AccountTier,
} from './rate-limiter.js';
import { log, safeErrorMessage } from '../log.js';
import type {
  MotionTask,
  MotionProject,
  MotionWorkspace,
  MotionUser,
  MotionStatus,
  MotionScheduleEntry,
} from './types.js';

const MOTION_BASE =
  process.env.MOTION_BASE_URL ?? 'https://api.usemotion.com/v1';

export class MotionApiError extends Error {
  public readonly status: number;
  public readonly endpoint: string;
  constructor(endpoint: string, status: number, shortReason: string) {
    super(`Motion ${endpoint} → ${status}: ${shortReason}`);
    this.name = 'MotionApiError';
    this.status = status;
    this.endpoint = endpoint;
  }
}

export { RateLimitError };

export class MotionClient {
  private readonly apiKey: string;
  // Cache the user's probed tier so we don't re-probe on every call within
  // the lifetime of one MotionClient. The rate limiter has its own
  // process-level cache too.
  private tierProbed = false;

  constructor(apiKey: string) {
    if (!apiKey) {
      throw new Error('MotionClient requires an apiKey');
    }
    this.apiKey = apiKey;
  }

  // ─── Low-level fetch ──────────────────────────────────────────────────────

  private async fetch<T>(
    path: string,
    init: RequestInit & { query?: Record<string, string | number | undefined> } = {},
  ): Promise<T> {
    await motionRateLimiter.acquire(this.apiKey);

    const url = new URL(MOTION_BASE + path);
    if (init.query) {
      for (const [k, v] of Object.entries(init.query)) {
        if (v === undefined || v === null || v === '') continue;
        url.searchParams.set(k, String(v));
      }
    }

    const started = Date.now();
    let res: Response;
    try {
      res = await fetch(url, {
        method: init.method ?? 'GET',
        headers: {
          'X-API-Key': this.apiKey,
          'Content-Type': 'application/json',
          Accept: 'application/json',
          ...(init.headers ?? {}),
        },
        body: init.body,
      });
    } catch (err) {
      // Network / DNS / abort. Don't log the URL with query string in
      // case it contains sensitive filters; log only the path.
      log.error('motion fetch failed', {
        path,
        method: init.method ?? 'GET',
        reason: safeErrorMessage(err, 120),
      });
      throw new MotionApiError(path, 0, safeErrorMessage(err, 120));
    }

    const latency = Date.now() - started;
    log.info('motion call', {
      path,
      method: init.method ?? 'GET',
      status: res.status,
      latency_ms: latency,
    });

    if (!res.ok) {
      // Motion's error body sometimes echoes the request. We read it so
      // we can include a short reason in the error, but we deliberately
      // truncate aggressively before logging or surfacing.
      let reason = `HTTP ${res.status}`;
      try {
        const text = await res.text();
        // Keep up to 120 chars — enough to debug a 400 "invalid status"
        // without leaking a full payload.
        reason = text.length > 0 ? safeErrorMessage(text, 120) : reason;
      } catch {
        /* ignore */
      }

      // Motion rate-limit response (in case server-side limiter beats ours)
      if (res.status === 429) {
        const ra = Number(res.headers.get('retry-after') ?? 30);
        throw new RateLimitError(ra || 30, 'unknown');
      }

      throw new MotionApiError(path, res.status, reason);
    }

    return (await res.json()) as T;
  }

  // ─── Tier probing ─────────────────────────────────────────────────────────

  private inferTierFromWorkspaces(
    workspaces: MotionWorkspace[],
  ): AccountTier {
    const isTeam = workspaces.some(
      (w) =>
        (w.type ?? '').toUpperCase() === 'TEAM' ||
        (typeof w.teamId === 'string' && w.teamId.length > 0),
    );
    return isTeam ? 'team' : 'individual';
  }

  private async probeTierIfNeeded(
    workspaces?: MotionWorkspace[],
  ): Promise<void> {
    if (this.tierProbed) return;
    const list = workspaces ?? (await this.listWorkspacesRaw());
    const tier = this.inferTierFromWorkspaces(list);
    motionRateLimiter.setTier(this.apiKey, tier);
    this.tierProbed = true;
  }

  // ─── Resources ────────────────────────────────────────────────────────────

  async getMe(): Promise<MotionUser> {
    return this.fetch<MotionUser>('/users/me');
  }

  private async listWorkspacesRaw(): Promise<MotionWorkspace[]> {
    const data = await this.fetch<{ workspaces?: MotionWorkspace[] } | MotionWorkspace[]>(
      '/workspaces',
    );
    if (Array.isArray(data)) return data;
    return data.workspaces ?? [];
  }

  async listWorkspaces(): Promise<MotionWorkspace[]> {
    const list = await this.listWorkspacesRaw();
    await this.probeTierIfNeeded(list);
    return list;
  }

  async listProjects(workspaceId?: string): Promise<MotionProject[]> {
    await this.probeTierIfNeeded();
    const data = await this.fetch<{ projects?: MotionProject[] } | MotionProject[]>(
      '/projects',
      { query: workspaceId ? { workspaceId } : {} },
    );
    if (Array.isArray(data)) return data;
    return data.projects ?? [];
  }

  /**
   * Paginated task listing. Walks `nextCursor` until either exhaustion or
   * `limit` items are collected.
   */
  async listTasks(opts: {
    workspaceId?: string;
    projectId?: string;
    assigneeId?: string;
    status?: string;
    dueDateBefore?: string;
    dueDateAfter?: string;
    limit?: number;
  } = {}): Promise<MotionTask[]> {
    await this.probeTierIfNeeded();

    const limit = Math.max(1, Math.min(opts.limit ?? 50, 250));
    const collected: MotionTask[] = [];
    let cursor: string | undefined;

    while (collected.length < limit) {
      const query: Record<string, string | number | undefined> = {
        workspaceId: opts.workspaceId,
        projectId: opts.projectId,
        assigneeId: opts.assigneeId,
        status: opts.status,
        dueDateBefore: opts.dueDateBefore,
        dueDateAfter: opts.dueDateAfter,
        cursor,
      };

      const data = await this.fetch<{
        tasks?: MotionTask[];
        meta?: { nextCursor?: string };
        nextCursor?: string;
      }>('/tasks', { query });

      const page = data.tasks ?? [];
      for (const t of page) {
        if (collected.length >= limit) break;
        collected.push(t);
      }

      cursor = data.meta?.nextCursor ?? data.nextCursor;
      if (!cursor || page.length === 0) break;
    }

    return collected;
  }

  async getTask(taskId: string): Promise<MotionTask> {
    await this.probeTierIfNeeded();
    return this.fetch<MotionTask>(`/tasks/${encodeURIComponent(taskId)}`);
  }

  async createTask(input: {
    name: string;
    workspaceId: string;
    description?: string;
    dueDate?: string;
    priority?: 'ASAP' | 'HIGH' | 'MEDIUM' | 'LOW';
    projectId?: string;
    assigneeId?: string;
    duration?: number | 'NONE' | 'REMINDER';
    labels?: string[];
    autoScheduled?: { startDate?: string; deadlineType?: 'HARD' | 'SOFT' | 'NONE' };
  }): Promise<MotionTask> {
    await this.probeTierIfNeeded();
    return this.fetch<MotionTask>('/tasks', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  async updateTask(
    taskId: string,
    updates: Record<string, unknown>,
  ): Promise<MotionTask> {
    await this.probeTierIfNeeded();

    // Motion's PATCH /tasks/{id} requires `name` and `workspaceId` even
    // when you're only changing other fields. If the caller didn't pass
    // them, fetch the current task to echo those back. This mirrors the
    // documented quirk we hit in andre-context (and verified in prod).
    const needsContext =
      !('name' in updates) || !('workspaceId' in updates);

    let context: { name?: string; workspaceId?: string } = {};
    if (needsContext) {
      const current = await this.getTask(taskId);
      context = {
        name: current.name,
        workspaceId: current.workspace?.id,
      };
    }

    const body = { ...context, ...updates };
    return this.fetch<MotionTask>(`/tasks/${encodeURIComponent(taskId)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });
  }

  /**
   * Mark a task complete. Motion's PATCH doesn't accept a `completed`
   * boolean — you set the workspace's resolved status. We discover the
   * resolved status dynamically (preferring `isResolvedStatus: true`,
   * falling back to common names) the same way andre-context does.
   */
  async completeTask(taskId: string): Promise<{ ok: true; status: string }> {
    await this.probeTierIfNeeded();
    const task = await this.getTask(taskId);
    const workspaceId = task.workspace?.id;
    if (!workspaceId) {
      throw new MotionApiError(
        `/tasks/${taskId}`,
        0,
        'task has no workspace id',
      );
    }

    let statuses: MotionStatus[] | undefined = task.workspace?.statuses;
    if (!statuses || statuses.length === 0) {
      const fetched = await this.fetch<{ statuses?: MotionStatus[] } | MotionStatus[]>(
        '/statuses',
        { query: { workspaceId } },
      );
      statuses = Array.isArray(fetched) ? fetched : fetched.statuses ?? [];
    }

    const resolved =
      statuses.find((s) => s.isResolvedStatus) ??
      statuses.find((s) =>
        /^(completed|done|closed)$/i.test(s.name ?? ''),
      ) ??
      null;

    if (!resolved) {
      throw new MotionApiError(
        `/tasks/${taskId}`,
        0,
        `no resolved status found in workspace ${workspaceId}`,
      );
    }

    await this.updateTask(taskId, {
      name: task.name,
      workspaceId,
      status: resolved.name,
    });

    return { ok: true, status: resolved.name };
  }

  /**
   * Fetch the user's AI-scheduled calendar view. Motion's /schedules
   * endpoint returns the calendar items planned by the auto-scheduler
   * for a given user + date range.
   *
   * The exact response shape varies between accounts/versions; we
   * surface the raw items to the model unchanged.
   */
  async getMySchedule(opts: {
    startDate: string;
    endDate: string;
    timezone?: string;
  }): Promise<MotionScheduleEntry[]> {
    await this.probeTierIfNeeded();
    const data = await this.fetch<
      { schedules?: MotionScheduleEntry[] } | MotionScheduleEntry[]
    >('/schedules', {
      query: {
        startDate: opts.startDate,
        endDate: opts.endDate,
        timezone: opts.timezone,
      },
    });
    if (Array.isArray(data)) return data;
    return data.schedules ?? [];
  }
}
