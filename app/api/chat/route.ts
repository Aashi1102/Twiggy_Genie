import { apiError, json, readJsonObject, withApiErrors } from "../../../lib/api/http";
import { hasAgentModel } from "../../../lib/agent/model";
import { runTurn } from "../../../lib/agent/orchestrator";
import { loadChatState } from "../../../lib/agent/store";
import { getAuth } from "../../../lib/auth/session";
import { getDb } from "../../../lib/db/client";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Latest conversation and messages for the logged-in user (used by the chat page on load). */
export async function GET(): Promise<Response> {
  return withApiErrors(async () => {
    const auth = await getAuth();
    if (!auth) return apiError(401, "unauthorized", "Log in first.");
    const state = await loadChatState(getDb(), auth.user.id);
    return json({ configured: hasAgentModel(), ...state });
  });
}

/**
 * Streaming Genie chat (PLAN §8). Body: { message, conversationId? }.
 * The response is newline-delimited JSON events (text deltas, tool trace chips,
 * cart updates, preview card, order card, done). Auth comes from the session cookie.
 */
export async function POST(request: Request): Promise<Response> {
  return withApiErrors(async () => {
    const auth = await getAuth();
    if (!auth) return apiError(401, "unauthorized", "Log in first.");

    const body = await readJsonObject(request);
    if (!body.ok) return body.response;

    const rawMessage = body.value.message ?? body.value.text;
    const message = typeof rawMessage === "string" ? rawMessage.trim() : "";
    if (!message) return apiError(400, "invalid_message", "message is required.", "message");
    if (message.length > 2000) {
      return apiError(400, "invalid_message", "message can have at most 2000 characters.", "message");
    }

    const rawConversationId = body.value.conversationId;
    const conversationId = typeof rawConversationId === "string" ? rawConversationId : undefined;

    if (!hasAgentModel()) {
      return apiError(
        503,
        "llm_not_configured",
        "Set GOOGLE_GENERATIVE_AI_API_KEY (or GROQ_API_KEY) to use Genie.",
      );
    }

    const db = getDb();
    const userId = auth.user.id;
    const encoder = new TextEncoder();

    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        let closed = false;
        const send = (event: unknown): void => {
          if (closed) return;
          try {
            controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
          } catch {
            closed = true;
          }
        };
        try {
          await runTurn({ db, userId, conversationId, userText: message, onEvent: send });
        } catch (error) {
          console.error("Chat turn failed:", error);
          send({ type: "error", message: "Something went wrong. Please try again." });
        } finally {
          closed = true;
          try {
            controller.close();
          } catch {
            // already closed
          }
        }
      },
    });

    return new Response(stream, {
      status: 200,
      headers: {
        "content-type": "application/x-ndjson; charset=utf-8",
        "cache-control": "no-cache, no-transform",
        "x-accel-buffering": "no",
      },
    });
  });
}
