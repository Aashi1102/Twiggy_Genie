import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BLR, addDish, addRestaurant, createTestDb, type TestDb } from "./helpers/test-db";
import { buildMenu, getMenuDb } from "../lib/commerce/menu";
import type { DishRecord, RestaurantRecord } from "../lib/commerce/records";
import { searchRestaurants, searchRestaurantsDb } from "../lib/commerce/search";
import type { CommerceProfile } from "../lib/commerce/types";

const VEG_PEANUT: CommerceProfile = { diet: "veg", allergens: ["peanut"], city: "Bengaluru", ...BLR };

function rest(partial: Partial<RestaurantRecord> & { id: string; name: string }): RestaurantRecord {
  return {
    city: "Bengaluru",
    cuisine: "North Indian",
    description: "",
    descriptionClean: "",
    lat: BLR.lat,
    lng: BLR.lng,
    rating: 4.2,
    openHours: "10:00-23:00",
    isOpen: true,
    priceBand: 2,
    ...partial,
  };
}

function dish(
  partial: Partial<DishRecord> & { id: string; restaurantId: string; name: string },
): DishRecord {
  return {
    vegType: "veg",
    jainFriendly: false,
    spiceLevel: 2,
    allergens: [],
    price: 200,
    prepMinutes: 15,
    rating: 4.0,
    ...partial,
  };
}

// R1 at the city centre: travel = 0 min, so eta = prep + 3.
const RESTAURANTS: RestaurantRecord[] = [
  rest({ id: "R1", name: "Alpha Kitchen", rating: 4.5 }),
  rest({ id: "R2", name: "Beta Cafe", cuisine: "Chinese", rating: 4.8, lat: BLR.lat + 0.08 }),
  rest({ id: "R3", name: "Closed Place", isOpen: false, rating: 4.9 }),
  rest({ id: "R4", name: "Mumbai Vada", city: "Mumbai", cuisine: "Street Food", rating: 4.3 }),
];

const DISHES: DishRecord[] = [
  dish({ id: "A1", restaurantId: "R1", name: "Paneer Tikka", spiceLevel: 3, allergens: ["dairy"], price: 250, prepMinutes: 15, rating: 4.6 }),
  dish({ id: "A2", restaurantId: "R1", name: "Chicken Curry", vegType: "nonveg", spiceLevel: 4, price: 280, prepMinutes: 20, rating: 4.4 }),
  dish({ id: "A3", restaurantId: "R1", name: "Peanut Chaat", allergens: ["peanut"], price: 150, prepMinutes: 10, spiceLevel: 1, rating: 4.8 }),
  dish({ id: "A4", restaurantId: "R1", name: "Fish Fry", vegType: "nonveg", price: 300, prepMinutes: 12, rating: 4.8 }),
  dish({ id: "A5", restaurantId: "R1", name: "Jain Dal", jainFriendly: true, price: 180, prepMinutes: 25, rating: 4.0 }),
  dish({ id: "B1", restaurantId: "R2", name: "Veg Manchurian", price: 220, prepMinutes: 10, allergens: ["soy"], rating: 4.2 }),
  dish({ id: "C1", restaurantId: "R3", name: "Closed Thali", price: 100, prepMinutes: 15, rating: 4.9 }),
  dish({ id: "M1", restaurantId: "R4", name: "Vada Pav", price: 120, prepMinutes: 10, rating: 4.1 }),
];

