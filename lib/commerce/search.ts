import type { Db } from "../db/client";
import { dishes, restaurants } from "../db/schema";
import { findCity } from "./cities";
import { isDishSafe } from "./dish-check";
import { etaMinutes, profileLocation } from "./eta";
import type { DishRecord, RestaurantRecord } from "./records";
import type { CommerceProfile } from "./types";

export type SearchSort = "eta" | "rating" | "price";

/** Preference memory boost (PLAN §8 step 5): favourite restaurants or dishes go first. */
export type SearchBoost = {
  restaurantIds?: string[];
  dishIds?: string[];
};

export type SearchRestaurantsInput = {
  city?: string;
  query?: string;
  cuisine?: string;
  maxPrice?: number;
  minRating?: number;
  maxEtaMinutes?: number;
  vegOnly?: boolean;
  openNow?: boolean;
  sort?: SearchSort;
  limit?: number;
  boost?: SearchBoost;
};

export type SuggestedDish = {
  id: string;
  name: string;
  price: number;
  vegType: string;
  jainFriendly: boolean;
  spiceLevel: number;
  prepMinutes: number;
  rating: number;
  etaMinutes: number;
};

export type RestaurantSearchResult = {
  id: string;
  name: string;
  cuisine: string;
  city: string;
  rating: number;
  priceBand: number;
  isOpen: boolean;
  etaMinutes: number;
  suggestedDish: SuggestedDish;
};

export type SearchRestaurantsResult = {
  restaurants: RestaurantSearchResult[];
  totalMatched: number;
};

/** Taste words that describe a craving, not a name to match in the text haystack. */
const SPICY_QUERY_WORDS = new Set([
  "spicy",
  "spice",
  "spicier",
  "teekha",
  "tikha",
  "chatpata",
  "mirchi",
]);
const SPICY_MIN_SPICE_LEVEL = 4;

export const DEFAULT_SEARCH_LIMIT = 10;
export const MAX_SEARCH_LIMIT = 20;

function clampLimit(value: number | undefined, fallback: number, max: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.max(1, Math.min(max, Math.floor(value)));
}

type Candidate = { dish: DishRecord; etaMinutes: number };

function suggestionKey(a: Candidate, b: Candidate): number {
  if (b.dish.rating !== a.dish.rating) return b.dish.rating - a.dish.rating;
  if (a.dish.price !== b.dish.price) return a.dish.price - b.dish.price;
  if (a.etaMinutes !== b.etaMinutes) return a.etaMinutes - b.etaMinutes;
  return a.dish.id.localeCompare(b.dish.id);
}

/**
 * PLAN §5 search_restaurants, pure form over DB rows.
 * Filters: city, cuisine, query (tokens across restaurant name, cuisine, dish names),
 * max price, min rating, max ETA, veg-only, open now (default true).
 * A restaurant is returned only when it has at least one dish that is safe for the
 * profile (diet + allergens + name hints) and fits the price and ETA limits.
 */
