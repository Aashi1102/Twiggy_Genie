import { apiError, json, readJsonObject, withApiErrors } from "../../../../lib/api/http";
import { createEvalToken } from "../../../../lib/auth/service";
import { getDb } from "../../../../lib/db/client";
import { parseEvalTokenBody } from "../../../../lib/validation/profile";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * PLAN §5: create a fresh user for the given profile and return {"token": "..."}.
 * Validates and normalises input before any DB access.
 */
export async function POST(request: Request): Promise<Response> {
  return withApiErrors(async () => {
    const body = await readJsonObject(request);
    if (!body.ok) return body.response;

    const parsed = parseEvalTokenBody(body.value);
    if (!parsed.ok) return apiError(400, parsed.error, parsed.message, parsed.field);

    const result = await createEvalToken(getDb(), parsed.value);
    return json({ token: result.token });
  });
}