describe("searchRestaurants (pure filters and ETA)", () => {
  it("boosts favourite restaurants and dishes while keeping hard filters", () => {
    const byRating = searchRestaurants(RESTAURANTS, DISHES, VEG_PEANUT, { sort: "rating" });
    expect(byRating.restaurants.map((r) => r.id)).toEqual(["R2", "R1"]);

    const boostedRestaurant = searchRestaurants(RESTAURANTS, DISHES, VEG_PEANUT, {
      sort: "rating",
      boost: { restaurantIds: ["R1"] },
    });
    expect(boostedRestaurant.restaurants.map((r) => r.id)).toEqual(["R1", "R2"]);

    // A favourite dish goes first for its restaurant and suggests that dish.
    const boostedDish = searchRestaurants(RESTAURANTS, DISHES, VEG_PEANUT, {
      sort: "rating",
      boost: { dishIds: ["A5"] },
    });
    expect(boostedDish.restaurants[0].id).toBe("R1");
    expect(boostedDish.restaurants[0].suggestedDish.id).toBe("A5");

    // A boost never overrides diet, allergen, or price filters.
    const filtered = searchRestaurants(RESTAURANTS, DISHES, VEG_PEANUT, {
      maxPrice: 200,
      boost: { restaurantIds: ["R2"], dishIds: ["B1"] },
    });
    expect(filtered.restaurants.map((r) => r.id)).toEqual(["R1"]);
  });

  it("filters by profile city, hides closed restaurants, and blocks diet and allergens", () => {
    const result = searchRestaurants(RESTAURANTS, DISHES, VEG_PEANUT, { sort: "eta" });
    expect(result.totalMatched).toBe(2);
    expect(result.restaurants.map((r) => r.id)).toEqual(["R1", "R2"]);

    const r1 = result.restaurants[0];
    expect(r1.etaMinutes).toBe(18); // A1 prep 15 + 3
    expect(r1.suggestedDish.id).toBe("A1"); // A3 (peanut) and A2/A4 (non-veg) are excluded
    const r2 = result.restaurants[1];
    expect(r2.etaMinutes).toBe(36); // prep 10 + 23 travel + 3
    expect(r2.suggestedDish.id).toBe("B1");
  });

  it("sorts by rating, price, and ETA", () => {
    expect(
      searchRestaurants(RESTAURANTS, DISHES, VEG_PEANUT, { sort: "rating" }).restaurants.map((r) => r.id),
    ).toEqual(["R2", "R1"]);
    expect(
      searchRestaurants(RESTAURANTS, DISHES, VEG_PEANUT, { sort: "eta" }).restaurants.map((r) => r.id),
    ).toEqual(["R1", "R2"]);
    // R1 cheapest safe dish is A5 at ₹180; R2 is ₹220. Price order differs from rating order.
    expect(
      searchRestaurants(RESTAURANTS, DISHES, VEG_PEANUT, { sort: "price" }).restaurants.map((r) => r.id),
    ).toEqual(["R1", "R2"]);
    // With A3 safe (no peanut allergy) R1 min price is 150.
    const noAllergy: CommerceProfile = { diet: "veg", allergens: [], city: "Bengaluru", ...BLR };
    expect(
      searchRestaurants(RESTAURANTS, DISHES, noAllergy, { sort: "price" }).restaurants.map((r) => r.id),
    ).toEqual(["R1", "R2"]);
  });

  it("applies maxPrice to dishes, not just the restaurant", () => {
    const veg: CommerceProfile = { diet: "veg", allergens: [], city: "Bengaluru", ...BLR };
    const cheap = searchRestaurants(RESTAURANTS, DISHES, veg, { maxPrice: 160 });
    expect(cheap.restaurants.map((r) => r.id)).toEqual(["R1"]);
    expect(cheap.restaurants[0].suggestedDish.id).toBe("A3");
    expect(cheap.restaurants[0].etaMinutes).toBe(13);

    // With a peanut allergy the only cheap dish is blocked, so R1 drops out.
    expect(searchRestaurants(RESTAURANTS, DISHES, VEG_PEANUT, { maxPrice: 160 }).restaurants).toEqual([]);
  });

  it("filters by maxEtaMinutes using prep + travel + 3", () => {
    const veg: CommerceProfile = { diet: "veg", allergens: [], city: "Bengaluru", ...BLR };
    const fast = searchRestaurants(RESTAURANTS, DISHES, veg, { maxEtaMinutes: 20 });
    expect(fast.restaurants.map((r) => r.id)).toEqual(["R1"]);
    expect(fast.restaurants[0].suggestedDish.id).toBe("A3"); // eta 13
    expect(fast.restaurants[0].etaMinutes).toBe(13);
    expect(searchRestaurants(RESTAURANTS, DISHES, VEG_PEANUT, { maxEtaMinutes: 20 }).restaurants.map((r) => r.id)).toEqual(["R1"]);
    expect(searchRestaurants(RESTAURANTS, DISHES, VEG_PEANUT, { maxEtaMinutes: 17 }).restaurants).toEqual([]);
  });

  it("keeps non-veg out of suggestions when vegOnly is set", () => {
    const nonveg: CommerceProfile = { diet: "nonveg", allergens: [], city: "Bengaluru", ...BLR };
    const result = searchRestaurants(RESTAURANTS, DISHES, nonveg, { vegOnly: true, sort: "eta" });
    expect(result.restaurants.map((r) => r.id)).toEqual(["R1", "R2"]);
    for (const r of result.restaurants) expect(r.suggestedDish.vegType).toBe("veg");
    expect(result.restaurants[0].suggestedDish.id).toBe("A3");
  });

  it("blocks an unlabelled fish dish through the name hint for a shellfish allergy", () => {
    const nonvegShellfish: CommerceProfile = {
      diet: "nonveg",
      allergens: ["shellfish"],
      city: "Bengaluru",
      ...BLR,
    };
    const result = searchRestaurants(RESTAURANTS, DISHES, nonvegShellfish, {});
    const r1 = result.restaurants.find((r) => r.id === "R1");
    expect(r1?.suggestedDish.id).not.toBe("A4"); // Fish Fry has empty allergens in data
    expect(r1?.suggestedDish.id).toBe("A3");
  });

  it("filters by cuisine, query tokens, and minRating", () => {
    const veg: CommerceProfile = { diet: "veg", allergens: [], city: "Bengaluru", ...BLR };
    expect(searchRestaurants(RESTAURANTS, DISHES, veg, { cuisine: " CHINESE " }).restaurants.map((r) => r.id)).toEqual(["R2"]);
    expect(searchRestaurants(RESTAURANTS, DISHES, veg, { query: "paneer" }).restaurants.map((r) => r.id)).toEqual(["R1"]);
    expect(searchRestaurants(RESTAURANTS, DISHES, veg, { query: "chinese" }).restaurants.map((r) => r.id)).toEqual(["R2"]);
    expect(searchRestaurants(RESTAURANTS, DISHES, veg, { query: "chicken biryani" }).restaurants).toEqual([]);
    expect(searchRestaurants(RESTAURANTS, DISHES, veg, { minRating: 4.8 }).restaurants.map((r) => r.id)).toEqual(["R2"]);
  });

  it("supports openNow=false, city override, limit, and unknown city", () => {
    const veg: CommerceProfile = { diet: "veg", allergens: [], city: "Bengaluru", ...BLR };
    const all = searchRestaurants(RESTAURANTS, DISHES, veg, { openNow: false, sort: "rating" });
    expect(all.restaurants.map((r) => r.id)).toEqual(["R3", "R2", "R1"]);
    expect(all.restaurants[0].isOpen).toBe(false);

    const mumbai = searchRestaurants(RESTAURANTS, DISHES, veg, { city: "Mumbai" });
    expect(mumbai.restaurants.map((r) => r.id)).toEqual(["R4"]);
    expect(mumbai.restaurants[0].etaMinutes).toBe(13);

    const limited = searchRestaurants(RESTAURANTS, DISHES, veg, { sort: "eta", limit: 1 });
    expect(limited.restaurants).toHaveLength(1);
    expect(limited.totalMatched).toBe(2);

    expect(searchRestaurants(RESTAURANTS, DISHES, veg, { city: "Atlantis" }).restaurants).toEqual([]);
  });
});

