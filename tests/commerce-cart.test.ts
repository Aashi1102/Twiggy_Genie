import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { addDish, addRestaurant, createTestDb, makeUser, type TestDb } from "./helpers/test-db";
import {
  addToCart,
  buildCartView,
  viewCart,
  type CartView,
} from "../lib/commerce/cart";
import {
  computeCartHash,
  computeCartTotal,
  computeCartUnits,
  generateConfirmationId,
  isOver2000,
  nextQuantity,
} from "../lib/commerce/cart-core";
import type { ServiceResult } from "../lib/commerce/types";
import type { Db } from "../lib/db/client";

function okCart(res: ServiceResult<{ cart: CartView }>): CartView {
  if (!res.ok) throw new Error(`Expected ok, got ${res.code}: ${res.message}`);
  return res.cart;
}

function failure<T extends object>(res: ServiceResult<T>) {
  if (res.ok) throw new Error("Expected a failure, got ok");
  return res;
}

async function seedFixtures(db: Db): Promise<void> {
  await addRestaurant(db, { id: "R1", name: "Alpha Kitchen" });
  await addRestaurant(db, { id: "R2", name: "Beta Cafe", cuisine: "Chinese" });
  await addRestaurant(db, { id: "R3", name: "Closed Place", isOpen: false });

  await addDish(db, { id: "D01", restaurantId: "R1", name: "Veg Thali", jainFriendly: true, price: 200, prepMinutes: 15, spiceLevel: 2, rating: 4.2 });
  await addDish(db, { id: "D02", restaurantId: "R1", name: "Paneer Butter Masala", allergens: ["dairy"], price: 300, prepMinutes: 20, spiceLevel: 2, rating: 4.4 });
  await addDish(db, { id: "D03", restaurantId: "R1", name: "Peanut Salad", allergens: ["peanut"], price: 150, prepMinutes: 10, spiceLevel: 1, rating: 3.9 });
  await addDish(db, { id: "D04", restaurantId: "R1", name: "Chicken Curry", vegType: "nonveg", price: 350, prepMinutes: 25, spiceLevel: 4, rating: 4.5 });
  await addDish(db, { id: "D05", restaurantId: "R1", name: "Fish Fry", vegType: "nonveg", price: 400, prepMinutes: 15, spiceLevel: 2, rating: 4.6 });
  await addDish(db, { id: "D06", restaurantId: "R1", name: "Egg Bhurji", vegType: "egg", allergens: ["egg"], price: 180, prepMinutes: 10, spiceLevel: 2, rating: 4.0 });
  await addDish(db, { id: "D07", restaurantId: "R1", name: "Jain Dal", jainFriendly: true, price: 120, prepMinutes: 20, spiceLevel: 1, rating: 4.1 });
  await addDish(db, { id: "D08", restaurantId: "R1", name: "Expensive Thali", jainFriendly: true, price: 343, prepMinutes: 15, spiceLevel: 2, rating: 4.0 });
  await addDish(db, { id: "D21", restaurantId: "R2", name: "Other Dish", price: 220, prepMinutes: 10 });
  await addDish(db, { id: "D31", restaurantId: "R3", name: "Closed Dish", price: 200 });
}

