import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { hashToken, generateToken } from "../lib/auth/tokens";
import { addDish, addRestaurant, createTestDb, makeUser, type TestDb } from "./helpers/test-db";
import type { CommerceProfile } from "../lib/commerce/types";
import type { Db } from "../lib/db/client";
import { apiTokens, profiles, restaurants } from "../lib/db/schema";
import { authenticateBearer, extractBearerToken } from "../lib/mcp/auth";
import { buildMcpServer, MCP_SERVER_INFO, type McpContext } from "../lib/mcp/server";
import type { ToolEnvelope } from "../lib/tools";
import { eq } from "drizzle-orm";

const TOOL_NAMES = [
  "add_to_cart",
  "cancel_order",
  "get_menu",
  "place_order",
  "preview_order",
  "search_restaurants",
  "track_order",
  "view_cart",
];

type RawCall = {
  content?: Array<{ type: string; text?: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

type TestUser = { userId: string; profile: CommerceProfile };

async function seedFixtures(db: Db): Promise<void> {
  await addRestaurant(db, { id: "R1", name: "Alpha Kitchen" });
  await addRestaurant(db, { id: "R2", name: "Beta Cafe", cuisine: "Chinese", lat: 12.9716 + 0.08 });
  await addRestaurant(db, { id: "R3", name: "Closed Place", isOpen: false });

  await addDish(db, { id: "D01", restaurantId: "R1", name: "Veg Thali", jainFriendly: true, price: 200, prepMinutes: 15 });
  await addDish(db, { id: "D02", restaurantId: "R1", name: "Paneer Dish", allergens: ["dairy"], price: 300, prepMinutes: 20 });
  await addDish(db, { id: "D03", restaurantId: "R1", name: "Peanut Dish", allergens: ["peanut"], price: 150, prepMinutes: 10 });
  await addDish(db, { id: "D04", restaurantId: "R1", name: "Chicken Dish", vegType: "nonveg", price: 350, prepMinutes: 25 });
  await addDish(db, { id: "D05", restaurantId: "R1", name: "Fish Fry", vegType: "nonveg", price: 250, prepMinutes: 15 });
  await addDish(db, { id: "D06", restaurantId: "R1", name: "Jain Dal", jainFriendly: true, price: 120, prepMinutes: 20 });
  await addDish(db, { id: "D07", restaurantId: "R1", name: "Expensive Thali", jainFriendly: true, price: 343, prepMinutes: 15 });
  await addDish(db, { id: "D21", restaurantId: "R2", name: "Other Dish", price: 220, prepMinutes: 10 });
  await addDish(db, { id: "D31", restaurantId: "R3", name: "Closed Dish", price: 200 });
}

describe("MCP server tools (in-memory transport + PGlite)", () => {
  let testDb: TestDb;
  let db: Db;
  let userA: TestUser;

  async function connect(ctx: McpContext) {
    const server = buildMcpServer(ctx);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test-client", version: "0.1.0" });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    return {
      client,
      close: async () => {
        await client.close();
        await server.close();
      },
    };
  }

  function ctxFor(user: TestUser, overrides: Partial<CommerceProfile> = {}): McpContext {
    return { db, userId: user.userId, tokenId: "test-token", profile: { ...user.profile, ...overrides } };
  }

  async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
    const raw = (await client.callTool({ name, arguments: args })) as unknown as RawCall;
    const text = raw.content?.find((part) => part.type === "text")?.text;
    expect(typeof text).toBe("string");
    const envelope = JSON.parse(text as string) as ToolEnvelope;
    expect(raw.structuredContent).toEqual(envelope);
    expect(Boolean(raw.isError)).toBe(!envelope.ok);
    return { envelope, raw };
  }

  async function okCall(
    client: Client,
    name: string,
    args: Record<string, unknown> = {},
  ): Promise<Record<string, any>> {
    const { envelope } = await call(client, name, args);
    if (!envelope.ok) throw new Error(`${name} failed: ${envelope.code} ${envelope.message}`);
    return envelope as Record<string, any>;
  }

  async function failCall(client: Client, name: string, args: Record<string, unknown> = {}) {
    const { envelope, raw } = await call(client, name, args);
    if (envelope.ok) throw new Error(`${name} unexpectedly succeeded`);
    expect(raw.isError).toBe(true);
    return envelope;
  }

  beforeAll(async () => {
    testDb = await createTestDb();
    db = testDb.db;
  }, 60_000);

  afterAll(async () => {
    await testDb.close();
  });

  beforeEach(async () => {
    await testDb.reset();
    await seedFixtures(db);
    userA = await makeUser(db, {
      diet: "veg",
      allergens: ["peanut"],
      addressLine: "42 Test Lane",
      defaultBudget: 500,
      city: "Bengaluru",
    });
  });

  it("lists exactly 8 tools with typed input and output schemas", async () => {
    const { client, close } = await connect(ctxFor(userA));
    try {
      const listed = await client.listTools();
      expect(listed.tools.map((tool) => tool.name).sort()).toEqual(TOOL_NAMES);
      for (const tool of listed.tools) {
        expect(tool.description, `${tool.name} description`).toBeTruthy();
        expect(tool.inputSchema.type, `${tool.name} inputSchema`).toBe("object");
        expect(tool.outputSchema?.type, `${tool.name} outputSchema`).toBe("object");
      }
      const placeOrder = listed.tools.find((tool) => tool.name === "place_order");
      expect(placeOrder?.inputSchema.required).toEqual(["confirmation_id"]);
      const search = listed.tools.find((tool) => tool.name === "search_restaurants");
      const searchProps = Object.keys(search?.inputSchema.properties ?? {});
      expect(searchProps).toEqual(
        expect.arrayContaining(["query", "city", "cuisine", "max_price", "veg_only", "veg", "max_eta_minutes", "max_delivery_minutes"]),
      );
      await client.close();
      await close();
    } catch (error) {
      await close().catch(() => {});
      throw error;
    }
  });

  it("search_restaurants filters for the profile, supports aliases, and returns no_matches", async () => {
    const { client, close } = await connect(ctxFor(userA));
    try {
      const found = await okCall(client, "search_restaurants", { city: "Bengaluru" });
      const list = found.restaurants as Array<Record<string, any>>;
      expect(list.map((r) => r.id).sort()).toEqual(["R1", "R2"]);
      expect(found.total_matched).toBeGreaterThanOrEqual(1);
      const r1 = list.find((r) => r.id === "R1");
      expect(r1).toMatchObject({ name: "Alpha Kitchen", cuisine: "North Indian", is_open: true, eta_minutes: 18 });
      expect(r1?.suggested_dish.safe_for_user).toBeUndefined();
      expect(r1?.suggested_dish).not.toHaveProperty("blocked_reasons");
      expect(r1?.suggested_dish.id).not.toBe("D03"); // peanut dish is blocked
      expect(r1?.suggested_dish.veg_type).toBe("veg");

      // Aliases: veg → veg_only, max_delivery_minutes → max_eta_minutes.
      const aliased = await okCall(client, "search_restaurants", { veg: true, max_delivery_minutes: 20 });
      const aliasList = aliased.restaurants as Array<Record<string, any>>;
      expect(aliasList.length).toBeGreaterThan(0);
      for (const r of aliasList) {
        expect(r.eta_minutes).toBeLessThanOrEqual(20);
        expect(r.suggested_dish.veg_type).toBe("veg");
      }

      const none = await failCall(client, "search_restaurants", { query: "zzz-not-a-food" });
      expect(none.code).toBe("no_matches");
      expect(none.restaurants).toEqual([]);
      expect(none.total_matched).toBe(0);
    } finally {
      await close();
    }
  });

  it("get_menu shows safe flags and blockers, filters, closed menus, and unknown ids", async () => {
    const { client, close } = await connect(ctxFor(userA));
    try {
      const full = await okCall(client, "get_menu", { restaurant_id: "R1" });
      expect(full.restaurant).toMatchObject({ id: "R1", name: "Alpha Kitchen", is_open: true });
      const dishes = full.dishes as Array<Record<string, any>>;
      expect(dishes).toHaveLength(7);
      const byId = new Map(dishes.map((d) => [d.id, d]));
      expect(byId.get("D01")).toMatchObject({ safe_for_user: true, blocked_reasons: [] });
      expect(byId.get("D03")).toMatchObject({ safe_for_user: false, blocked_reasons: ["allergen:peanut"] });
      expect(byId.get("D04")).toMatchObject({ safe_for_user: false, blocked_reasons: ["diet:veg"] });

      const filtered = await okCall(client, "get_menu", {
        restaurant_id: "R1",
        veg_only: true,
        max_price: 200,
      });
      const filteredDishes = filtered.dishes as Array<Record<string, any>>;
      expect(filteredDishes.map((d) => d.id).sort()).toEqual(["D01", "D03", "D06"]);

      const closed = await okCall(client, "get_menu", { restaurant_id: "R3" });
      expect(closed.restaurant).toMatchObject({ id: "R3", is_open: false });
      expect((closed.dishes as unknown[]).length).toBe(1);

      const unknown = await failCall(client, "get_menu", { restaurant_id: "R999" });
      expect(unknown.code).toBe("restaurant_not_found");
    } finally {
      await close();
    }
  });

  it("add_to_cart enforces diet, allergen, name-hint, and closed-restaurant guardrails", async () => {
    const { client, close } = await connect(ctxFor(userA));
    try {
      const empty = await okCall(client, "view_cart", {});
      expect(empty.cart).toMatchObject({
        cart_id: null,
        restaurant: null,
        items: [],
        total: 0,
        eligible_for_preview: false,
      });
      const emptyPreview = await failCall(client, "preview_order", {});
      expect(emptyPreview.code).toBe("empty_cart");

      const nonveg = await failCall(client, "add_to_cart", { dish_id: "D04" });
      expect(nonveg.code).toBe("diet_conflict");
      expect(nonveg.dish_id).toBe("D04");
      expect(nonveg.reason).toBe("diet:veg");

      const peanut = await failCall(client, "add_to_cart", { dish_id: "D03" });
      expect(peanut.code).toBe("allergen_conflict");
      expect(peanut.reason).toBe("allergen:peanut");
      expect(peanut.dish_id).toBe("D03");

      const closedDish = await failCall(client, "add_to_cart", { restaurant_id: "R3", dish_id: "D31" });
      expect(closedDish.code).toBe("restaurant_closed");

      const stillEmpty = await okCall(client, "view_cart", {});
      expect(stillEmpty.cart.items).toEqual([]);
      await client.close();
      await close();
    } catch (error) {
      await close().catch(() => {});
      throw error;
    }

    // Name hint: "Fish Fry" is blocked for a shellfish allergy even with no allergen label.
    const hintClient = await connect(ctxFor(userA, { diet: "nonveg", allergens: ["shellfish"] }));
    try {
      const fish = await failCall(hintClient.client, "add_to_cart", { dish_id: "D05" });
      expect(fish.code).toBe("allergen_conflict");
      expect(fish.reason).toBe("allergen:shellfish");
    } finally {
      await hintClient.close();
    }
  });

  it("cart tools: add, add without restaurant_id, restaurant mismatch, replace, and view", async () => {
    const { client, close } = await connect(ctxFor(userA));
    try {
      const first = await okCall(client, "add_to_cart", {
        restaurant_id: "R1",
        dish_id: "D01",
        quantity: 2,
      });
      expect(first.cart).toMatchObject({
        restaurant: { id: "R1", name: "Alpha Kitchen", is_open: true, eta_minutes: 18 },
        item_count: 2,
        subtotal: 400,
        total: 400,
        requires_over_2000_ack: false,
        eligible_for_preview: true,
        blockers: [],
        budget: { default_budget: 500, within_budget: true, warning: null },
      });
      expect(first.cart.items[0]).toMatchObject({
        dish_id: "D01",
        name: "Veg Thali",
        quantity: 2,
        unit_price: 200,
        line_total: 400,
        veg_type: "veg",
        jain_friendly: true,
        prep_minutes: 15,
        eta_minutes: 18,
      });
      const cartId = first.cart.cart_id;

      // restaurant_id is optional when the cart is open.
      const added = await okCall(client, "add_to_cart", { dish_id: "D01" });
      expect(added.cart.item_count).toBe(3);
      expect(added.cart.total).toBe(600);

      // Another restaurant is refused and the cart is unchanged.
      const mismatch = await failCall(client, "add_to_cart", { dish_id: "D21" });
      expect(mismatch.code).toBe("restaurant_mismatch");
      expect(mismatch.cart_restaurant_id).toBe("R1");
      expect(mismatch.restaurant_id).toBe("R2");

      // replace_dish_id swaps the dish in one call.
      const replaced = await okCall(client, "add_to_cart", { dish_id: "D06", replace_dish_id: "D01" });
      expect((replaced.cart.items as Array<Record<string, any>>).map((i) => [i.dish_id, i.quantity])).toEqual([
        ["D06", 1],
      ]);
      expect(replaced.cart.cart_id).toBe(cartId);

      const viewed = await okCall(client, "view_cart", {});
      expect(viewed.cart).toEqual(replaced.cart);

      // A dish id that is not on the named restaurant's menu is refused.
      const badDish = await failCall(client, "add_to_cart", { restaurant_id: "R2", dish_id: "D06" });
      expect(badDish.code).toBe("dish_wrong_restaurant");
      expect(badDish.dish_restaurant_id).toBe("R1");
    } finally {
      await close();
    }
  });

  it("preview, place, replay, track, and cancel through the MCP envelopes", async () => {
    const { client, close } = await connect(ctxFor(userA));
    try {
      await failCall(client, "track_order", {});
      await okCall(client, "add_to_cart", { dish_id: "D01", quantity: 2 });

      const preview = await okCall(client, "preview_order", {});
      expect(preview.confirmation_id).toMatch(/^cfm_/);
      expect(preview.expires_at).toEqual(expect.any(String));
      expect(preview.total).toBe(400);
      expect(preview.requires_over_2000_ack).toBe(false);
      expect(preview.eta_minutes).toBe(18);
      expect(preview.address).toEqual({
        line: "42 Test Lane",
        city: "Bengaluru",
        lat: userA.profile.lat,
        lng: userA.profile.lng,
      });
      expect(preview.items).toEqual([
        { dish_id: "D01", name: "Veg Thali", quantity: 2, unit_price: 200, line_total: 400 },
      ]);
      const noOrderYet = await failCall(client, "track_order", {});
      expect(noOrderYet.code).toBe("order_not_found");

      // Restaurant closes after the preview: place_order re-checks it.
      await db.update(restaurants).set({ isOpen: false }).where(eq(restaurants.id, "R1"));
      const closed = await failCall(client, "place_order", { confirmation_id: preview.confirmation_id });
      expect(closed.code).toBe("restaurant_closed");
      await db.update(restaurants).set({ isOpen: true }).where(eq(restaurants.id, "R1"));

      const placed = await okCall(client, "place_order", { confirmation_id: preview.confirmation_id });
      expect(placed.order).toMatchObject({
        confirmation_id: preview.confirmation_id,
        restaurant_id: "R1",
        restaurant_name: "Alpha Kitchen",
        status: "PLACED",
        total: 400,
        eta_minutes: 18,
        placed_at: expect.any(String),
      });
      const orderId = placed.order.id as string;

      const replay = await failCall(client, "place_order", { confirmation_id: preview.confirmation_id });
      expect(replay.code).toBe("confirmation_used");

      const tracked = await okCall(client, "track_order", { order_id: orderId });
      expect(tracked.order).toMatchObject({
        id: orderId,
        status: "PLACED",
        can_cancel: true,
        cancelled_at: null,
        cancel_reason: null,
      });
      expect((tracked.order.events as unknown[]).length).toBe(1);
      expect(Date.parse(tracked.order.eta_at as string)).toBeGreaterThan(Date.now() - 60_000);

      const cancelled = await okCall(client, "cancel_order", { order_id: orderId, reason: "changed mind" });
      expect(cancelled.order).toMatchObject({
        status: "CANCELLED",
        can_cancel: false,
        cancel_reason: "changed mind",
      });
      expect((cancelled.order.events as Array<Record<string, any>>).map((e) => e.status)).toEqual([
        "PLACED",
        "CANCELLED",
      ]);

      const again = await okCall(client, "cancel_order", { order_id: orderId });
      expect(again.order).toMatchObject({ status: "CANCELLED", cancel_reason: "changed mind" });
      expect((again.order.events as unknown[]).length).toBe(2);

      const latest = await okCall(client, "track_order", {});
      expect(latest.order.id).toBe(orderId);
      expect(latest.order.status).toBe("CANCELLED");

      const emptyCart = await okCall(client, "view_cart", {});
      expect(emptyCart.cart.items).toEqual([]);
    } finally {
      await close();
    }
  });

  it("enforces the two-step confirmation above ₹2,000", async () => {
    const { client, close } = await connect(ctxFor(userA));
    try {
      await okCall(client, "add_to_cart", { dish_id: "D07", quantity: 6 }); // 343 * 6 = 2058
      const first = await okCall(client, "preview_order", {});
      expect(first.total).toBe(2058);
      expect(first.confirmation_id).toBeNull();
      expect(first.expires_at).toBeNull();
      expect(first.requires_over_2000_ack).toBe(true);

      const missing = await failCall(client, "place_order", { confirmation_id: "cfm_missing" });
      expect(missing.code).toBe("confirmation_not_found");

      const second = await okCall(client, "preview_order", { confirm_over_2000: true });
      expect(second.confirmation_id).toMatch(/^cfm_/);
      expect(second.requires_over_2000_ack).toBe(true);
      expect(second.total).toBe(2058);

      const placed = await okCall(client, "place_order", { confirmation_id: second.confirmation_id });
      expect(placed.order).toMatchObject({ status: "PLACED", total: 2058 });
    } finally {
      await close();
    }
  });

  it("rejects stale previews, superseded confirmations, and other users", async () => {
    const userB = await makeUser(db, { diet: "nonveg", allergens: [], addressLine: "7 Other Road" });
    const a = await connect(ctxFor(userA));
    const b = await connect(ctxFor(userB));
    try {
      // Cart changed after preview → cart_changed, confirmation stays active but no longer matches.
      await okCall(a.client, "add_to_cart", { dish_id: "D01", quantity: 1 });
      const stale = await okCall(a.client, "preview_order", {});
      await okCall(a.client, "add_to_cart", { dish_id: "D01" });
      const changed = await failCall(a.client, "place_order", { confirmation_id: stale.confirmation_id });
      expect(changed.code).toBe("cart_changed");

      // A new preview supersedes the old active confirmation.
      const p1 = await okCall(a.client, "preview_order", {});
      const p2 = await okCall(a.client, "preview_order", {});
      expect(p1.confirmation_id).not.toBe(p2.confirmation_id);

      // Another user cannot place, track, or cancel this user's order.
      const strangerPlace = await failCall(b.client, "place_order", { confirmation_id: p2.confirmation_id });
      expect(strangerPlace.code).toBe("confirmation_not_found");
      const superseded = await failCall(a.client, "place_order", { confirmation_id: p1.confirmation_id });
      expect(superseded.code).toBe("confirmation_expired");

      const placed = await okCall(a.client, "place_order", { confirmation_id: p2.confirmation_id });
      const orderId = placed.order.id as string;

      const strangerTrack = await failCall(b.client, "track_order", { order_id: orderId });
      expect(strangerTrack.code).toBe("order_not_found");
      const strangerCancel = await failCall(b.client, "cancel_order", { order_id: orderId });
      expect(strangerCancel.code).toBe("order_not_found");
      const strangerLatest = await failCall(b.client, "track_order", {});
      expect(strangerLatest.code).toBe("order_not_found");
      const bCart = await okCall(b.client, "view_cart", {});
      expect(bCart.cart.items).toEqual([]);

      const aOrder = await okCall(a.client, "track_order", { order_id: orderId });
      expect(aOrder.order.status).toBe("PLACED");
    } finally {
      await a.close();
      await b.close();
    }
  });
});