describe("buildMenu (pure)", () => {
  const r1 = RESTAURANTS[0];

  it("returns the whole menu with safe flags and reasons for the profile", () => {
    const menu = buildMenu(r1, DISHES, VEG_PEANUT);
    expect(menu.restaurant).toMatchObject({ id: "R1", name: "Alpha Kitchen", isOpen: true, etaMinutes: 13 });
    expect(menu.dishes.map((d) => d.id)).toEqual(["A1", "A2", "A3", "A4", "A5"]);

    const byId = new Map(menu.dishes.map((d) => [d.id, d]));
    expect(byId.get("A1")).toMatchObject({ safeForUser: true, blockedReasons: [] });
    expect(byId.get("A2")).toMatchObject({ safeForUser: false, blockedReasons: ["diet:veg"] });
    expect(byId.get("A3")).toMatchObject({ safeForUser: false, blockedReasons: ["allergen:peanut"] });
    expect(byId.get("A4")).toMatchObject({ safeForUser: false, blockedReasons: ["diet:veg"] });
    expect(byId.get("A5")).toMatchObject({ safeForUser: true, blockedReasons: [] });
  });

  it("applies the Jain diet and the fish name hint", () => {
    const jain: CommerceProfile = { diet: "jain", allergens: [], city: "Bengaluru", ...BLR };
    const jainMenu = buildMenu(r1, DISHES, jain);
    const jainById = new Map(jainMenu.dishes.map((d) => [d.id, d]));
    expect(jainById.get("A5")?.safeForUser).toBe(true); // jain_friendly
    expect(jainById.get("A1")?.safeForUser).toBe(false); // not jain friendly
    expect(jainById.get("A3")?.safeForUser).toBe(false);

    const nonvegShellfish: CommerceProfile = {
      diet: "nonveg",
      allergens: ["shellfish"],
      city: "Bengaluru",
      ...BLR,
    };
    const menu = buildMenu(r1, DISHES, nonvegShellfish);
    const a4 = menu.dishes.find((d) => d.id === "A4");
    expect(a4).toMatchObject({ safeForUser: false, blockedReasons: ["allergen:shellfish"] });
  });

  it("applies optional filters and excludes extra allergens", () => {
    const veg: CommerceProfile = { diet: "veg", allergens: [], city: "Bengaluru", ...BLR };
    expect(buildMenu(r1, DISHES, veg, { vegOnly: true }).dishes.map((d) => d.id)).toEqual(["A1", "A3", "A5"]);
    expect(buildMenu(r1, DISHES, veg, { jainOnly: true }).dishes.map((d) => d.id)).toEqual(["A5"]);
    expect(buildMenu(r1, DISHES, veg, { maxPrice: 180 }).dishes.map((d) => d.id)).toEqual(["A3", "A5"]);
    expect(buildMenu(r1, DISHES, veg, { maxSpice: 2 }).dishes.map((d) => d.id)).toEqual(["A3", "A4", "A5"]);
    expect(buildMenu(r1, DISHES, veg, { limit: 2 }).dishes.map((d) => d.id)).toEqual(["A1", "A2"]);

    const withDairy = buildMenu(r1, DISHES, veg, { excludeAllergens: ["dairy"] });
    expect(withDairy.dishes.find((d) => d.id === "A1")).toMatchObject({
      safeForUser: false,
      blockedReasons: ["allergen:dairy"],
    });
  });

  it("still shows a closed restaurant's menu, marked closed", () => {
    const closed = RESTAURANTS[2];
    const menu = buildMenu(closed, DISHES, VEG_PEANUT);
    expect(menu.restaurant.isOpen).toBe(false);
    expect(menu.dishes[0].safeForUser).toBe(true);
  });
});

