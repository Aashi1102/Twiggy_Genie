import { apiError, json, readJsonObject, withApiErrors } from "../../../../lib/api/http";
import { loginUser } from "../../../../lib/auth/service";
import { startSession } from "../../../../lib/auth/session";
import { getDb } from "../../../../lib/db/client";
import { clientIp, LOGIN_LIMITS, takeRateLimit } from "../../../../lib/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  return withApiErrors(async () => {
    const body = await readJsonObject(request);
    if (!body.ok) return body.response;

    const { email, password } = body.value;
    if (typeof email !== "string" || typeof password !== "string" || !email.trim() || !password) {
      return apiError(400, "invalid_credentials", "Email and password are required.");
    }

    const db = getDb();
    const ip = clientIp(request);

    for (const [index, window] of LOGIN_LIMITS.entries()) {
      const limit = await takeRateLimit(db, `auth-login:${ip}:${index}`, window.limit, window.windowSeconds);
      if (!limit.allowed) {
        return json(
          {
            error: "rate_limited",
            message: `Too many login attempts. Try again in ${limit.retryAfterSeconds} seconds.`,
          },
          429,
          { "retry-after": String(limit.retryAfterSeconds) },
        );
      }
    }

    const auth = await loginUser(db, email, password);
    if (!auth) {
      return apiError(401, "invalid_credentials", "Email or password is incorrect.");
    }

    await startSession(auth.user.id);
    return json(auth);
  });
}