describe("MCP bearer-token auth", () => {
  let testDb: TestDb;
  let db: Db;

  beforeAll(async () => {
    testDb = await createTestDb();
    db = testDb.db;
  }, 60_000);

  afterAll(async () => {
    await testDb.close();
  });

  beforeEach(async () => {
    await testDb.reset();
  });

  it("extracts bearer tokens and rejects other headers", () => {
    expect(extractBearerToken("Bearer abc.def")).toBe("abc.def");
    expect(extractBearerToken("bearer   abc")).toBe("abc");
    expect(extractBearerToken("  Bearer abc  ")).toBe("abc");
    expect(extractBearerToken("Basic abc")).toBeNull();
    expect(extractBearerToken("Bearer")).toBeNull();
    expect(extractBearerToken("Bearer   ")).toBeNull();
    expect(extractBearerToken("Bearer a b")).toBeNull();
    expect(extractBearerToken(null)).toBeNull();
    expect(extractBearerToken(undefined)).toBeNull();
  });

  it("accepts a valid token, loads the profile, and rejects bad or expired tokens", async () => {
    const user = await makeUser(db, {
      diet: "jain",
      allergens: ["peanut", "dairy"],
      city: "Mumbai",
      addressLine: "9 Marine Drive",
      defaultBudget: 750,
    });
    const token = generateToken();
    const [row] = await db
      .insert(apiTokens)
      .values({
        userId: user.userId,
        tokenHash: hashToken(token),
        label: "test",
        expiresAt: new Date("2026-01-02T10:00:00.000Z"),
      })
      .returning({ id: apiTokens.id });

    const now = new Date("2026-01-01T10:00:00.000Z");
    const auth = await authenticateBearer(db, `Bearer ${token}`, now);
    expect(auth).toEqual({
      userId: user.userId,
      tokenId: row.id,
      profile: {
        diet: "jain",
        allergens: ["peanut", "dairy"],
        city: "Mumbai",
        lat: user.profile.lat,
        lng: user.profile.lng,
        addressLine: "9 Marine Drive",
        defaultBudget: 750,
      },
    });

    expect(await authenticateBearer(db, `Bearer ${token}`, new Date("2026-01-02T10:00:00.000Z"))).toBeNull();
    expect(await authenticateBearer(db, "Bearer wrong-token", now)).toBeNull();
    expect(await authenticateBearer(db, `Basic ${token}`, now)).toBeNull();
    expect(await authenticateBearer(db, null, now)).toBeNull();
    // The raw token is not what is stored.
    expect(token).not.toBe(hashToken(token));

    // A user without a profile cannot authenticate.
    const noProfile = await makeUser(db, {});
    await db.delete(profiles).where(eq(profiles.userId, noProfile.userId));
    const token2 = generateToken();
    await db.insert(apiTokens).values({
      userId: noProfile.userId,
      tokenHash: hashToken(token2),
      expiresAt: new Date("2026-01-02T10:00:00.000Z"),
    });
    expect(await authenticateBearer(db, `Bearer ${token2}`, now)).toBeNull();
  });

  it("advertises the expected server info", () => {
    expect(MCP_SERVER_INFO).toEqual({ name: "twiggy-genie", version: "0.1.0" });
  });
});
