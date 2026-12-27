import { apiError, json, readJsonObject, withApiErrors } from "../../../../lib/api/http";
import { EmailTakenError, signupUser } from "../../../../lib/auth/service";
import { startSession } from "../../../../lib/auth/session";
import { getDb } from "../../../../lib/db/client";
import { parseSignupBody } from "../../../../lib/validation/profile";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  return withApiErrors(async () => {
    const body = await readJsonObject(request);
    if (!body.ok) return body.response;

    const parsed = parseSignupBody(body.value);
    if (!parsed.ok) return apiError(400, parsed.error, parsed.message, parsed.field);

    let auth;
    try {
      auth = await signupUser(getDb(), parsed.value);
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
