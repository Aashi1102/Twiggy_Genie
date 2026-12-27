import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  EMPTY_PREFERENCES,
  loadPreferences,
  matchFavourites,
} from "../lib/agent/preferences";
import { addToCart } from "../lib/commerce/cart";
import { cancelOrder, placeOrder, previewOrder } from "../lib/commerce/orders";
import type { CommerceProfile } from "../lib/commerce/types";
import type { Db } from "../lib/db/client";
import { addDish, addRestaurant, createTestDb, makeUser, type TestDb } from "./helpers/test-db";

describe("preference memory (last 20 non-cancelled orders)", () => {
  let testDb: TestDb;
  let db: Db;

  async function placeDish(userId: string, profile: CommerceProfile, dishId: string): Promise<string> {
    const added = await addToCart(db, userId, profile, { dishId });
    if (!added.ok) throw new Error(added.message);
    const preview = await previewOrder(db, userId, profile, {});
    if (!preview.ok) throw new Error(preview.message);
    const placed = await placeOrder(db, userId, profile, preview.preview.confirmationId ?? "");
    if (!placed.ok) throw new Error(placed.message);
    return placed.order.id;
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
    await addRestaurant(db, { id: "R1", name: "Alpha Kitchen" });
    await addRestaurant(db, { id: "R2", name: "Beta Cafe", cuisine: "Chinese" });
    await addRestaurant(db, { id: "R3", name: "Gamma Grill" });
    await addDish(db, { id: "D01", restaurantId: "R1", name: "Veg Thali", price: 200 });
    await addDish(db, { id: "D02", restaurantId: "R1", name: "Dal Royale", price: 150 });
    await addDish(db, { id: "D21", restaurantId: "R2", name: "Veg Noodles", price: 220 });
    await addDish(db, { id: "D31", restaurantId: "R3", name: "Grill Platter", price: 300 });
  });

  it("returns empty preferences for a user with no orders", async () => {
    const user = await makeUser(db, {});
    expect(await loadPreferences(db, user.userId)).toEqual(EMPTY_PREFERENCES);
  });

  it("counts favourite restaurants and dishes and ignores cancelled orders", async () => {
    const user = await makeUser(db, {});

    await placeDish(user.userId, user.profile, "D01"); // R1 / Veg Thali
    await placeDish(user.userId, user.profile, "D02"); // R1 / Dal Royale
    await placeDish(user.userId, user.profile, "D02"); // R1 / Dal Royale again

    // A cancelled order must not count toward favourites.
    const cancelledOrderId = await placeDish(user.userId, user.profile, "D21"); // R2 / Veg Noodles
    const cancelled = await cancelOrder(db, user.userId, cancelledOrderId);
    expect(cancelled.ok).toBe(true);

    const preferences = await loadPreferences(db, user.userId);
    expect(preferences.orderCount).toBe(3);
    expect(preferences.usualRestaurant).toEqual({ id: "R1", name: "Alpha Kitchen", count: 3 });
    expect(preferences.usualDish).toEqual({ id: "D02", name: "Dal Royale", count: 2 });
    expect(preferences.restaurants.map((item) => item.id)).toEqual(["R1"]);
    expect(preferences.dishes).toEqual([
      { id: "D02", name: "Dal Royale", count: 2 },
      { id: "D01", name: "Veg Thali", count: 1 },
    ]);
  });

  it("counts a dish once per order even with a larger quantity", async () => {
    const user = await makeUser(db, {});
    const added = await addToCart(db, user.userId, user.profile, { dishId: "D01", quantity: 3 });
    expect(added.ok).toBe(true);
    const preview = await previewOrder(db, user.userId, user.profile, {});
    if (!preview.ok) throw new Error(preview.message);
    const placed = await placeOrder(db, user.userId, user.profile, preview.preview.confirmationId ?? "");
    expect(placed.ok).toBe(true);

    const preferences = await loadPreferences(db, user.userId);
    expect(preferences.usualDish).toEqual({ id: "D01", name: "Veg Thali", count: 1 });
  });

  it("matches favourite names and usual phrases in the user's text", async () => {
    const user = await makeUser(db, {});
    await placeDish(user.userId, user.profile, "D02");
    const preferences = await loadPreferences(db, user.userId);

    expect(matchFavourites(preferences, "my usual")).toEqual({
      restaurantIds: [],
      dishIds: [],
      matched: false,
      mentionsUsual: true,
    });

    const both = matchFavourites(preferences, "order Dal Royale from Alpha Kitchen again");
    expect(both.restaurantIds).toEqual(["R1"]);
    expect(both.dishIds).toEqual(["D02"]);
    expect(both.matched).toBe(true);
    expect(both.mentionsUsual).toBe(true);

    const unrelated = matchFavourites(preferences, "something spicy under 300");
    expect(unrelated).toEqual({
      restaurantIds: [],
      dishIds: [],
      matched: false,
      mentionsUsual: false,
    });
  });
});
