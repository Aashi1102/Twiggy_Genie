import { apiError } from "../../../../../lib/api/http";
import { getAuth } from "../../../../../lib/auth/session";
import { getDb } from "../../../../../lib/db/client";
import { buildOrderEventStream } from "../../../../../lib/order-stream";
import { trackOrderTool } from "../../../../../lib/tools";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * PLAN §5: GET /api/orders/:id/stream — SSE for live tracking.
 * The session cookie identifies the user. The stream closes after 55 s or when
 * the order is DELIVERED or CANCELLED; EventSource reconnects on its own.
 */
export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id } = await context.params;
  const auth = await getAuth();
  if (!auth) return apiError(401, "unauthorized", "Log in first.");

  const ctx = { db: getDb(), userId: auth.user.id, profile: auth.profile };
  const first = await trackOrderTool(ctx, { order_id: id });
  if (!first.ok) {
    if (first.code === "order_not_found") {
      return apiError(404, "order_not_found", first.message);
    }
    return apiError(400, first.code, first.message);
  }

  const stream = buildOrderEventStream({
    initial: first,
    loadOrder: () => trackOrderTool(ctx, { order_id: id }),
    signal: request.signal,
  });

  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    },
  });
}
