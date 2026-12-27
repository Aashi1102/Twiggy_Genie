import { apiError, json, readJsonObject, withApiErrors } from "../../../../lib/api/http";
import { createEvalToken } from "../../../../lib/auth/service";
import { getDb } from "../../../../lib/db/client";
import { clientIp, EVAL_TOKEN_LIMITS, takeRateLimit } from "../../../../lib/rate-limit";
import { parseEvalTokenBody } from "../../../../lib/validation/profile";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * PLAN §5: create a fresh user for the given profile and return {"token": "..."}.
 * Validates and normalises input before any DB access. This route is public and
 * makes a user on every call, so a valid request is rate-limited by client IP in
 * Postgres (shared across serverless instances).
 */
export async function POST(request: Request): Promise<Response> {
  return withApiErrors(async () => {
    const body = await readJsonObject(request);
    if (!body.ok) return body.response;

    const parsed = parseEvalTokenBody(body.value);
    if (!parsed.ok) return apiError(400, parsed.error, parsed.message, parsed.field);

    const db = getDb();
    const ip = clientIp(request);

    for (const [index, window] of EVAL_TOKEN_LIMITS.entries()) {
      const result = await takeRateLimit(
        db,
        `eval-token:${ip}:${index}`,
        window.limit,
        window.windowSeconds,
      );
      if (!result.allowed) {
        return json(
          {
            error: "rate_limited",
            message: `Too many token requests. Try again in ${result.retryAfterSeconds} seconds.`,
          },
          429,
          {
            "retry-after": String(result.retryAfterSeconds),
            "x-ratelimit-limit": String(result.limit),
            "x-ratelimit-remaining": "0",
          },
        );
      }
    }

    const result = await createEvalToken(db, parsed.value);
    return json({ token: result.token });
  });
}
