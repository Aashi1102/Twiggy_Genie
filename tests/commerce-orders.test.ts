import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { addDish, addRestaurant, createTestDb, makeUser, type TestDb } from "./helpers/test-db";
import { addToCart, viewCart, type AddToCartInput, type CartView } from "../lib/commerce/cart";
import { cancelOrder, placeOrder, previewOrder, trackOrder, type OrderView, type PreviewOrderData } from "../lib/commerce/orders";
import type { CommerceProfile, ServiceResult } from "../lib/commerce/types";
import type { Db } from "../lib/db/client";
import type { Diet } from "../lib/guardrails";
import { carts, confirmations, orderEvents, orderItems, orders, restaurants } from "../lib/db/schema";

const T0 = new Date("2026-01-01T10:00:00.000Z");
const at = (seconds: number) => new Date(T0.getTime() + seconds * 1000);

type TestUser = { userId: string; profile: CommerceProfile };

function failure<T extends object>(res: ServiceResult<T>) {
  if (res.ok) throw new Error("Expected a failure, got ok");
  return res;
}

function orderOf(res: ServiceResult<{ order: OrderView }>): OrderView {
  if (!res.ok) throw new Error(`Expected ok, got ${res.code}: ${res.message}`);
  return res.order;
}

async function seedFixtures(db: Db): Promise<void> {
  await addRestaurant(db, { id: "R1", name: "Alpha Kitchen" });
  await addRestaurant(db, { id: "R2", name: "Beta Cafe", cuisine: "Chinese" });
  await addRestaurant(db, { id: "R3", name: "Closed Place", isOpen: false });

  await addDish(db, { id: "D01", restaurantId: "R1", name: "Veg Thali", jainFriendly: true, price: 200, prepMinutes: 15 });
  await addDish(db, { id: "D02", restaurantId: "R1", name: "Paneer Dish", allergens: ["dairy"], price: 300, prepMinutes: 20 });
  await addDish(db, { id: "D03", restaurantId: "R1", name: "Peanut Dish", allergens: ["peanut"], price: 150, prepMinutes: 10 });
  await addDish(db, { id: "D04", restaurantId: "R1", name: "Chicken Dish", vegType: "nonveg", price: 350, prepMinutes: 25 });
  await addDish(db, { id: "D05", restaurantId: "R1", name: "Expensive Thali", jainFriendly: true, price: 343, prepMinutes: 15 });
  await addDish(db, { id: "D06", restaurantId: "R1", name: "Jain Dal", jainFriendly: true, price: 120, prepMinutes: 20 });
  await addDish(db, { id: "D21", restaurantId: "R2", name: "Other Dish", price: 220, prepMinutes: 10 });
  await addDish(db, { id: "D31", restaurantId: "R3", name: "Closed Dish", price: 200 });
}

async function addOk(db: Db, user: TestUser, input: AddToCartInput): Promise<CartView> {
  const res = await addToCart(db, user.userId, user.profile, input);
  if (!res.ok) throw new Error(`addToCart failed: ${res.code} ${res.message}`);
  return res.cart;
}

async function previewOk(
  db: Db,
  user: TestUser,
  options: { confirmOver2000?: boolean; now?: Date } = {},
): Promise<PreviewOrderData> {
  const res = await previewOrder(db, user.userId, user.profile, options);
  if (!res.ok) throw new Error(`previewOrder failed: ${res.code} ${res.message}`);
  return res.preview;
}

async function confirmationIdFor(db: Db, user: TestUser, now: Date = T0): Promise<string> {
  const preview = await previewOk(db, user, { now });
  if (!preview.confirmationId) throw new Error("Expected a confirmation id.");
  return preview.confirmationId;
}

