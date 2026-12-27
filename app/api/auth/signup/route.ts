import { apiError, json, readJsonObject, withApiErrors } from "../../../../lib/api/http";
import { EmailTakenError, signupUser } from "../../../../lib/auth/service";
import { startSession } from "../../../../lib/auth/session";
import { getDb } from "../../../../lib/db/client";
import { clientIp, SIGNUP_LIMITS, takeRateLimit } from "../../../../lib/rate-limit";
import { parseSignupBody } from "../../../../lib/validation/profile";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  return withApiErrors(async () => {
    const body = await readJsonObject(request);
    if (!body.ok) return body.response;

    const parsed = parseSignupBody(body.value);
    if (!parsed.ok) return apiError(400, parsed.error, parsed.message, parsed.field);

    const db = getDb();
    const ip = clientIp(request);

    for (const [index, window] of SIGNUP_LIMITS.entries()) {
      const limit = await takeRateLimit(db, `auth-signup:${ip}:${index}`, window.limit, window.windowSeconds);
      if (!limit.allowed) {
        return json(
          {
            error: "rate_limited",
            message: `Too many signup attempts. Try again in ${limit.retryAfterSeconds} seconds.`,
          },
          429,
          { "retry-after": String(limit.retryAfterSeconds) },
        );
      }
    }

    let auth;
    try {
      auth = await signupUser(db, parsed.value);
    } catch (error) {
      if (error instanceof EmailTakenError) {
        return apiError(409, "email_taken", "An account with this email already exists.", "email");
      }
      throw error;
    }

    await startSession(auth.user.id);
    return json(auth, 201);
  });
}
