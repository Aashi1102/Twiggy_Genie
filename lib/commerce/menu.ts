import { eq } from "drizzle-orm";
import type { Db } from "../db/client";
import { dishes, restaurants } from "../db/schema";
import { normaliseAllergens } from "../guardrails";
import { checkDishForCart } from "./dish-check";
import { etaMinutes, profileLocation } from "./eta";
import type { DishRecord, RestaurantRecord } from "./records";
import { fail, ok, type CommerceProfile, type ServiceResult } from "./types";

export type MenuOptions = {
  maxPrice?: number;
  maxSpice?: number;
  vegOnly?: boolean;
  jainOnly?: boolean;
  excludeAllergens?: string[];
  limit?: number;
};

export type GetMenuInput = MenuOptions & {
  restaurantId: string;
};

export type MenuDish = {
  id: string;
  name: string;
  price: number;
  vegType: string;
  jainFriendly: boolean;
  spiceLevel: number;
  allergens: string[];
  prepMinutes: number;
  rating: number;
  etaMinutes: number;
  safeForUser: boolean;
  blockedReasons: string[];
};

export type MenuRestaurant = {
  id: string;
  name: string;
  cuisine: string;
  city: string;
  rating: number;
  isOpen: boolean;
  etaMinutes: number | null;
};

export type MenuResult = {
  restaurant: MenuRestaurant;
  dishes: MenuDish[];
};

export const DEFAULT_MENU_LIMIT = 25;
export const MAX_MENU_LIMIT = 50;

function clampLimit(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return DEFAULT_MENU_LIMIT;
  return Math.max(1, Math.min(MAX_MENU_LIMIT, Math.floor(value)));
}

/**
 * PLAN §5 get_menu, pure form.
 * Returns the whole menu by default; every dish is marked safe_for_user with reasons.
 * Filtering happens only when the caller asks. `excludeAllergens` can only make the
 * profile stricter, never weaker.
 */
export function buildMenu(
  restaurant: RestaurantRecord,
  allDishes: DishRecord[],
  profile: CommerceProfile,
  options: MenuOptions = {},
): MenuResult {
  const effectiveProfile = {
    diet: profile.diet,
    allergens: normaliseAllergens([
      ...(profile.allergens ?? []),
      ...(options.excludeAllergens ?? []),
    ]),
  };
  const location = profileLocation(profile, restaurant.city);

  const filtered = allDishes
    .filter((dish) => dish.restaurantId === restaurant.id)
    .filter((dish) => options.maxPrice === undefined || dish.price <= options.maxPrice)
    .filter((dish) => options.maxSpice === undefined || dish.spiceLevel <= options.maxSpice)
    .filter((dish) => !options.vegOnly || dish.vegType === "veg")
    .filter((dish) => !options.jainOnly || (dish.vegType === "veg" && dish.jainFriendly))
    .sort((a, b) => a.id.localeCompare(b.id))
    .slice(0, clampLimit(options.limit));

  const menuDishes: MenuDish[] = filtered.map((dish) => {
    const verdict = checkDishForCart(dish, effectiveProfile);
    return {
      id: dish.id,
      name: dish.name,
      price: dish.price,
      vegType: dish.vegType,
      jainFriendly: dish.jainFriendly,
      spiceLevel: dish.spiceLevel,
      allergens: dish.allergens,
      prepMinutes: dish.prepMinutes,
      rating: dish.rating,
      etaMinutes: etaMinutes(dish.prepMinutes, restaurant, location),
      safeForUser: verdict.ok,
      blockedReasons: verdict.ok ? [] : [verdict.reason],
    };
  });

  const etaValues = menuDishes.map((dish) => dish.etaMinutes);
  return {
    restaurant: {
      id: restaurant.id,
      name: restaurant.name,
      cuisine: restaurant.cuisine,
      city: restaurant.city,
      rating: restaurant.rating,
      isOpen: restaurant.isOpen,
      etaMinutes: etaValues.length > 0 ? Math.min(...etaValues) : null,
    },
    dishes: menuDishes,
  };
}

export async function getMenuDb(
  db: Db,
  profile: CommerceProfile,
  input: GetMenuInput,
): Promise<ServiceResult<{ menu: MenuResult }>> {
  const [restaurant] = await db
    .select()
    .from(restaurants)
    .where(eq(restaurants.id, input.restaurantId))
    .limit(1);
  if (!restaurant) {
    return fail("restaurant_not_found", `Restaurant ${input.restaurantId} was not found.`);
  }
  const menuRows = await db
    .select()
    .from(dishes)
    .where(eq(dishes.restaurantId, restaurant.id));
  return ok({ menu: buildMenu(restaurant, menuRows, profile, input) });
}