describe("preview_order and place_order", () => {
  let testDb: TestDb;
  let db: Db;

  async function newUser(
    overrides: Partial<Omit<CommerceProfile, "diet">> & { diet?: Diet } = {},
  ): Promise<TestUser> {
    return makeUser(db, {
      diet: "veg",
      allergens: [],
      addressLine: "42 Test Lane",
      defaultBudget: 500,
      ...overrides,
    });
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
  });

  it("returns empty_cart for an empty cart", async () => {
    const user = await newUser();
    const res = await previewOrder(db, user.userId, user.profile, { now: T0 });
    expect(failure(res).code).toBe("empty_cart");
    expect(await db.select().from(confirmations)).toHaveLength(0);
  });

  it("creates a single-use confirmation with expiry, totals, ETA, and address, and no order", async () => {
    const user = await newUser();
    await addOk(db, user, { dishId: "D01", quantity: 2 });

    const preview = await previewOk(db, user, { now: T0 });
    expect(preview.confirmationId).toMatch(/^cfm_[A-Za-z0-9_-]{22}$/);
    expect(preview.expiresAt?.toISOString()).toBe(at(600).toISOString());
    expect(preview.total).toBe(400);
    expect(preview.requiresOver2000Ack).toBe(false);
    expect(preview.etaMinutes).toBe(18); // prep 15 + travel 0 + 3
    expect(preview.address).toEqual({
      line: "42 Test Lane",
      city: "Bengaluru",
      lat: user.profile.lat,
      lng: user.profile.lng,
    });
    expect(preview.items).toEqual([
      { dishId: "D01", name: "Veg Thali", quantity: 2, unitPrice: 200, lineTotal: 400 },
    ]);

    const confRows = await db.select().from(confirmations);
    expect(confRows).toHaveLength(1);
    expect(confRows[0]).toMatchObject({
      id: preview.confirmationId,
      userId: user.userId,
      status: "active",
      total: 400,
      requiresOver2000Ack: false,
    });
    expect(await db.select().from(orders)).toHaveLength(0);
  });

  it("refuses a closed restaurant at preview time", async () => {
    const user = await newUser();
    await addOk(db, user, { dishId: "D01" });
    await db.update(restaurants).set({ isOpen: false }).where(eq(restaurants.id, "R1"));

    const failed = failure(await previewOrder(db, user.userId, user.profile, { now: T0 }));
    expect(failed.code).toBe("restaurant_closed");
    expect(await db.select().from(confirmations)).toHaveLength(0);

    const view = await viewCart(db, user.userId, user.profile);
    if (!view.ok) throw new Error(view.message);
    expect(view.cart.blockers).toContain("restaurant_closed");
    expect(view.cart.eligibleForPreview).toBe(false);
  });

  it("rechecks guardrails at preview time when the profile gets stricter", async () => {
    const user = await newUser({ allergens: [] });
    await addOk(db, user, { dishId: "D02" }); // paneer, dairy

    const dairyProfile = { ...user.profile, allergens: ["dairy"] };
    const withDairy = await previewOrder(db, user.userId, dairyProfile, { now: T0 });
    const allergenFail = failure(withDairy);
    expect(allergenFail.code).toBe("allergen_conflict");
    expect(allergenFail.details?.blockers).toEqual(["allergen:dairy"]);

    const jainProfile = { ...user.profile, diet: "jain" };
    const withJain = await previewOrder(db, user.userId, jainProfile, { now: T0 });
    const dietFail = failure(withJain);
    expect(dietFail.code).toBe("diet_conflict");
    expect(dietFail.details?.blockers).toEqual(["diet:jain"]);
    expect(await db.select().from(confirmations)).toHaveLength(0);
  });

  it("requires a second preview above ₹2,000 and creates no active confirmation on the first call", async () => {
    const user = await newUser();
    await addOk(db, user, { dishId: "D05", quantity: 6 }); // 343 * 6 = 2058

    const first = await previewOk(db, user, { now: T0 });
    expect(first.total).toBe(2058);
    expect(first.requiresOver2000Ack).toBe(true);
    expect(first.confirmationId).toBeNull();
    expect(first.expiresAt).toBeNull();
    expect(await db.select().from(confirmations)).toHaveLength(0);

    const second = await previewOk(db, user, { confirmOver2000: true, now: T0 });
    expect(second.requiresOver2000Ack).toBe(true);
    expect(second.confirmationId).toMatch(/^cfm_/);
    const rows = await db.select().from(confirmations);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: "active", requiresOver2000Ack: true, total: 2058 });

    const placed = await placeOrder(db, user.userId, user.profile, second.confirmationId as string, { now: T0 });
    if (!placed.ok) throw new Error(placed.message);
    expect(placed.order.status).toBe("PLACED");
    expect(placed.order.total).toBe(2058);
  });

  it("treats exactly ₹2,000 as a single-step preview", async () => {
    const user = await newUser();
    await addOk(db, user, { dishId: "D01", quantity: 10 }); // 200 * 10 = 2000
    const preview = await previewOk(db, user, { now: T0 });
    expect(preview.total).toBe(2000);
    expect(preview.requiresOver2000Ack).toBe(false);
    expect(preview.confirmationId).toMatch(/^cfm_/);
  });

  it("supersedes older active confirmations when a new preview is made", async () => {
    const user = await newUser();
    await addOk(db, user, { dishId: "D01" });
    const id1 = await confirmationIdFor(db, user);
    const id2 = await confirmationIdFor(db, user);
    expect(id1).not.toBe(id2);

    const old = failure(await placeOrder(db, user.userId, user.profile, id1, { now: T0 }));
    expect(old.code).toBe("confirmation_expired");
    expect(await db.select().from(orders)).toHaveLength(0);

    const good = await placeOrder(db, user.userId, user.profile, id2, { now: T0 });
    if (!good.ok) throw new Error(good.message);
    expect(good.order.status).toBe("PLACED");

    const rows = await db.select().from(confirmations);
    const byId = new Map(rows.map((row) => [row.id, row.status]));
    expect(byId.get(id1)).toBe("superseded");
    expect(byId.get(id2)).toBe("used");
  });

  it("supersedes an older active confirmation even on a high-value first preview", async () => {
    const user = await newUser();
    await addOk(db, user, { dishId: "D01" });
    const smallId = await confirmationIdFor(db, user);

    await addOk(db, user, { dishId: "D01", mode: "set", quantity: 0 });
    await addOk(db, user, { dishId: "D05", quantity: 6 });
    const bigPreview = await previewOk(db, user, { now: T0 });
    expect(bigPreview.confirmationId).toBeNull();

    const res = failure(await placeOrder(db, user.userId, user.profile, smallId, { now: T0 }));
    expect(res.code).toBe("confirmation_expired");
    const rows = await db.select().from(confirmations);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: smallId, status: "superseded" });
  });

  it("rejects unknown, blank, and other-user confirmation ids", async () => {
    const owner = await newUser();
    const stranger = await newUser();
    await addOk(db, owner, { dishId: "D01" });
    const id = await confirmationIdFor(db, owner);

    expect(failure(await placeOrder(db, owner.userId, owner.profile, "cfm_missing", { now: T0 })).code).toBe("confirmation_not_found");
    expect(failure(await placeOrder(db, owner.userId, owner.profile, "   ", { now: T0 })).code).toBe("confirmation_not_found");
    expect(failure(await placeOrder(db, stranger.userId, stranger.profile, id, { now: T0 })).code).toBe("confirmation_not_found");
    expect(await db.select().from(orders)).toHaveLength(0);
  });

  it("rejects an expired confirmation and marks it expired", async () => {
    const user = await newUser();
    await addOk(db, user, { dishId: "D01" });
    const id = await confirmationIdFor(db, user);

    const expired = failure(
      await placeOrder(db, user.userId, user.profile, id, { now: at(600) }), // exactly 10 min
    );
    expect(expired.code).toBe("confirmation_expired");
    const rows = await db.select().from(confirmations);
    expect(rows[0].status).toBe("expired");
    expect(await db.select().from(orders)).toHaveLength(0);

    const again = failure(await placeOrder(db, user.userId, user.profile, id, { now: at(601) }));
    expect(again.code).toBe("confirmation_expired");
  });

  it("accepts a confirmation one millisecond before expiry", async () => {
    const user = await newUser();
    await addOk(db, user, { dishId: "D01" });
    const id = await confirmationIdFor(db, user);
    const placed = await placeOrder(db, user.userId, user.profile, id, { now: at(599.999) });
    if (!placed.ok) throw new Error(placed.message);
    expect(placed.order.status).toBe("PLACED");
  });

  it("rejects placement when the cart changed after the preview", async () => {
    const user = await newUser();
    await addOk(db, user, { dishId: "D01" });
    const id = await confirmationIdFor(db, user);

    await addOk(db, user, { dishId: "D06" });
    const res = failure(await placeOrder(db, user.userId, user.profile, id, { now: T0 }));
    expect(res.code).toBe("cart_changed");
    expect(await db.select().from(orders)).toHaveLength(0);
    expect((await db.select().from(confirmations))[0].status).toBe("active");
  });

  it("rejects placement when only the quantity changed", async () => {
    const user = await newUser();
    await addOk(db, user, { dishId: "D01" });
    const id = await confirmationIdFor(db, user);

    await addOk(db, user, { dishId: "D01", mode: "set", quantity: 2 });
    expect(failure(await placeOrder(db, user.userId, user.profile, id, { now: T0 })).code).toBe("cart_changed");
  });

  it("places the order once, snapshots items and address, converts the cart, and blocks replay", async () => {
    const user = await newUser();
    const beforeCart = await addOk(db, user, { dishId: "D01", quantity: 2 });
    const id = await confirmationIdFor(db, user);

    const placed = await placeOrder(db, user.userId, user.profile, id, { now: T0 });
    if (!placed.ok) throw new Error(placed.message);
    const order = placed.order;
    expect(order).toMatchObject({
      id: expect.any(String),
      confirmationId: id,
      restaurantId: "R1",
      restaurantName: "Alpha Kitchen",
      status: "PLACED",
      total: 400,
      etaMinutes: 18,
    });
    expect(order.placedAt.toISOString()).toBe(T0.toISOString());
    expect(order.items).toEqual([
      { dishId: "D01", name: "Veg Thali", quantity: 2, unitPrice: 200, lineTotal: 400 },
    ]);
    expect(order.address).toEqual({
      line: "42 Test Lane",
      city: "Bengaluru",
      lat: user.profile.lat,
      lng: user.profile.lng,
    });

    const orderRows = await db.select().from(orders);
    expect(orderRows).toHaveLength(1);
    expect(orderRows[0]).toMatchObject({ status: "PLACED", total: 400, confirmationId: id });
    const itemRows = await db.select().from(orderItems);
    expect(itemRows).toHaveLength(1);
    expect(itemRows[0]).toMatchObject({ dishId: "D01", name: "Veg Thali", unitPrice: 200, quantity: 2 });
    const cartRows = await db.select().from(carts).where(eq(carts.userId, user.userId));
    expect(cartRows[0]).toMatchObject({ id: beforeCart.cartId, status: "converted" });
    expect((await db.select().from(confirmations))[0]).toMatchObject({ status: "used" });
    expect((await db.select().from(confirmations))[0].usedAt?.toISOString()).toBe(T0.toISOString());

    const replay = failure(await placeOrder(db, user.userId, user.profile, id, { now: at(1) }));
    expect(replay.code).toBe("confirmation_used");
    expect(await db.select().from(orders)).toHaveLength(1);

    // The converted cart is closed. The next add opens a fresh cart.
    const emptyView = await viewCart(db, user.userId, user.profile);
    if (!emptyView.ok) throw new Error(emptyView.message);
    expect(emptyView.cart.cartId).toBeNull();
    expect(emptyView.cart.items).toEqual([]);
    const newCart = await addOk(db, user, { dishId: "D06" });
    expect(newCart.cartId).not.toBe(beforeCart.cartId);
    expect(newCart.items.map((item) => item.dishId)).toEqual(["D06"]);
  });

  it("rechecks the closed-restaurant rule at placement", async () => {
    const user = await newUser();
    await addOk(db, user, { dishId: "D01" });
    const id = await confirmationIdFor(db, user);

    await db.update(restaurants).set({ isOpen: false }).where(eq(restaurants.id, "R1"));
    const closed = failure(await placeOrder(db, user.userId, user.profile, id, { now: T0 }));
    expect(closed.code).toBe("restaurant_closed");
    expect(await db.select().from(orders)).toHaveLength(0);

    // Reopened before expiry: the still-active confirmation works.
    await db.update(restaurants).set({ isOpen: true }).where(eq(restaurants.id, "R1"));
    const ok = await placeOrder(db, user.userId, user.profile, id, { now: at(1) });
    if (!ok.ok) throw new Error(ok.message);
    expect(ok.order.status).toBe("PLACED");
  });

  it("rechecks guardrails at placement with the current profile", async () => {
    const user = await newUser({ allergens: [] });
    await addOk(db, user, { dishId: "D02" }); // dairy dish, allowed for the current profile
    const id = await confirmationIdFor(db, user);

    const dairyProfile = { ...user.profile, allergens: ["dairy"] };
    const res = failure(await placeOrder(db, user.userId, dairyProfile, id, { now: T0 }));
    expect(res.code).toBe("allergen_conflict");
    expect(res.details?.reason).toBe("allergen:dairy");
    expect(await db.select().from(orders)).toHaveLength(0);
    expect((await db.select().from(confirmations))[0].status).toBe("active");
  });
});