export function searchRestaurants(
  allRestaurants: RestaurantRecord[],
  allDishes: DishRecord[],
  profile: CommerceProfile,
  input: SearchRestaurantsInput = {},
): SearchRestaurantsResult {
  const wantedCity =
    input.city === undefined || input.city.trim() === ""
      ? findCity(profile.city)
      : findCity(input.city);
  if (!wantedCity) return { restaurants: [], totalMatched: 0 };

  const openNow = input.openNow ?? true;
  const cuisine = input.cuisine?.trim().toLowerCase();
  const rawTokens = (input.query ?? "")
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  // "spicy" in query is a taste filter (spice level), not a text match.
  const wantsSpicy = rawTokens.some((token) => SPICY_QUERY_WORDS.has(token));
  const tokens = rawTokens.filter((token) => !SPICY_QUERY_WORDS.has(token));
  const location = profileLocation(profile, wantedCity);
  const dishesByRestaurant = new Map<string, DishRecord[]>();
  for (const dish of allDishes) {
    const list = dishesByRestaurant.get(dish.restaurantId);
    if (list) list.push(dish);
    else dishesByRestaurant.set(dish.restaurantId, [dish]);
  }

  const boostRestaurants = new Set(input.boost?.restaurantIds ?? []);
  const boostDishes = new Set(input.boost?.dishIds ?? []);
  const hasBoost = boostRestaurants.size > 0 || boostDishes.size > 0;

  type Matched = {
    result: RestaurantSearchResult;
    minPrice: number;
    boosted: boolean;
  };
  const matched: Matched[] = [];

  for (const restaurant of allRestaurants) {
    if (restaurant.city !== wantedCity) continue;
    if (openNow && !restaurant.isOpen) continue;
    if (cuisine && restaurant.cuisine.trim().toLowerCase() !== cuisine) continue;
    if (input.minRating !== undefined && restaurant.rating < input.minRating) continue;

    const menu = dishesByRestaurant.get(restaurant.id) ?? [];
    const candidates: Candidate[] = [];
    for (const dish of menu) {
      if (input.vegOnly && dish.vegType !== "veg") continue;
      if (input.maxPrice !== undefined && dish.price > input.maxPrice) continue;
      if (wantsSpicy && dish.spiceLevel < SPICY_MIN_SPICE_LEVEL) continue;
      if (!isDishSafe(dish, profile)) continue;
      const eta = etaMinutes(dish.prepMinutes, restaurant, location);
      if (input.maxEtaMinutes !== undefined && eta > input.maxEtaMinutes) continue;
      candidates.push({ dish, etaMinutes: eta });
    }
    if (candidates.length === 0) continue;

    if (tokens.length > 0) {
      const haystack = [
        restaurant.name,
        restaurant.cuisine,
        ...candidates.map((candidate) => candidate.dish.name),
      ]
        .join(" ")
        .toLowerCase();
      if (!tokens.every((token) => haystack.includes(token))) continue;
    }

    const sorted = [...candidates].sort(suggestionKey);
    const boostedDish =
      boostDishes.size > 0
        ? sorted.find((candidate) => boostDishes.has(candidate.dish.id))
        : undefined;
    const suggestion = boostedDish ?? sorted[0];
    const bestEta = Math.min(...candidates.map((candidate) => candidate.etaMinutes));
    const minPrice = Math.min(...candidates.map((candidate) => candidate.dish.price));

    matched.push({
      minPrice,
      boosted: boostRestaurants.has(restaurant.id) || Boolean(boostedDish),
      result: {
        id: restaurant.id,
        name: restaurant.name,
        cuisine: restaurant.cuisine,
        city: restaurant.city,
        rating: restaurant.rating,
        priceBand: restaurant.priceBand,
        isOpen: restaurant.isOpen,
        etaMinutes: bestEta,
        suggestedDish: {
          id: suggestion.dish.id,
          name: suggestion.dish.name,
          price: suggestion.dish.price,
          vegType: suggestion.dish.vegType,
          jainFriendly: suggestion.dish.jainFriendly,
          spiceLevel: suggestion.dish.spiceLevel,
          prepMinutes: suggestion.dish.prepMinutes,
          rating: suggestion.dish.rating,
          etaMinutes: suggestion.etaMinutes,
        },
      },
    });
  }

  const sortKey = input.sort ?? "rating";
  matched.sort((a, b) => {
    if (sortKey === "eta") {
      return (
        a.result.etaMinutes - b.result.etaMinutes ||
        b.result.rating - a.result.rating ||
        a.result.id.localeCompare(b.result.id)
      );
    }
    if (sortKey === "price") {
      return (
        a.minPrice - b.minPrice ||
        b.result.rating - a.result.rating ||
        a.result.id.localeCompare(b.result.id)
      );
    }
    return (
      b.result.rating - a.result.rating ||
      a.result.etaMinutes - b.result.etaMinutes ||
      a.result.id.localeCompare(b.result.id)
    );
  });

  if (hasBoost) {
    // Stable partition: boosted results keep the chosen sort order inside each group.
    const boosted = matched.filter((item) => item.boosted);
    const rest = matched.filter((item) => !item.boosted);
    matched.length = 0;
    matched.push(...boosted, ...rest);
  }

  const limit = clampLimit(input.limit, DEFAULT_SEARCH_LIMIT, MAX_SEARCH_LIMIT);
  return {
    restaurants: matched.slice(0, limit).map((item) => item.result),
    totalMatched: matched.length,
  };
}

/** DB wrapper: the dataset is small (120 restaurants, 3,000 dishes), so load and filter in memory. */
export async function searchRestaurantsDb(
  db: Db,
  profile: CommerceProfile,
  input: SearchRestaurantsInput = {},
): Promise<SearchRestaurantsResult> {
  const [restaurantRows, dishRows] = await Promise.all([
    db.select().from(restaurants),
    db.select().from(dishes),
  ]);
  return searchRestaurants(restaurantRows, dishRows, profile, input);
}
