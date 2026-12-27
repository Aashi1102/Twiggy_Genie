import { sql } from "drizzle-orm";
import type { Db } from "./db/client";

/**
 * Fixed-window rate limit kept in Postgres, so it works across serverless
 * instances. Each bucket is a key such as `eval-token:<ip>:0`.
 */
export type RateLimitResult = {
  allowed: boolean;
  limit: number;
  remaining: number;
  retryAfterSeconds: number;
};

/**
 * Client address from the proxy headers Vercel sets. `x-real-ip` is set by the
 * proxy and cannot be set by the client, so it wins. A list in `x-forwarded-for`
 * is read from the right, where the nearest trusted proxy appends the real IP.
 */
export function clientIp(request: Request): string {
  const realIp = request.headers.get("x-real-ip")?.trim();
  if (realIp) return realIp;
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    const parts = forwarded.split(",").map((part) => part.trim()).filter(Boolean);
    const last = parts[parts.length - 1];
    if (last) return last;
  }
  return "unknown";
}

export async function takeRateLimit(
  db: Db,
  bucket: string,
  limit: number,
  windowSeconds: number,
): Promise<RateLimitResult> {
  const result = await db.execute(sql`
    insert into rate_limits (bucket, window_start, count)
    values (${bucket}, now(), 1)
    on conflict (bucket) do update set
      count = case
        when rate_limits.window_start <= now() - make_interval(secs => ${windowSeconds})
        then 1 else rate_limits.count + 1 end,
      window_start = case
        when rate_limits.window_start <= now() - make_interval(secs => ${windowSeconds})
        then now() else rate_limits.window_start end
    returning count, window_start
  `);

  const row = result.rows[0] as { count: number | string; window_start: string | Date } | undefined;
  if (!row) {
    // Should not happen; allow the request rather than break the route.
    return { allowed: true, limit, remaining: limit - 1, retryAfterSeconds: 0 };
  }

  const count = Number(row.count);
  const windowStart = new Date(row.window_start).getTime();
  const resetAt = windowStart + windowSeconds * 1000;
  const retryAfterSeconds = Math.max(1, Math.ceil((resetAt - Date.now()) / 1000));

  return {
    allowed: count <= limit,
    limit,
    remaining: Math.max(0, limit - count),
    retryAfterSeconds: count <= limit ? 0 : retryAfterSeconds,
  };
}

/**
 * Limits for `POST /api/eval/token`, per client IP. The route creates a new user
 * on every call, so keep both windows small.
 */
export const EVAL_TOKEN_LIMITS = [
  { limit: 10, windowSeconds: 60 },
  { limit: 60, windowSeconds: 60 * 60 },
] as const;

/**
 * Limits for `POST /api/auth/signup`, per client IP. Each call hashes a password
 * with bcrypt and writes a user, so keep both windows small.
 */
export const SIGNUP_LIMITS = [
  { limit: 5, windowSeconds: 60 },
  { limit: 20, windowSeconds: 60 * 60 },
] as const;

/**
 * Limits for `POST /api/auth/login`, per client IP, to slow password guessing.
 */
export const LOGIN_LIMITS = [
  { limit: 10, windowSeconds: 60 },
  { limit: 50, windowSeconds: 60 * 60 },
] as const;