describe("order simulator, tracking, and cancellation", () => {
  let testDb: TestDb;
  let db: Db;

  async function newUser(): Promise<TestUser> {
    return makeUser(db, { diet: "veg", allergens: [], addressLine: "42 Test Lane" });
  }

  async function placeAt(
    user: TestUser,
    placedAt: Date,
    input: AddToCartInput = { dishId: "D01" },
  ): Promise<string> {
    await addOk(db, user, input);
    const preview = await previewOrder(db, user.userId, user.profile, { now: placedAt });
    if (!preview.ok) throw new Error(preview.message);
    if (!preview.preview.confirmationId) throw new Error("No confirmation id");
    const placed = await placeOrder(db, user.userId, user.profile, preview.preview.confirmationId, {
      now: placedAt,
    });
    if (!placed.ok) throw new Error(placed.message);
    return placed.order.id;
  }

  async function trackOk(
    user: TestUser,
    now: Date,
    extra: { orderId?: string; speed?: number } = {},
  ): Promise<OrderView> {
    const res = await trackOrder(db, user.userId, { profile: user.profile, now, ...extra });
    if (!res.ok) throw new Error(`${res.code}: ${res.message}`);
    return res.order;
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
  });

  it("returns order_not_found when the user has no orders", async () => {
    const user = await newUser();
    const res = await trackOrder(db, user.userId, { profile: user.profile, now: T0 });
    expect(failure(res).code).toBe("order_not_found");
  });

  it("advances PLACED -> ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED on read", async () => {
    const user = await newUser();
    const orderId = await placeAt(user, T0);

    const placed = await trackOk(user, T0, { orderId });
    expect(placed.status).toBe("PLACED");
    expect(placed.events.map((e) => e.status)).toEqual(["PLACED"]);
    expect(placed.canCancel).toBe(true);
    expect(placed.etaMinutes).toBe(18);
    expect(placed.etaAt.toISOString()).toBe(new Date(T0.getTime() + 18 * 60_000).toISOString());

    const accepted = await trackOk(user, at(25), { orderId });
    expect(accepted.status).toBe("ACCEPTED");
    expect(accepted.events.map((e) => e.status)).toEqual(["PLACED", "ACCEPTED"]);
    expect(accepted.events.map((e) => e.at.toISOString())).toEqual([
      T0.toISOString(),
      at(20).toISOString(),
    ]);
    expect(accepted.canCancel).toBe(true);

    const preparing = await trackOk(user, at(65), { orderId });
    expect(preparing.status).toBe("PREPARING");
    expect(preparing.events.map((e) => e.status)).toEqual(["PLACED", "ACCEPTED", "PREPARING"]);
    expect(preparing.canCancel).toBe(false);

    const onTheWay = await trackOk(user, at(200), { orderId });
    expect(onTheWay.status).toBe("OUT_FOR_DELIVERY");
    expect(onTheWay.events.map((e) => e.status)).toEqual([
      "PLACED",
      "ACCEPTED",
      "PREPARING",
      "OUT_FOR_DELIVERY",
    ]);

    const delivered = await trackOk(user, at(400), { orderId });
    expect(delivered.status).toBe("DELIVERED");
    expect(delivered.events.map((e) => e.status)).toEqual([
      "PLACED",
      "ACCEPTED",
      "PREPARING",
      "OUT_FOR_DELIVERY",
      "DELIVERED",
    ]);
    expect(delivered.events.map((e) => e.at.toISOString())).toEqual([
      T0.toISOString(),
      at(20).toISOString(),
      at(60).toISOString(),
      at(180).toISOString(),
      at(360).toISOString(),
    ]);
    expect(delivered.canCancel).toBe(false);

    // Reading again does not duplicate events.
    const later = await trackOk(user, at(1000), { orderId });
    expect(later.events).toHaveLength(5);
    const eventRows = await db.select().from(orderEvents).where(eq(orderEvents.orderId, orderId));
    expect(eventRows).toHaveLength(5);
  });

  it("writes every skipped status once when time jumps ahead", async () => {
    const user = await newUser();
    const orderId = await placeAt(user, T0);
    const delivered = await trackOk(user, at(360), { orderId });
    expect(delivered.status).toBe("DELIVERED");
    expect(delivered.events.map((e) => e.status)).toEqual([
      "PLACED",
      "ACCEPTED",
      "PREPARING",
      "OUT_FOR_DELIVERY",
      "DELIVERED",
    ]);
  });

  it("uses the speed option (0.05 = 20x faster)", async () => {
    const user = await newUser();
    const orderId = await placeAt(user, T0);
    const speed = 0.05;
    expect((await trackOk(user, at(0.9), { orderId, speed })).status).toBe("PLACED");
    expect((await trackOk(user, at(1), { orderId, speed })).status).toBe("ACCEPTED");
    expect((await trackOk(user, at(3), { orderId, speed })).status).toBe("PREPARING");
    expect((await trackOk(user, at(9), { orderId, speed })).status).toBe("OUT_FOR_DELIVERY");
    expect((await trackOk(user, at(18), { orderId, speed })).status).toBe("DELIVERED");
  });

  it("cancels in PLACED, is idempotent, and stops all later advancement", async () => {
    const user = await newUser();
    const orderId = await placeAt(user, T0);

    const cancelled = await cancelOrder(db, user.userId, orderId, {
      profile: user.profile,
      now: at(10),
      reason: "changed mind",
    });
    if (!cancelled.ok) throw new Error(cancelled.message);
    expect(cancelled.order.status).toBe("CANCELLED");
    expect(cancelled.order.canCancel).toBe(false);
    expect(cancelled.order.cancelledAt?.toISOString()).toBe(at(10).toISOString());
    expect(cancelled.order.cancelReason).toBe("changed mind");
    expect(cancelled.order.events.map((e) => e.status)).toEqual(["PLACED", "CANCELLED"]);

    const later = await trackOk(user, at(400), { orderId });
    expect(later.status).toBe("CANCELLED");
    expect(later.events.map((e) => e.status)).toEqual(["PLACED", "CANCELLED"]);

    const again = await cancelOrder(db, user.userId, orderId, {
      profile: user.profile,
      now: at(500),
      reason: "second reason",
    });
    if (!again.ok) throw new Error(again.message);
    expect(again.order.status).toBe("CANCELLED");
    expect(again.order.cancelledAt?.toISOString()).toBe(at(10).toISOString());
    expect(again.order.cancelReason).toBe("changed mind");
    expect(again.order.events).toHaveLength(2);
  });

  it("cancels in ACCEPTED and includes the reached events", async () => {
    const user = await newUser();
    const orderId = await placeAt(user, T0);
    const res = await cancelOrder(db, user.userId, orderId, { profile: user.profile, now: at(25) });
    if (!res.ok) throw new Error(res.message);
    expect(res.order.status).toBe("CANCELLED");
    expect(res.order.events.map((e) => e.status)).toEqual(["PLACED", "ACCEPTED", "CANCELLED"]);
    expect(res.order.events.map((e) => e.at.toISOString())).toEqual([
      T0.toISOString(),
      at(20).toISOString(),
      at(25).toISOString(),
    ]);
  });

  it("refuses cancellation in PREPARING, OUT_FOR_DELIVERY, and DELIVERED", async () => {
    const user = await newUser();
    const orderId = await placeAt(user, T0);

    const preparing = failure(
      await cancelOrder(db, user.userId, orderId, { profile: user.profile, now: at(65) }),
    );
    expect(preparing.code).toBe("cannot_cancel");
    expect(preparing.details?.status).toBe("PREPARING");
    const afterPreparing = await trackOk(user, at(66), { orderId });
    expect(afterPreparing.status).toBe("PREPARING");
    expect(afterPreparing.events.map((e) => e.status)).toEqual(["PLACED", "ACCEPTED", "PREPARING"]);

    const onTheWay = failure(
      await cancelOrder(db, user.userId, orderId, { profile: user.profile, now: at(200) }),
    );
    expect(onTheWay.code).toBe("cannot_cancel");
    expect(onTheWay.details?.status).toBe("OUT_FOR_DELIVERY");

    const delivered = failure(
      await cancelOrder(db, user.userId, orderId, { profile: user.profile, now: at(400) }),
    );
    expect(delivered.code).toBe("cannot_cancel");
    expect(delivered.details?.status).toBe("DELIVERED");

    const final = await trackOk(user, at(401), { orderId });
    expect(final.status).toBe("DELIVERED");
    expect(final.events).toHaveLength(5);
  });

  it("track_order without an id picks the latest active order, then the latest order", async () => {
    const user = await newUser();
    const first = await placeAt(user, T0, { dishId: "D01" });
    const cancelled = await cancelOrder(db, user.userId, first, { profile: user.profile, now: at(5) });
    if (!cancelled.ok) throw new Error(cancelled.message);

    const second = await placeAt(user, at(60), { dishId: "D06" });
    const active = await trackOk(user, at(70));
    expect(active.id).toBe(second);
    expect(active.status).toBe("PLACED");

    await trackOk(user, at(60 + 400), { orderId: second }); // deliver it
    const fallback = await trackOk(user, at(60 + 500));
    expect(fallback.id).toBe(second);
    expect(fallback.status).toBe("DELIVERED");

    const firstAgain = await trackOk(user, at(60 + 500), { orderId: first });
    expect(firstAgain.status).toBe("CANCELLED");
  });

  it("keeps orders isolated per user and rejects bad order ids", async () => {
    const owner = await newUser();
    const stranger = await newUser();
    const orderId = await placeAt(owner, T0);

    expect(failure(await trackOrder(db, stranger.userId, { orderId, now: at(10) })).code).toBe("order_not_found");
    expect(failure(await cancelOrder(db, stranger.userId, orderId, { now: at(10) })).code).toBe("order_not_found");
    expect(failure(await trackOrder(db, stranger.userId, { now: at(10) })).code).toBe("order_not_found");
    expect(failure(await trackOrder(db, owner.userId, { orderId: "not-a-uuid", now: at(10) })).code).toBe("order_not_found");
    expect(failure(await cancelOrder(db, owner.userId, "not-a-uuid", { now: at(10) })).code).toBe("order_not_found");

    // The owner's order is unchanged by the stranger's attempts.
    const mine = await trackOk(owner, at(10), { orderId });
    expect(mine.status).toBe("PLACED");
  });
});
