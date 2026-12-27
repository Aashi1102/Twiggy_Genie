import { apiError, json, readJsonObject, withApiErrors } from "../../../../lib/api/http";
import { getAgentModelName, hasAgentModel } from "../../../../lib/agent/model";
import { runTurn } from "../../../../lib/agent/orchestrator";
import { getDb } from "../../../../lib/db/client";
import { authenticateBearer } from "../../../../lib/mcp/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * PLAN §9: thin non-streaming wrapper around the same runTurn used by POST /api/chat.
 * Auth: eval bearer token from POST /api/eval/token. Body: { text, conversation_id? }.
 * Returns the turn result as JSON for evals (reply, tool trace, preview, order, cart, usage).
 */
export async function POST(request: Request): Promise<Response> {
  return withApiErrors(async () => {
    const db = getDb();
    const auth = await authenticateBearer(db, request.headers.get("authorization"));
    if (!auth) {
      const res = apiError(401, "unauthorized", "A valid eval bearer token is required.");
      res.headers.set("www-authenticate", "Bearer");
      return res;
    }

    const body = await readJsonObject(request);
    if (!body.ok) return body.response;

    const rawText = body.value.text ?? body.value.message;
    const text = typeof rawText === "string" ? rawText.trim() : "";
    if (!text) return apiError(400, "invalid_message", "text is required.", "text");
    if (text.length > 2000) {
      return apiError(400, "invalid_message", "text can have at most 2000 characters.", "text");
    }

    const rawConversationId = body.value.conversation_id ?? body.value.conversationId;
    const conversationId = typeof rawConversationId === "string" ? rawConversationId : undefined;

    if (!hasAgentModel()) {
      return apiError(
        503,
        "llm_not_configured",
        "Set GOOGLE_GENERATIVE_AI_API_KEY (or GROQ_API_KEY) to use Genie.",
      );
    }

    const result = await runTurn({
      db,
      userId: auth.userId,
      conversationId,
      userText: text,
    });

    return json({
      conversationId: result.conversationId,
      text: result.reply,
      toolCalls: result.trace,
      preview: result.preview,
      order: result.order,
      cart: result.cart,
      pendingStage: result.pendingStage,
      orderId: result.orderId,
      usage: result.usage,
      model: getAgentModelName(),
    });
  });
}
