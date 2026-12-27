import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { DELETE, GET, POST } from "../app/mcp/route";
import { generateToken, hashToken } from "../lib/auth/tokens";
import type { Db } from "../lib/db/client";
import { apiTokens } from "../lib/db/schema";
import { addDish, addRestaurant, createTestDb, makeUser, type TestDb } from "./helpers/test-db";

type JsonRpcResponse = {
  jsonrpc?: string;
  id?: number | string | null;
  result?: Record<string, any>;
  error?: { code: number; message: string };
};

const globalForDb = globalThis as unknown as { __twiggyDb?: Db };

function parseRpc(res: Response, text: string): JsonRpcResponse {
  const contentType = res.headers.get("content-type") ?? "";
  if (contentType.includes("text/event-stream")) {
    const dataLines = text
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trim())
      .filter(Boolean);
    const messages = dataLines.map((line) => JSON.parse(line) as JsonRpcResponse);
    return messages.find((message) => message.id !== undefined) ?? messages[messages.length - 1];
  }
  return JSON.parse(text) as JsonRpcResponse;
}

describe("POST /mcp route", () => {
  let testDb: TestDb;
  let db: Db;
  let token: string;

  function rpc(tokenValue: string | null, body: unknown): Promise<Response> {
    const headers: Record<string, string> = {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    };
    if (tokenValue) headers.authorization = `Bearer ${tokenValue}`;
    return POST(
      new Request("http://localhost:3000/mcp", {
        method: "POST",
        headers,
        body: JSON.stringify(body),
      }),
    );
  }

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
    await addRestaurant(db, { id: "R1", name: "Alpha Kitchen" });
    await addDish(db, { id: "D01", restaurantId: "R1", name: "Veg Thali", price: 200 });
    const user = await makeUser(db, { diet: "veg", allergens: [], addressLine: "42 Test Lane" });
    token = generateToken();
    await db.insert(apiTokens).values({
      userId: user.userId,
      tokenHash: hashToken(token),
      label: "test",
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    });
  });

  it("returns 401 with WWW-Authenticate for a missing or non-bearer header", async () => {
    const res = await rpc(null, { jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toBe("Bearer");
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe("unauthorized");

    const basic = await POST(
      new Request("http://localhost:3000/mcp", {
        method: "POST",
        headers: { authorization: "Basic abc" },
        body: "{}",
      }),
    );
    expect(basic.status).toBe(401);
  });

  it("returns 401 for an unknown token", async () => {
    globalForDb.__twiggyDb = db;
    const res = await rpc("not-a-real-token", { jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toBe("Bearer");
  });

  it("returns 503 when the database is not configured", async () => {
    const res = await rpc(token, { jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect(res.status).toBe(503);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe("database_not_configured");
  });

  it("returns 405 with Allow: POST for GET and DELETE", async () => {
    const getRes = GET();
    expect(getRes.status).toBe(405);
    expect(getRes.headers.get("allow")).toBe("POST");
    const delRes = DELETE();
    expect(delRes.status).toBe(405);
    expect(delRes.headers.get("allow")).toBe("POST");
  });

  it("handles initialize, tools/list, and tools/call over HTTP with a valid token", async () => {
    globalForDb.__twiggyDb = db;

    const initRes = await rpc(token, {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "route-test", version: "0.1.0" },
      },
    });
    expect(initRes.status).toBe(200);
    const init = parseRpc(initRes, await initRes.text());
    expect(init.error).toBeUndefined();
    expect(init.result?.serverInfo).toEqual({ name: "twiggy-genie", version: "0.1.0" });

    const listRes = await rpc(token, { jsonrpc: "2.0", id: 2, method: "tools/list" });
    expect(listRes.status).toBe(200);
    const list = parseRpc(listRes, await listRes.text());
    const tools = list.result?.tools as Array<{ name: string; inputSchema?: unknown; outputSchema?: unknown }>;
    expect(tools).toHaveLength(8);
    expect(tools.map((tool) => tool.name).sort()).toEqual([
      "add_to_cart",
      "cancel_order",
      "get_menu",
      "place_order",
      "preview_order",
      "search_restaurants",
      "track_order",
      "view_cart",
    ]);
    for (const tool of tools) {
      expect(tool.inputSchema).toBeTruthy();
      expect(tool.outputSchema).toBeTruthy();
    }

    const addRes = await rpc(token, {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "add_to_cart", arguments: { dish_id: "D01", quantity: 2 } },
    });
    expect(addRes.status).toBe(200);
    const add = parseRpc(addRes, await addRes.text());
    expect(add.error).toBeUndefined();
    const text = add.result?.content?.[0]?.text as string;
    const envelope = JSON.parse(text) as { ok: boolean; cart: { total: number; item_count: number } };
    expect(envelope.ok).toBe(true);
    expect(envelope.cart.total).toBe(400);
    expect(add.result?.structuredContent).toEqual(envelope);
    expect(add.result?.isError).toBeUndefined();

    // A blocked add comes back as an MCP error result with the envelope intact.
    const blockedRes = await rpc(token, {
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "add_to_cart", arguments: { dish_id: "D-missing" } },
    });
    const blocked = parseRpc(blockedRes, await blockedRes.text());
    expect(blocked.result?.isError).toBe(true);
    const blockedEnvelope = JSON.parse(blocked.result?.content?.[0]?.text as string) as {
      ok: boolean;
      code: string;
    };
    expect(blockedEnvelope.ok).toBe(false);
    expect(blockedEnvelope.code).toBe("unknown_dish");
    expect(blocked.result?.structuredContent).toEqual(blockedEnvelope);
  });
});
