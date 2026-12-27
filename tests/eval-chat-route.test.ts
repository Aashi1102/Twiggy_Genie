import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { generateToken, hashToken } from "../lib/auth/tokens";
import type { Db } from "../lib/db/client";
import { apiTokens } from "../lib/db/schema";
import { createTestDb, makeUser, type TestDb } from "./helpers/test-db";

const { runTurnMock, modelState } = vi.hoisted(() => ({
  runTurnMock: vi.fn(),
  modelState: { configured: true },
}));

vi.mock("../lib/agent/orchestrator", () => ({
  runTurn: (...args: unknown[]) => runTurnMock(...args),
}));

vi.mock("../lib/agent/model", () => ({
  hasAgentModel: () => modelState.configured,
  getAgentModelName: () => "gemini-2.5-flash",
}));

import { POST } from "../app/api/eval/chat/route";

const globalForDb = globalThis as unknown as { __twiggyDb?: Db };

function request(token: string | null, body: unknown): Request {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (token) headers.authorization = `Bearer ${token}`;
  return new Request("http://localhost:3000/api/eval/chat", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

describe("POST /api/eval/chat", () => {
  let testDb: TestDb;
  let db: Db;
  let token: string;
  let userId: string;

  beforeAll(async () => {
    testDb = await createTestDb();
    db = testDb.db;
  }, 60_000);

  afterAll(async () => {
    delete globalForDb.__twiggyDb;
    await testDb.close();
  });

  beforeEach(async () => {
    delete globalForDb.__twiggyDb;
    await testDb.reset();
    const user = await makeUser(db, { diet: "veg", allergens: [], addressLine: "41 Eval Lane" });
    userId = user.userId;
    token = generateToken();
    await db.insert(apiTokens).values({
      userId,
      tokenHash: hashToken(token),
      label: "eval-test",
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    });
    globalForDb.__twiggyDb = db;
    runTurnMock.mockReset();
    modelState.configured = true;
  });

  it("returns 401 with WWW-Authenticate when the bearer token is missing or unknown", async () => {
    const missing = await POST(request(null, { text: "hi" }));
    expect(missing.status).toBe(401);
    expect(missing.headers.get("www-authenticate")).toBe("Bearer");
    const unknown = await POST(request("not-a-real-token", { text: "hi" }));
    expect(unknown.status).toBe(401);
    expect(runTurnMock).not.toHaveBeenCalled();
  });

  it("validates the body and returns 503 when the server has no LLM key", async () => {
    const empty = await POST(request(token, { text: "   " }));
    expect(empty.status).toBe(400);
    expect(((await empty.json()) as { error: string }).error).toBe("invalid_message");

    modelState.configured = false;
    const noModel = await POST(request(token, { text: "order a dosa" }));
    expect(noModel.status).toBe(503);
    expect(((await noModel.json()) as { error: string }).error).toBe("llm_not_configured");
    expect(runTurnMock).not.toHaveBeenCalled();
  });

  it("calls runTurn with the token user and returns the turn result as JSON", async () => {
    runTurnMock.mockResolvedValue({
      conversationId: "conv-1",
      reply: "Order placed at Chaat Hub 1. Total ₹343, ETA 23 minutes.",
      trace: [{ name: "place_order", ok: true, summary: "order placed" }],
      cart: { cart_id: null, restaurant: null, items: [], item_count: 0, subtotal: 0, total: 0, budget: { default_budget: 500, within_budget: true, warning: null }, blockers: [], requires_over_2000_ack: false, eligible_for_preview: false },
      preview: null,
      order: null,
      pendingStage: "none",
      orderId: null,
      usage: { inputTokens: 11, outputTokens: 7 },
    });

    const res = await POST(
      request(token, { text: "order a dosa", conversation_id: "conv-1" }),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, any>;
    expect(runTurnMock).toHaveBeenCalledWith({
      db: expect.anything(),
      userId,
      conversationId: "conv-1",
      userText: "order a dosa",
    });
    expect(body).toMatchObject({
      conversationId: "conv-1",
      text: "Order placed at Chaat Hub 1. Total ₹343, ETA 23 minutes.",
      toolCalls: [{ name: "place_order", ok: true, summary: "order placed" }],
      pendingStage: "none",
      usage: { inputTokens: 11, outputTokens: 7 },
      model: "gemini-2.5-flash",
    });
    expect(body.preview).toBeNull();
    expect(body.order).toBeNull();
    expect(body.cart.total).toBe(0);
  });
});
