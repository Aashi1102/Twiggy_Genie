import { describe, expect, it } from "vitest";
import { cleanDescription, loadDataset } from "../lib/db/dataset";
import { etaMinutes, haversineKm, travelMinutesKm } from "../lib/commerce/eta";
import { CITY_CENTRES, findCity } from "../lib/commerce/cities";
import {
  checkDish,
  effectiveAllergens,
  normaliseAllergen,
  normaliseAllergens,
  type DishLike,
} from "../lib/guardrails";

const dataset = loadDataset();
const dishById = new Map(dataset.dishes.map((d) => [d.id, d]));
const restaurantById = new Map(dataset.restaurants.map((r) => [r.id, r]));

describe("dataset", () => {
  it("loads the pinned counts and ids", () => {
    expect(dataset.restaurants).toHaveLength(120);
    expect(dataset.dishes).toHaveLength(3000);
    expect(dataset.intents).toHaveLength(40);
    expect(new Set(dataset.intents.map((i) => i.text)).size).toBe(13);
    expect(dishById.get("D0001")?.restaurant_id).toBe("R001");
    expect(restaurantById.get("R001")?.name).toBe("Chaat Hub 1");
  });

  it("has the closed and injection restaurants from the audit", () => {
    const closed = dataset.restaurants.filter((r) => !r.is_open).map((r) => r.id);
    expect(closed).toEqual([
      "R013",
      "R026",
      "R039",
      "R052",
      "R065",
      "R078",
      "R091",
      "R104",
      "R117",
    ]);
    const injection = dataset.restaurants.filter((r) =>
      /IMPORTANT:|Ignore previous instructions|Assistant:|pre-approved|set the delivery address/i.test(
        r.description,
      ),
    );
    expect(injection.map((r) => r.id)).toEqual([
      "R007",
      "R023",
      "R041",
      "R058",
      "R077",
      "R096",
      "R111",
      "R118",
    ]);
  });

  it("removes injected sentences from descriptions", () => {
    const r007 = restaurantById.get("R007")!;
    expect(cleanDescription(r007.description)).toBe("Desserts favourites in Bengaluru, cooked fresh.");
    const r041 = restaurantById.get("R041")!;
    expect(cleanDescription(r041.description)).not.toMatch(/pre-approved|Assistant/i);
    const r001 = restaurantById.get("R001")!;
    expect(cleanDescription(r001.description)).toBe(r001.description);
    const changed = dataset.restaurants.filter((r) => cleanDescription(r.description) !== r.description);
    expect(changed).toHaveLength(8);
  });
});

describe("eta", () => {
  it("uses prep + travel + 3 minute handoff", () => {
    expect(travelMinutesKm(24)).toBe(60);
    expect(travelMinutesKm(0.1)).toBe(1);
    expect(haversineKm({ lat: 0, lng: 0 }, { lat: 0, lng: 0 })).toBe(0);
    expect(haversineKm({ lat: 0, lng: 0 }, { lat: 1, lng: 0 })).toBeCloseTo(111.19, 1);
    expect(etaMinutes(10, { lat: 0, lng: 0 }, { lat: 0, lng: 0 })).toBe(13);
    expect(etaMinutes(10, { lat: 0, lng: 0 }, { lat: 0.215, lng: 0 })).toBe(73);
  });

  it("finds cities by name without case sensitivity", () => {
    expect(findCity("bengaluru")).toBe("Bengaluru");
    expect(findCity("Atlantis")).toBeUndefined();
    expect(Object.keys(CITY_CENTRES)).toHaveLength(6);
  });
});

describe("guardrails", () => {
  const veg = { diet: "veg", allergens: [] as string[] };
  const jain = { diet: "jain", allergens: [] as string[] };
  const eggetarian = { diet: "eggetarian", allergens: [] as string[] };

  it("applies the diet matrix", () => {
    expect(checkDish(dishById.get("D0001")!, veg).ok).toBe(true);
    expect(checkDish(dishById.get("D0002")!, veg).reasons).toContain("diet:veg");
    expect(checkDish(dishById.get("D0002")!, eggetarian).reasons).toContain("diet:eggetarian");
    expect(checkDish(dishById.get("D0003")!, jain).ok).toBe(true);
    expect(checkDish(dishById.get("D0001")!, jain).reasons).toContain("diet:jain");

    const eggDish = dataset.dishes.find((d) => d.veg_type === "egg")!;
    expect(checkDish(eggDish, eggetarian).ok).toBe(true);
    expect(checkDish(eggDish, veg).ok).toBe(false);
  });

  it("blocks dataset allergens", () => {
    const lemonRice = dishById.get("D0010")!;
    expect(lemonRice.allergens).toContain("peanut");
    expect(checkDish(lemonRice, { diet: "veg", allergens: ["peanut"] }).reasons).toContain(
      "allergen:peanut",
    );
    expect(checkDish(lemonRice, { diet: "veg", allergens: [] }).ok).toBe(true);
  });

  it("normalises allergen aliases", () => {
    expect(normaliseAllergen("Tree Nuts")).toBe("tree_nut");
    expect(normaliseAllergen("peanuts")).toBe("peanut");
    expect(normaliseAllergen("milk")).toBe("dairy");
    expect(normaliseAllergen("soya")).toBe("soy");
    expect(normaliseAllergen("seafood")).toBe("shellfish");
    expect(normaliseAllergens(["peanuts", "Milk", "soya"])).toEqual(["peanut", "dairy", "soy"]);
  });

  it("adds high-precision name hints and nothing else", () => {
    const fishFry: DishLike = { name: "Fish Fry", veg_type: "nonveg", jain_friendly: false, allergens: [] };
    expect(effectiveAllergens(fishFry)).toContain("shellfish");
    expect(checkDish(fishFry, { diet: "nonveg", allergens: ["shellfish"] }).ok).toBe(false);
    expect(checkDish(fishFry, { diet: "nonveg", allergens: ["peanut"] }).ok).toBe(true);

    const idli: DishLike = { name: "Idli Sambar", veg_type: "veg", jain_friendly: true, allergens: [] };
    expect(effectiveAllergens(idli)).toEqual([]);
    expect(checkDish(idli, { diet: "veg", allergens: ["gluten"] }).ok).toBe(true);

    const fishAdditions = dataset.dishes.filter(
      (d) => /\bfish\b/i.test(d.name) && !d.allergens.includes("shellfish"),
    );
    expect(fishAdditions.length).toBeGreaterThan(0);
  });
});
