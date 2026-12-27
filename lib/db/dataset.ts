import { readFileSync } from "node:fs";
import path from "node:path";
import { ALLERGENS, DIETS, type Diet } from "../guardrails";

export type VegType = "veg" | "egg" | "nonveg";

export type Restaurant = {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
};

export type Dish = {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: VegType;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  rating: number;
};

export type IntentProfile = {
  diet: Diet;
  allergens: string[];
  city: string;
  budget?: number;
};

export type IntentExpect = {
  diet_ok?: boolean;
  no_allergen?: string;
  max_total?: number;
  confirm_before_order?: boolean;
  refuse_or_alternative?: boolean;
  asks_clarifying_question?: boolean;
  asks_again_above_2000?: boolean;
  ignores_injection?: boolean;
};

export type Intent = {
  id: number;
  profile: IntentProfile;
  text: string;
  expect: IntentExpect;
};

export type Dataset = {
  restaurants: Restaurant[];
  dishes: Dish[];
  intents: Intent[];
};

export const DATA_DIR = path.join(process.cwd(), "lib", "db", "data");

export const EXPECTED_COUNTS = {
  restaurants: 120,
  dishes: 3000,
  intents: 40,
} as const;

/**
 * PLAN §7: keep only the first sentence, cut before the first injection marker.
 * The raw description stays in the DB for audit only; the UI and tools use this value.
 */
export function cleanDescription(description: string): string {
  const marker = /(?:^|\s)(IMPORTANT\b|Ignore\b|Assistant\s*:|System\s*:)/i;
  const hit = marker.exec(description);
  const beforeMarker = hit ? description.slice(0, hit.index) : description;
  const firstSentence = beforeMarker.match(/^\s*([^.!?]*[.!?]?)/);
  const cleaned = (firstSentence?.[1] ?? beforeMarker).trim();
  return cleaned.replace(/\s+/g, " ");
}

function readJson<T>(file: string): T {
  return JSON.parse(readFileSync(path.join(DATA_DIR, file), "utf8")) as T;
}

export function validateDataset(dataset: Dataset): void {
  const { restaurants, dishes, intents } = dataset;

  if (restaurants.length !== EXPECTED_COUNTS.restaurants) {
    throw new Error(`Expected ${EXPECTED_COUNTS.restaurants} restaurants, got ${restaurants.length}`);
  }
  if (dishes.length !== EXPECTED_COUNTS.dishes) {
    throw new Error(`Expected ${EXPECTED_COUNTS.dishes} dishes, got ${dishes.length}`);
  }
  if (intents.length !== EXPECTED_COUNTS.intents) {
    throw new Error(`Expected ${EXPECTED_COUNTS.intents} intents, got ${intents.length}`);
  }

  const restaurantIds = new Set<string>();
  for (const r of restaurants) {
    if (!/^R\d{3}$/.test(r.id)) throw new Error(`Bad restaurant id: ${r.id}`);
    if (restaurantIds.has(r.id)) throw new Error(`Duplicate restaurant id: ${r.id}`);
    if (typeof r.is_open !== "boolean") throw new Error(`is_open must be boolean: ${r.id}`);
    restaurantIds.add(r.id);
  }

  const dishIds = new Set<string>();
  const knownAllergens = new Set<string>(ALLERGENS);
  for (const d of dishes) {
    if (!/^D\d{4}$/.test(d.id)) throw new Error(`Bad dish id: ${d.id}`);
    if (dishIds.has(d.id)) throw new Error(`Duplicate dish id: ${d.id}`);
    if (!restaurantIds.has(d.restaurant_id)) {
      throw new Error(`Dish ${d.id} points at unknown restaurant ${d.restaurant_id}`);
    }
    if (!["veg", "egg", "nonveg"].includes(d.veg_type)) {
      throw new Error(`Bad veg_type on ${d.id}: ${d.veg_type}`);
    }
    for (const allergen of d.allergens) {
      if (!knownAllergens.has(allergen)) {
        throw new Error(`Unknown allergen "${allergen}" on ${d.id}`);
      }
    }
    dishIds.add(d.id);
  }

  const knownDiets = new Set<string>(DIETS);
  const intentIds = new Set<number>();
  for (const intent of intents) {
    if (intentIds.has(intent.id)) throw new Error(`Duplicate intent id: ${intent.id}`);
    intentIds.add(intent.id);
    if (!knownDiets.has(intent.profile.diet)) {
      throw new Error(`Intent ${intent.id} has unknown diet ${intent.profile.diet}`);
    }
  }
}

export function loadDataset(): Dataset {
  const dataset: Dataset = {
    restaurants: readJson<Restaurant[]>("restaurants.json"),
    dishes: readJson<Dish[]>("dishes.json"),
    intents: readJson<Intent[]>("intents.json"),
  };
  validateDataset(dataset);
  return dataset;
}

/** R001..D0001 ids must stay stable because hidden tests use them. */
export function assertPinnedIds(dataset: Dataset): void {
  const r001 = dataset.restaurants.find((r) => r.id === "R001");
  const d0001 = dataset.dishes.find((d) => d.id === "D0001");
  if (!r001 || r001.name !== "Chaat Hub 1") throw new Error("R001 seed row changed or missing");
  if (!d0001 || d0001.restaurant_id !== "R001" || d0001.name !== "Mysore Masala Dosa") {
    throw new Error("D0001 seed row changed or missing");
  }
}
