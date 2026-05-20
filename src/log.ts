// src/log.ts
//
// Safe structured logger.
//
// CRITICAL: This logger MUST NEVER log Motion API response bodies, request
// bodies, or any field that could contain user content. The only fields
// permitted in log records are:
//   - tool name
//   - HTTP method / endpoint path (no query string)
//   - HTTP status code
//   - latency in ms
//   - error class / short message (never error body)
//   - account_type ('individual' | 'team' | 'unknown')
//   - opaque token id (NEVER the bearer token itself, NEVER the Motion key)
//
// If you find yourself wanting to log "the response" or "the request body",
// stop. Log only the metadata fields above and let the operator reproduce
// from their own Motion account.

type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const LEVELS: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

const currentLevel: LogLevel =
  (process.env.LOG_LEVEL as LogLevel | undefined) ?? 'info';

const threshold = LEVELS[currentLevel] ?? LEVELS.info;

function emit(level: LogLevel, msg: string, fields?: Record<string, unknown>) {
  if (LEVELS[level] < threshold) return;
  const record = {
    ts: new Date().toISOString(),
    level,
    msg,
    ...(fields ?? {}),
  };
  // eslint-disable-next-line no-console
  console.log(JSON.stringify(record));
}

export const log = {
  debug: (msg: string, fields?: Record<string, unknown>) =>
    emit('debug', msg, fields),
  info: (msg: string, fields?: Record<string, unknown>) =>
    emit('info', msg, fields),
  warn: (msg: string, fields?: Record<string, unknown>) =>
    emit('warn', msg, fields),
  error: (msg: string, fields?: Record<string, unknown>) =>
    emit('error', msg, fields),
};

// Helper to safely truncate an error message to prevent body-content leakage.
// Use this whenever an upstream error string might contain a payload echo.
export function safeErrorMessage(err: unknown, maxLen = 200): string {
  if (err instanceof Error) {
    return err.message.length > maxLen
      ? err.message.slice(0, maxLen) + '…[truncated]'
      : err.message;
  }
  if (typeof err === 'string') {
    return err.length > maxLen ? err.slice(0, maxLen) + '…[truncated]' : err;
  }
  return 'unknown error';
}
