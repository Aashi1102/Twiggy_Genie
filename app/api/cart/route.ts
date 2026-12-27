import { apiError, json, withApiErrors } from "../../../lib/api/http";
import { getAuth } from "../../../lib/auth/session";
import { getDb } from "../../../lib/db/client";
import { viewCartTool } from "../../../lib/tools";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Current cart for the logged-in user: the same envelope as the view_cart tool. */
export async function GET(): Promise<Response> {
  return withApiErrors(async () => {
    const auth = await getAuth();
    if (!auth) return apiError(401, "unauthorized", "Log in first.");
    const result = await viewCartTool(
      { db: getDb(), userId: auth.user.id, profile: auth.profile },
      {},
    );
    return json(result);
  });
}
