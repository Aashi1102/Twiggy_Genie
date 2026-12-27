import { NextResponse } from "next/server";
import { DbNotConfiguredError } from "../db/client";

export function json(
  data: unknown,
  status = 200,
  headers: Record<string, string> = {},
): NextResponse {
  return NextResponse.json(data, {
    status,
    headers: { "cache-control": "no-store", ...headers },
  });
}

export function apiError(status: number, error: string, message: string, field?: string): NextResponse {
  return json(field ? { error, message, field } : { error, message }, status);
}

export async function readJsonObject(
  request: Request,
): Promise<{ ok: true; value: Record<string, unknown> } | { ok: false; response: NextResponse }> {
  let parsed: unknown;
  try {
    parsed = await request.json();
  } catch {
    return { ok: false, response: apiError(400, "invalid_json", "Body must be valid JSON.") };
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, response: apiError(400, "invalid_body", "Body must be a JSON object.") };
  }
  return { ok: true, value: parsed as Record<string, unknown> };
}

/** Wraps a route so DB and unknown errors return JSON instead of an HTML error page. */
export async function withApiErrors(run: () => Promise<Response>): Promise<Response> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof DbNotConfiguredError) {
      return apiError(503, "database_not_configured", "The database is not configured. Set DATABASE_URL.");
    }
    console.error(error);
    return apiError(500, "internal_error", "Something went wrong.");
  }
}