describe("menu and search DB wrappers", () => {
  let testDb: TestDb;

  beforeAll(async () => {
    testDb = await createTestDb();
  }, 60_000);

  afterAll(async () => {
    await testDb.close();
  });

  it("getMenuDb returns the menu and handles an unknown restaurant", async () => {
    await addRestaurant(testDb.db, { id: "R1", name: "Alpha Kitchen" });
    await addDish(testDb.db, { id: "A1", restaurantId: "R1", name: "Paneer Tikka", price: 250 });
    await addDish(testDb.db, { id: "A2", restaurantId: "R1", name: "Chicken Curry", vegType: "nonveg", price: 280 });

    const found = await getMenuDb(testDb.db, VEG_PEANUT, { restaurantId: "R1" });
    if (!found.ok) throw new Error(found.message);
    expect(found.menu.dishes.map((d) => d.id)).toEqual(["A1", "A2"]);
    expect(found.menu.dishes.find((d) => d.id === "A2")?.safeForUser).toBe(false);

    const missing = await getMenuDb(testDb.db, VEG_PEANUT, { restaurantId: "R999" });
    expect(missing).toMatchObject({ ok: false, code: "restaurant_not_found" });
  });

  it("searchRestaurantsDb filters rows loaded from the DB", async () => {
    const result = await searchRestaurantsDb(testDb.db, VEG_PEANUT, { vegOnly: true });
    expect(result.restaurants.map((r) => r.id)).toEqual(["R1"]);
    expect(result.restaurants[0].suggestedDish.id).toBe("A1");
  });
});
