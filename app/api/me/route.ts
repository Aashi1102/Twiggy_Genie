import { apiError, json, readJsonObject, withApiErrors } from "../../../lib/api/http";
import { updateProfileForUser } from "../../../lib/auth/service";
import { getAuth } from "../../../lib/auth/session";
import { getDb } from "../../../lib/db/client";
import { parseProfilePatch } from "../../../lib/validation/profile";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  return withApiErrors(async () => {
    const auth = await getAuth();
    if (!auth) return apiError(401, "unauthorized", "Log in first.");
    return json(auth);
  });
}

export async function PATCH(request: Request): Promise<Response> {
  return withApiErrors(async () => {
    const auth = await getAuth();
    if (!auth) return apiError(401, "unauthorized", "Log in first.");

    const body = await readJsonObject(request);
    if (!body.ok) return body.response;

    const parsed = parseProfilePatch(body.value);
    if (!parsed.ok) return apiError(400, parsed.error, parsed.message, parsed.field);

    // The user id comes from the session, never from the body.
    const updated = await updateProfileForUser(getDb(), auth.user.id, parsed.value);
    if (!updated) return apiError(401, "unauthorized", "Log in first.");
    return json(updated);
  });
}
