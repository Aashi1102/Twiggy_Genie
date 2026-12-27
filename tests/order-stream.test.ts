import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addToCart } from "../lib/commerce/cart";
import { placeOrder, previewOrder } from "../lib/commerce/orders";
import type { Db } from "../lib/db/client";
import { buildOrderEventStream } from "../lib/order-stream";
import { trackOrderTool, type ToolContext, type ToolEnvelope } from "../lib/tools";
import { addDish, addRestaurant, createTestDb, makeUser, type TestDb } from "./helpers/test-db";

type SseFrame = { event: string; data: any };

function parseFrames(raw: string): SseFrame[] {
  const frames: SseFrame[] = [];
  for (const block of raw.split("\n\n")) {
    let event = "message";
    let data: string | null = null;
    for (const line of block.split("\n")) {
      if (line.startsWith("event: ")) event = line.slice(7).trim();
      else if (line.startsWith("data: ")) data = line.slice(6);
    }
    if (data !== null) frames.push({ event, data: JSON.parse(data) });
  }
  return frames;
}

async function readStream(stream: ReadableStream<Uint8Array>): Promise<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let out = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    out += decoder.decode(value, { stream: true });
  }
  return out;
}

function orderEnvelope(status: string, events = 1): ToolEnvelope {
  return {
    ok: true,
    order: {
      id: "O1",
      status,
      events: Array.from({ length: events }, () => ({ status: "PLACED", at: "2026-12-25T00:00:00.000Z" })),
    },
  };
}

describe("buildOrderEventStream (SSE builder)", () => {
  it("sends the first snapshot, then status events, and stops on DELIVERED", async () => {
    const snapshots = [orderEnvelope("PLACED"), orderEnvelope("ACCEPTED", 2), orderEnvelope("ACCEPTED", 2), orderEnvelope("DELIVERED", 3)];
    let index = 0;
    const stream = buildOrderEventStream({
      loadOrder: async () => snapshots[Math.min(index++, snapshots.length - 1)],
      pollMs: 5,
      maxDurationMs: 5000,
    });
    const raw = await readStream(stream);
    const frames = parseFrames(raw);

    expect(frames.map((frame) => frame.event)).toEqual(["order", "status", "status"]);
    expect(frames[0].data.status).toBe("PLACED");
    expect(frames[1].data).toMatchObject({ status: "ACCEPTED" });
    expect(frames[1].data.order.status).toBe("ACCEPTED");
    expect(frames[2].data.order.status).toBe("DELIVERED");
    // The unchanged poll between the two status events sends a keep-alive comment.
    expect(raw).toContain(": keep-alive");
  });

  it("closes after maxDurationMs and sends keep-alives while the status is unchanged", async () => {
    const stream = buildOrderEventStream({
      loadOrder: async () => orderEnvelope("PREPARING"),
      pollMs: 5,
      maxDurationMs: 30,
    });
    const raw = await readStream(stream);
    const frames = parseFrames(raw);
    expect(frames.map((frame) => frame.event)).toEqual(["order"]);
    expect(raw).toContain(": keep-alive");
  });

  it("sends an error event when the initial order is not found", async () => {
    const stream = buildOrderEventStream({
      loadOrder: async () => ({ ok: false, code: "order_not_found", message: "Order not found." }),
      pollMs: 5,
      maxDurationMs: 100,
    });
    const frames = parseFrames(await readStream(stream));
    expect(frames).toEqual([
      { event: "error", data: { code: "order_not_found", message: "Order not found." } },
    ]);
  });

  it("stops at once when the request is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    let calls = 0;
    const stream = buildOrderEventStream({
      loadOrder: async () => {
        calls += 1;
        return orderEnvelope("PLACED");
      },
      signal: controller.signal,
      pollMs: 5,
      maxDurationMs: 5000,
    });
    const frames = parseFrames(await readStream(stream));
    expect(frames).toEqual([]);
    expect(calls).toBe(0);
  });
});

describe("GET /api/orders/:id/stream data path (PGlite + track_order tool)", () => {
  let testDb: TestDb;
  let db: Db;

  beforeAll(async () => {
    testDb = await createTestDb();
    db = testDb.db;
  }, 60_000);

  afterAll(async () => {
    await testDb.close();
  });

  it("streams PGlite order statuses until DELIVERED and isolates another user", async () => {
    await testDb.reset();
    await addRestaurant(db, { id: "R1", name: "Alpha Kitchen" });
    await addDish(db, { id: "D01", restaurantId: "R1", name: "Veg Thali", price: 200 });
    const owner = await makeUser(db, {});
    const other = await makeUser(db, {});

    const added = await addToCart(db, owner.userId, owner.profile, { dishId: "D01" });
    expect(added.ok).toBe(true);
    const preview = await previewOrder(db, owner.userId, owner.profile, {});
    if (!preview.ok) throw new Error(preview.message);
    const placed = await placeOrder(db, owner.userId, owner.profile, preview.preview.confirmationId ?? "");
    if (!placed.ok) throw new Error(placed.message);
    const orderId = placed.order.id;

    const ownerCtx: ToolContext = { db, userId: owner.userId, profile: owner.profile };
    // The route loads the first snapshot before it opens the stream.
    const first = await trackOrderTool(ownerCtx, { order_id: orderId });
    expect(first.ok).toBe(true);

    const previousSpeed = process.env.ORDER_SIM_SPEED;
    process.env.ORDER_SIM_SPEED = "0.0005"; // DELIVERED at +180 ms
    try {
      const stream = buildOrderEventStream({
        initial: first,
        loadOrder: () => trackOrderTool(ownerCtx, { order_id: orderId }),
        pollMs: 15,
        maxDurationMs: 3000,
      });
      const frames = parseFrames(await readStream(stream));

      expect(frames[0].event).toBe("order");
      expect(frames[0].data.status).toBe("PLACED");
      expect(frames[0].data.events).toHaveLength(1);
      const statuses = frames.filter((frame) => frame.event === "status").map((frame) => frame.data.status);
      expect(statuses).toContain("DELIVERED");
      expect(frames.every((frame) => frame.event !== "error")).toBe(true);

      // Another user cannot stream this order: the tool returns order_not_found.
      const otherCtx: ToolContext = { db, userId: other.userId, profile: other.profile };
      const otherFrames = parseFrames(
        await readStream(
          buildOrderEventStream({
            loadOrder: () => trackOrderTool(otherCtx, { order_id: orderId }),
            pollMs: 15,
            maxDurationMs: 100,
          }),
        ),
      );
      expect(otherFrames[0]).toMatchObject({ event: "error", data: { code: "order_not_found" } });
    } finally {
      if (previousSpeed === undefined) delete process.env.ORDER_SIM_SPEED;
      else process.env.ORDER_SIM_SPEED = previousSpeed;
    }
  });
});