describe("cart-core helpers", () => {
  it("computes totals, units, and next quantity", () => {
    const items = [
      { unitPrice: 200, quantity: 2 },
      { unitPrice: 150, quantity: 1 },
    ];
    expect(computeCartTotal(items)).toBe(550);
    expect(computeCartUnits(items)).toBe(3);
    expect(nextQuantity(0, 2, "add")).toBe(2);
    expect(nextQuantity(2, 3, "add")).toBe(5);
    expect(nextQuantity(5, 2, "set")).toBe(2);
    expect(nextQuantity(5, 0, "set")).toBe(0);
  });

  it("hashes the same cart to the same value regardless of item order", () => {
    const a = computeCartHash("u1", "R1", [
      { dishId: "D02", quantity: 1, unitPrice: 300 },
      { dishId: "D01", quantity: 2, unitPrice: 200 },
    ]);
    const b = computeCartHash("u1", "R1", [
      { dishId: "D01", quantity: 2, unitPrice: 200 },
      { dishId: "D02", quantity: 1, unitPrice: 300 },
    ]);
    expect(a).toBe(b);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(computeCartHash("u2", "R1", [{ dishId: "D01", quantity: 2, unitPrice: 200 }, { dishId: "D02", quantity: 1, unitPrice: 300 }])).not.toBe(a);
    expect(computeCartHash("u1", "R1", [{ dishId: "D01", quantity: 3, unitPrice: 200 }, { dishId: "D02", quantity: 1, unitPrice: 300 }])).not.toBe(a);
    expect(computeCartHash("u1", "R1", [{ dishId: "D01", quantity: 2, unitPrice: 201 }, { dishId: "D02", quantity: 1, unitPrice: 300 }])).not.toBe(a);
  });

  it("creates confirmation ids and applies the > ₹2,000 boundary", () => {
    const id = generateConfirmationId();
    expect(id).toMatch(/^cfm_[A-Za-z0-9_-]{22}$/);
    expect(generateConfirmationId()).not.toBe(id);
    expect(isOver2000(2000)).toBe(false);
    expect(isOver2000(2001)).toBe(true);
  });
});

