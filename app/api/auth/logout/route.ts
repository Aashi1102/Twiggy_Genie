import { json, withApiErrors } from "../../../../lib/api/http";
import { endSession } from "../../../../lib/auth/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(): Promise<Response> {
  return withApiErrors(async () => {
    await endSession();
    return json({ ok: true });
  });
}
