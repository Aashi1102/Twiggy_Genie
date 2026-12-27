/**
 * PLAN §8 step 5 / G2: preference memory. Derived from the user's last 20
 * non-cancelled orders, with no extra table. Favourite restaurants and dishes
 * boost search results and feed the "Your usual from X?" prompt hint.
 */
import { and, desc, eq, inArray, ne } from "drizzle-orm";
import type { Db } from "../db/client";
import { orderItems, orders, restaurants } from "../db/schema";

export const PREFERENCE_ORDER_LIMIT = 20;

export type PreferenceCount = { id: string; name: string; count: number };

export type OrderPreferences = {
  orderCount: number;
  usualRestaurant: PreferenceCount | null;
  usualDish: PreferenceCount | null;
  restaurants: PreferenceCount[];
  dishes: PreferenceCount[];
};

export type FavouriteMatch = {
  restaurantIds: string[];
  dishIds: string[];
  matched: boolean;
  mentionsUsual: boolean;
};

export const EMPTY_PREFERENCES: OrderPreferences = {
  orderCount: 0,
  usualRestaurant: null,
  usualDish: null,
  restaurants: [],
  dishes: [],
};

type Counted = { id: string; name: string; count: number; firstSeen: number };

function sortCounts(map: Map<string, Counted>): PreferenceCount[] {
  return [...map.values()]
    .sort((a, b) => b.count - a.count || a.firstSeen - b.firstSeen || a.id.localeCompare(b.id))
    .map(({ id, name, count }) => ({ id, name, count }));
}

/** Counts from the last 20 non-cancelled orders. Ties go to the more recent order. */
export async function loadPreferences(db: Db, userId: string): Promise<OrderPreferences> {
  const recentOrders = await db
    .select({ id: orders.id, restaurantId: orders.restaurantId, restaurantName: restaurants.name })
    .from(orders)
    .innerJoin(restaurants, eq(restaurants.id, orders.restaurantId))
    .where(and(eq(orders.userId, userId), ne(orders.status, "CANCELLED")))
    .orderBy(desc(orders.placedAt))
    .limit(PREFERENCE_ORDER_LIMIT);
  if (recentOrders.length === 0) return EMPTY_PREFERENCES;

  const orderIndex = new Map(recentOrders.map((row, index) => [row.id, index]));
  const itemRows = await db
    .select({ orderId: orderItems.orderId, dishId: orderItems.dishId, name: orderItems.name })
    .from(orderItems)
    .where(
      inArray(
        orderItems.orderId,
        recentOrders.map((row) => row.id),
      ),
    );

  const restaurantCounts = new Map<string, Counted>();
  recentOrders.forEach((row, index) => {
    const existing = restaurantCounts.get(row.restaurantId);
    if (existing) existing.count += 1;
    else {
      restaurantCounts.set(row.restaurantId, {
        id: row.restaurantId,
        name: row.restaurantName,
        count: 1,
        firstSeen: index,
      });
    }
  });

  // Count each dish once per order, so quantity 5 in one order is not 5 favourites.
  const dishCounts = new Map<string, Counted>();
  const dishOrders = new Map<string, Set<string>>();
  for (const row of itemRows) {
    const existing = dishCounts.get(row.dishId);
    const seen = dishOrders.get(row.dishId) ?? new Set<string>();
    if (!existing) {
      dishCounts.set(row.dishId, {
        id: row.dishId,
        name: row.name,
        count: 1,
        firstSeen: orderIndex.get(row.orderId) ?? Number.MAX_SAFE_INTEGER,
      });
      seen.add(row.orderId);
      dishOrders.set(row.dishId, seen);
      continue;
    }
    if (seen.has(row.orderId)) continue;
    seen.add(row.orderId);
    existing.count += 1;
  }

  const restaurantList = sortCounts(restaurantCounts);
  const dishList = sortCounts(dishCounts);
  return {
    orderCount: recentOrders.length,
    usualRestaurant: restaurantList[0] ?? null,
    usualDish: dishList[0] ?? null,
    restaurants: restaurantList,
    dishes: dishList,
  };
}

const USUAL_WORDS =
  /\b(?:usual|favourite|favorite|same as last time|same order|last order|order it again|again|hamesha|wahi)\b/i;

/** Find favourite restaurants and dishes named in the user's text. */
export function matchFavourites(preferences: OrderPreferences, text: string): FavouriteMatch {
  const lower = text.toLowerCase();
  const restaurantIds: string[] = [];
  const dishIds: string[] = [];
  for (const restaurant of preferences.restaurants) {
    const name = restaurant.name.trim().toLowerCase();
    if (name && lower.includes(name)) restaurantIds.push(restaurant.id);
  }
  for (const dish of preferences.dishes) {
    const name = dish.name.trim().toLowerCase();
    if (name && lower.includes(name)) dishIds.push(dish.id);
  }
  return {
    restaurantIds,
    dishIds,
    matched: restaurantIds.length > 0 || dishIds.length > 0,
    mentionsUsual: USUAL_WORDS.test(text),
  };
}