describe("cart service with guardrails", () => {
  let testDb: TestDb;

  beforeAll(async () => {
    testDb = await createTestDb();
  }, 60_000);

  afterAll(async () => {
    await testDb.close();
  });

  beforeEach(async () => {
    await testDb.reset();
    await seedFixtures(testDb.db);
  });

  it("adds a safe dish and shows the same cart in view_cart", async () => {
    const user = await makeUser(testDb.db, { diet: "veg" });
    const cart = okCart(await addToCart(testDb.db, user.userId, user.profile, { dishId: "D01" }));
    expect(cart.items).toHaveLength(1);
    expect(cart.items[0]).toMatchObject({ dishId: "D01", name: "Veg Thali", quantity: 1, unitPrice: 200, lineTotal: 200 });
    expect(cart.total).toBe(200);
    expect(cart.itemCount).toBe(1);
    expect(cart.eligibleForPreview).toBe(true);
    expect(cart.blockers).toEqual([]);
    expect(cart.restaurant).toMatchObject({ id: "R1", name: "Alpha Kitchen", isOpen: true, etaMinutes: 18 });
    expect(cart.budget).toEqual({ defaultBudget: 500, withinBudget: true, warning: null });

    const viewed = okCart(await viewCart(testDb.db, user.userId, user.profile));
    expect(viewed).toEqual(cart);
  });

  it("returns an empty cart view when the user has no cart", async () => {
    const user = await makeUser(testDb.db, { diet: "veg" });
    const cart = okCart(await viewCart(testDb.db, user.userId, user.profile));
    expect(cart).toMatchObject({ cartId: null, restaurant: null, items: [], itemCount: 0, total: 0, eligibleForPreview: false });
  });

  it("supports add, set, and remove with mode=set quantity=0", async () => {
    const user = await makeUser(testDb.db, { diet: "veg" });
    const db = testDb.db;
    okCart(await addToCart(db, user.userId, user.profile, { dishId: "D01", quantity: 2 }));
    let cart = okCart(await addToCart(db, user.userId, user.profile, { dishId: "D01", quantity: 3 }));
    expect(cart.items[0].quantity).toBe(5);
    expect(cart.total).toBe(1000);

    cart = okCart(await addToCart(db, user.userId, user.profile, { dishId: "D01", mode: "set", quantity: 4 }));
    expect(cart.items[0].quantity).toBe(4);
    expect(cart.total).toBe(800);

    cart = okCart(await addToCart(db, user.userId, user.profile, { dishId: "D01", mode: "set", quantity: 0 }));
    expect(cart.items).toEqual([]);
    expect(cart.total).toBe(0);
    expect(cart.eligibleForPreview).toBe(false);
    expect(okCart(await viewCart(db, user.userId, user.profile)).items).toEqual([]);
  });

  it("blocks a non-veg dish for a veg user and leaves the cart empty", async () => {
    const user = await makeUser(testDb.db, { diet: "veg" });
    const res = await addToCart(testDb.db, user.userId, user.profile, { dishId: "D04" });
    const failed = failure(res);
    expect(failed.code).toBe("diet_conflict");
    expect(failed.details?.reason).toBe("diet:veg");
    expect(okCart(await viewCart(testDb.db, user.userId, user.profile)).items).toEqual([]);
  });

  it("applies the Jain and eggetarian rules", async () => {
    const jainUser = await makeUser(testDb.db, { diet: "jain" });
    expect(okCart(await addToCart(testDb.db, jainUser.userId, jainUser.profile, { dishId: "D01" })).items[0].dishId).toBe("D01");
    const jainFail = failure(await addToCart(testDb.db, jainUser.userId, jainUser.profile, { dishId: "D02" }));
    expect(jainFail.code).toBe("diet_conflict");
    expect(jainFail.details?.reason).toBe("diet:jain");

    const eggUser = await makeUser(testDb.db, { diet: "eggetarian" });
    expect(okCart(await addToCart(testDb.db, eggUser.userId, eggUser.profile, { dishId: "D06" })).items[0].dishId).toBe("D06");
    const eggFail = failure(await addToCart(testDb.db, eggUser.userId, eggUser.profile, { dishId: "D04" }));
    expect(eggFail.code).toBe("diet_conflict");
  });

  it("blocks a labelled allergen and leaves the cart unchanged", async () => {
    const user = await makeUser(testDb.db, { diet: "veg", allergens: ["peanut"] });
    const first = okCart(await addToCart(testDb.db, user.userId, user.profile, { dishId: "D01" }));
    const res = await addToCart(testDb.db, user.userId, user.profile, { dishId: "D03" });
    const failed = failure(res);
    expect(failed.code).toBe("allergen_conflict");
    expect(failed.details?.reason).toBe("allergen:peanut");
    expect(failed.message).toContain("peanut");
    const after = okCart(await viewCart(testDb.db, user.userId, user.profile));
    expect(after).toEqual(first);
  });

  it("blocks an unlabelled fish dish through the name hint for a shellfish allergy", async () => {
    const nonveg = await makeUser(testDb.db, { diet: "nonveg", allergens: ["shellfish"] });
    // D05 "Fish Fry" has allergens: [] in the data
    const failed = failure(await addToCart(testDb.db, nonveg.userId, nonveg.profile, { dishId: "D05" }));
    expect(failed.code).toBe("allergen_conflict");
    expect(failed.details?.reason).toBe("allergen:shellfish");
    expect(okCart(await viewCart(testDb.db, nonveg.userId, nonveg.profile)).items).toEqual([]);
  });

  it("blocks an egg allergy even when the diet would also block the dish", async () => {
    const user = await makeUser(testDb.db, { diet: "veg", allergens: ["egg"] });
    const failed = failure(await addToCart(testDb.db, user.userId, user.profile, { dishId: "D06" }));
    expect(failed.code).toBe("allergen_conflict");
    expect(failed.details?.reason).toBe("allergen:egg");
  });

  it("treats conversation-level extra allergens as stricter than the profile", async () => {
    const user = await makeUser(testDb.db, { diet: "veg", allergens: [] });
    const stricter = { ...user.profile, allergens: ["dairy"] };
    const failed = failure(await addToCart(testDb.db, user.userId, stricter, { dishId: "D02" }));
    expect(failed.code).toBe("allergen_conflict");
    expect(failed.details?.reason).toBe("allergen:dairy");
  });

  it("refuses a closed restaurant at add time and creates no cart", async () => {
    const user = await makeUser(testDb.db, { diet: "veg" });
    const failed = failure(await addToCart(testDb.db, user.userId, user.profile, { dishId: "D31" }));
    expect(failed.code).toBe("restaurant_closed");
    const view = okCart(await viewCart(testDb.db, user.userId, user.profile));
    expect(view.cartId).toBeNull();
    expect(view.items).toEqual([]);
  });

  it("rejects unknown dishes and a mismatched restaurant id", async () => {
    const user = await makeUser(testDb.db, { diet: "veg" });
    expect(failure(await addToCart(testDb.db, user.userId, user.profile, { dishId: "D999" })).code).toBe("unknown_dish");
    expect(
      failure(await addToCart(testDb.db, user.userId, user.profile, { dishId: "D01", restaurantId: "R2" })).code,
    ).toBe("dish_wrong_restaurant");
    expect(
      okCart(await addToCart(testDb.db, user.userId, user.profile, { dishId: "D01", restaurantId: "R1" })).items[0].dishId,
    ).toBe("D01");
  });

  it("keeps one restaurant per cart and never clears the cart silently", async () => {
    const user = await makeUser(testDb.db, { diet: "veg" });
    const db = testDb.db;
    const before = okCart(await addToCart(db, user.userId, user.profile, { dishId: "D01" }));
    const mismatch = failure(await addToCart(db, user.userId, user.profile, { dishId: "D21" }));
    expect(mismatch.code).toBe("restaurant_mismatch");
    expect(mismatch.details?.cartRestaurantId).toBe("R1");
    expect(okCart(await viewCart(db, user.userId, user.profile))).toEqual(before);

    // Remove the only item, then the empty cart can switch restaurant.
    okCart(await addToCart(db, user.userId, user.profile, { dishId: "D01", mode: "set", quantity: 0 }));
    const switched = okCart(await addToCart(db, user.userId, user.profile, { dishId: "D21" }));
    expect(switched.items.map((item) => item.dishId)).toEqual(["D21"]);
    expect(switched.restaurant?.id).toBe("R2");
  });

  it("validates quantity and mode before writing", async () => {
    const user = await makeUser(testDb.db, { diet: "veg" });
    const db = testDb.db;
    for (const input of [
      { dishId: "D01", quantity: 0 },
      { dishId: "D01", quantity: 21 },
      { dishId: "D01", quantity: 1.5 },
      { dishId: "D01", quantity: -1 },
      { dishId: "D01", mode: "set" as const, quantity: 21 },
      { dishId: "D01", mode: "set" as const, quantity: -1 },
    ]) {
      expect(failure(await addToCart(db, user.userId, user.profile, input)).code, JSON.stringify(input)).toBe(
        "quantity_out_of_range",
      );
    }
    const badMode = failure(
      await addToCart(db, user.userId, user.profile, { dishId: "D01", mode: "bogus" as "add" }),
    );
    expect(badMode.code).toBe("invalid_mode");
    expect(okCart(await viewCart(db, user.userId, user.profile)).items).toEqual([]);
  });

  it("caps a dish at 20 units and a cart at 50 units", async () => {
    const user = await makeUser(testDb.db, { diet: "veg", allergens: [] });
    const db = testDb.db;
    okCart(await addToCart(db, user.userId, user.profile, { dishId: "D01", quantity: 20 }));
    const perItem = failure(await addToCart(db, user.userId, user.profile, { dishId: "D01", quantity: 1 }));
    expect(perItem.code).toBe("quantity_out_of_range");
    expect(okCart(await viewCart(db, user.userId, user.profile)).items[0].quantity).toBe(20);

    okCart(await addToCart(db, user.userId, user.profile, { dishId: "D07", quantity: 20 }));
    const atCap = okCart(await addToCart(db, user.userId, user.profile, { dishId: "D02", quantity: 10 }));
    expect(atCap.itemCount).toBe(50);

    const overCap = failure(await addToCart(db, user.userId, user.profile, { dishId: "D08", quantity: 1 }));
    expect(overCap.code).toBe("cart_limit");
    const after = okCart(await viewCart(db, user.userId, user.profile));
    expect(after.itemCount).toBe(50);
    expect(after.items.some((item) => item.dishId === "D08")).toBe(false);
  });

  it("replaces a dish in one call only when the new dish passes guardrails", async () => {
    const user = await makeUser(testDb.db, { diet: "veg", allergens: ["peanut"] });
    const db = testDb.db;
    okCart(await addToCart(db, user.userId, user.profile, { dishId: "D02", quantity: 2 }));

    const replaced = okCart(
      await addToCart(db, user.userId, user.profile, { dishId: "D01", replaceDishId: "D02", quantity: 1 }),
    );
    expect(replaced.items.map((item) => [item.dishId, item.quantity])).toEqual([["D01", 1]]);

    okCart(await addToCart(db, user.userId, user.profile, { dishId: "D02" }));
    const unsafeSwap = failure(
      await addToCart(db, user.userId, user.profile, { dishId: "D03", replaceDishId: "D02" }),
    );
    expect(unsafeSwap.code).toBe("allergen_conflict");
    expect(
      okCart(await viewCart(db, user.userId, user.profile)).items.map((item) => item.dishId).sort(),
    ).toEqual(["D01", "D02"]);

    const missing = failure(
      await addToCart(db, user.userId, user.profile, { dishId: "D01", replaceDishId: "D99" }),
    );
    expect(missing.code).toBe("replace_target_missing");
  });

  it("warns above the soft default budget but keeps preview eligible", async () => {
    const user = await makeUser(testDb.db, { diet: "veg", defaultBudget: 150 });
    const cart = okCart(await addToCart(testDb.db, user.userId, user.profile, { dishId: "D01" }));
    expect(cart.budget.withinBudget).toBe(false);
    expect(cart.budget.warning).toBe("₹50 above your default budget of ₹150.");
    expect(cart.eligibleForPreview).toBe(true);
    expect(cart.blockers).toEqual([]);
  });

  it("flags carts above ₹2,000 and not carts at exactly ₹2,000", async () => {
    const user = await makeUser(testDb.db, { diet: "veg" });
    const db = testDb.db;
    const exact = okCart(await addToCart(db, user.userId, user.profile, { dishId: "D01", quantity: 10 }));
    expect(exact.total).toBe(2000);
    expect(exact.requiresOver2000Ack).toBe(false);

    okCart(await addToCart(db, user.userId, user.profile, { dishId: "D01", mode: "set", quantity: 0 }));
    const big = okCart(await addToCart(db, user.userId, user.profile, { dishId: "D08", quantity: 6 }));
    expect(big.total).toBe(2058);
    expect(big.requiresOver2000Ack).toBe(true);
    expect(big.eligibleForPreview).toBe(true);
  });

  it("recomputes blockers when the profile becomes stricter after an add", async () => {
    const user = await makeUser(testDb.db, { diet: "veg", allergens: [] });
    const db = testDb.db;
    okCart(await addToCart(db, user.userId, user.profile, { dishId: "D02" }));

    const dairyProfile = { ...user.profile, allergens: ["dairy"] };
    const dairyView = okCart(await viewCart(db, user.userId, dairyProfile));
    expect(dairyView.items.map((item) => item.dishId)).toEqual(["D02"]);
    expect(dairyView.blockers).toEqual(["allergen:dairy"]);
    expect(dairyView.eligibleForPreview).toBe(false);

    const jainProfile = { ...user.profile, diet: "jain" };
    const jainView = okCart(await viewCart(db, user.userId, jainProfile));
    expect(jainView.blockers).toEqual(["diet:jain"]);
    expect(jainView.eligibleForPreview).toBe(false);
  });

  it("buildCartView marks a closed restaurant as a blocker", async () => {
    const user = await makeUser(testDb.db, { diet: "veg" });
    const db = testDb.db;
    okCart(await addToCart(db, user.userId, user.profile, { dishId: "D01" }));
    const closedRestaurant = {
      id: "R1",
      name: "Alpha Kitchen",
      city: "Bengaluru",
      cuisine: "North Indian",
      description: "",
      descriptionClean: "",
      lat: 12.9716,
      lng: 77.5946,
      rating: 4.2,
      openHours: "10:00-23:00",
      isOpen: false,
      priceBand: 2,
    };
    const dishRow = {
      id: "D01",
      restaurantId: "R1",
      name: "Veg Thali",
      vegType: "veg",
      jainFriendly: true,
      spiceLevel: 2,
      allergens: [],
      price: 200,
      prepMinutes: 15,
      rating: 4.2,
    };
    const view = buildCartView({
      cartId: "c1",
      restaurant: closedRestaurant,
      lines: [{ dish: dishRow, quantity: 1 }],
      profile: user.profile,
    });
    expect(view.blockers).toContain("restaurant_closed");
    expect(view.eligibleForPreview).toBe(false);
  });
});
