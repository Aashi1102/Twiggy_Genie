import { and, eq } from "drizzle-orm";
import type { Db } from "../db/client";
import { cartItems, carts, dishes, restaurants } from "../db/schema";
import {
  DEFAULT_BUDGET_FALLBACK,
  isOver2000,
  isQuantityValidForMode,
  MAX_CART_UNITS,
  MAX_ITEM_QTY,
  nextQuantity,
  type QtyMode,
} from "./cart-core";
import { isUniqueViolation } from "./db-util";
import { cartBlockers, checkDishForCart } from "./dish-check";
import { etaMinutes, profileLocation } from "./eta";
import type { DishRecord, RestaurantRecord } from "./records";
import { fail, ok, type CommerceProfile, type ServiceResult } from "./types";

export type CartRow = typeof carts.$inferSelect;
export type CartLine = { dish: DishRecord; quantity: number };

export type CartItemView = {
  dishId: string;
  name: string;
  quantity: number;
  unitPrice: number;
  lineTotal: number;
  vegType: string;
  jainFriendly: boolean;
  spiceLevel: number;
  allergens: string[];
  prepMinutes: number;
  etaMinutes: number;
};

export type CartRestaurantView = {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  isOpen: boolean;
  etaMinutes: number | null;
};

export type CartView = {
  cartId: string | null;
  restaurant: CartRestaurantView | null;
  items: CartItemView[];
  itemCount: number;
  subtotal: number;
  total: number;
  budget: { defaultBudget: number; withinBudget: boolean; warning: string | null };
  blockers: string[];
  requiresOver2000Ack: boolean;
  eligibleForPreview: boolean;
};

export type AddToCartInput = {
  dishId: string;
  restaurantId?: string;
  quantity?: number;
  mode?: QtyMode;
  replaceDishId?: string;
};

export async function findOpenCartRow(
  db: Db,
  userId: string,
  lock = false,
): Promise<CartRow | null> {
  const query = db
    .select()
    .from(carts)
    .where(and(eq(carts.userId, userId), eq(carts.status, "open")))
    .limit(1);
  const rows = lock ? await query.for("update") : await query;
  return rows[0] ?? null;
}

export async function loadCartLines(db: Db, cartId: string): Promise<CartLine[]> {
  const rows = await db
    .select({ dish: dishes, item: cartItems })
    .from(cartItems)
    .innerJoin(dishes, eq(cartItems.dishId, dishes.id))
    .where(eq(cartItems.cartId, cartId));
  return rows.map((row) => ({ dish: row.dish, quantity: row.item.quantity }));
}

/** Pure view builder: totals, ETA, soft-budget warning, and current guardrail blockers. */
export function buildCartView(params: {
  cartId: string | null;
  restaurant: RestaurantRecord | null;
  lines: CartLine[];
  profile: CommerceProfile;
}): CartView {
  const { cartId, restaurant, lines, profile } = params;
  const location = profileLocation(profile, restaurant?.city);

  const items: CartItemView[] = lines.map(({ dish, quantity }) => ({
    dishId: dish.id,
    name: dish.name,
    quantity,
    unitPrice: dish.price,
    lineTotal: dish.price * quantity,
    vegType: dish.vegType,
    jainFriendly: dish.jainFriendly,
    spiceLevel: dish.spiceLevel,
    allergens: dish.allergens,
    prepMinutes: dish.prepMinutes,
    etaMinutes: restaurant ? etaMinutes(dish.prepMinutes, restaurant, location) : 0,
  }));

  const total = items.reduce((sum, item) => sum + item.lineTotal, 0);
  const itemCount = items.reduce((sum, item) => sum + item.quantity, 0);

  const blockerSet = new Set<string>();
  if (restaurant && lines.length > 0) {
    if (!restaurant.isOpen) blockerSet.add("restaurant_closed");
    for (const reason of cartBlockers(lines, profile)) blockerSet.add(reason);
  }
  const blockers = [...blockerSet];

  const defaultBudget = profile.defaultBudget ?? DEFAULT_BUDGET_FALLBACK;
  const withinBudget = total <= defaultBudget;
  const warning =
    lines.length > 0 && !withinBudget
      ? `₹${total - defaultBudget} above your default budget of ₹${defaultBudget}.`
      : null;

  const restaurantEta =
    restaurant && items.length > 0 ? Math.min(...items.map((item) => item.etaMinutes)) : null;

  return {
    cartId,
    restaurant: restaurant
      ? {
          id: restaurant.id,
          name: restaurant.name,
          city: restaurant.city,
          cuisine: restaurant.cuisine,
          isOpen: restaurant.isOpen,
          etaMinutes: restaurantEta,
        }
      : null,
    items,
    itemCount,
    subtotal: total,
    total,
    budget: { defaultBudget, withinBudget, warning },
    blockers,
    requiresOver2000Ack: isOver2000(total),
    eligibleForPreview:
      lines.length > 0 && restaurant !== null && restaurant.isOpen && blockers.length === 0,
  };
}

/** view_cart. Returns an empty cart view when the user has no open cart. */
export async function viewCart(
  db: Db,
  userId: string,
  profile: CommerceProfile,
): Promise<ServiceResult<{ cart: CartView }>> {
  const cart = await findOpenCartRow(db, userId);
  if (!cart) {
    return ok({ cart: buildCartView({ cartId: null, restaurant: null, lines: [], profile }) });
  }
  const [restaurant] = await db
    .select()
    .from(restaurants)
    .where(eq(restaurants.id, cart.restaurantId))
    .limit(1);
  const lines = await loadCartLines(db, cart.id);
  return ok({
    cart: buildCartView({ cartId: cart.id, restaurant: restaurant ?? null, lines, profile }),
  });
}

/**
 * add_to_cart. Guardrails run before any write, and again on the locked cart inside
 * the transaction. One restaurant per cart; adding from another restaurant returns
 * restaurant_mismatch and never clears the cart silently.
 */
export async function addToCart(
  db: Db,
  userId: string,
  profile: CommerceProfile,
  input: AddToCartInput,
): Promise<ServiceResult<{ cart: CartView }>> {
  const mode: QtyMode = input.mode ?? "add";
  if (mode !== "add" && mode !== "set") {
    return fail("invalid_mode", "mode must be add or set.");
  }
  const quantity = input.quantity ?? 1;
  if (!isQuantityValidForMode(quantity, mode)) {
    return fail(
      "quantity_out_of_range",
      mode === "set"
        ? `quantity must be 0 to ${MAX_ITEM_QTY} for mode set.`
        : `quantity must be 1 to ${MAX_ITEM_QTY}.`,
      { min: mode === "set" ? 0 : 1, max: MAX_ITEM_QTY },
    );
  }

  const [dish] = await db.select().from(dishes).where(eq(dishes.id, input.dishId)).limit(1);
  if (!dish) return fail("unknown_dish", `Dish ${input.dishId} was not found.`);
  if (input.restaurantId !== undefined && input.restaurantId !== dish.restaurantId) {
    return fail(
      "dish_wrong_restaurant",
      `Dish ${dish.id} is not on the menu of ${input.restaurantId}.`,
      { dishRestaurantId: dish.restaurantId },
    );
  }

  const [restaurant] = await db
    .select()
    .from(restaurants)
    .where(eq(restaurants.id, dish.restaurantId))
    .limit(1);
  if (!restaurant) return fail("unknown_dish", `Dish ${dish.id} has no restaurant.`);
  if (!restaurant.isOpen) {
    return fail("restaurant_closed", `${restaurant.name} is closed and cannot take orders.`);
  }

  const verdict = checkDishForCart(dish, profile);
  if (!verdict.ok) {
    return fail(verdict.code, verdict.message, { dishId: dish.id, reason: verdict.reason });
  }

  const replaceId =
    input.replaceDishId !== undefined && input.replaceDishId !== dish.id
      ? input.replaceDishId
      : undefined;

  let lastError: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return await db.transaction(async (tx) => {
        let cart = await findOpenCartRow(tx, userId, true);
        if (!cart) {
          if (replaceId) {
            return fail("replace_target_missing", `Dish ${replaceId} is not in your cart.`, {
              replaceDishId: replaceId,
            });
          }
          const [created] = await tx
            .insert(carts)
            .values({ userId, restaurantId: dish.restaurantId })
            .returning();
          cart = created;
        }

        let lines = await loadCartLines(tx, cart.id);
        if (cart.restaurantId !== dish.restaurantId) {
          if (lines.length > 0) {
            return fail(
              "restaurant_mismatch",
              `Your cart has items from ${cart.restaurantId}. Clear it before adding from another restaurant.`,
              { cartRestaurantId: cart.restaurantId, restaurantId: dish.restaurantId },
            );
          }
          await tx
            .update(carts)
            .set({ restaurantId: dish.restaurantId, updatedAt: new Date() })
            .where(eq(carts.id, cart.id));
          cart = { ...cart, restaurantId: dish.restaurantId };
          lines = [];
        }

        const existingNew = lines.find((line) => line.dish.id === dish.id);
        const newQty = nextQuantity(existingNew?.quantity ?? 0, quantity, mode);
        if (newQty > MAX_ITEM_QTY) {
          return fail(
            "quantity_out_of_range",
            `A dish can have at most ${MAX_ITEM_QTY} units.`,
            { max: MAX_ITEM_QTY },
          );
        }
        if (replaceId && !lines.some((line) => line.dish.id === replaceId)) {
          return fail("replace_target_missing", `Dish ${replaceId} is not in your cart.`, {
            replaceDishId: replaceId,
          });
        }

        // Work out the resulting cart first, then write only if every rule passes.
        const baseLines = lines.filter((line) => (replaceId ? line.dish.id !== replaceId : true));
        let nextLines: CartLine[];
        if (newQty === 0) {
          nextLines = baseLines.filter((line) => line.dish.id !== dish.id);
        } else {
          const hasNew = baseLines.some((line) => line.dish.id === dish.id);
          nextLines = hasNew
            ? baseLines.map((line) =>
                line.dish.id === dish.id ? { dish: line.dish, quantity: newQty } : line,
              )
            : [...baseLines, { dish, quantity: newQty }];
        }

        const units = nextLines.reduce((sum, line) => sum + line.quantity, 0);
        if (units > MAX_CART_UNITS) {
          return fail(
            "cart_limit",
            `A cart can hold at most ${MAX_CART_UNITS} units.`,
            { maxUnits: MAX_CART_UNITS },
          );
        }

        if (replaceId) {
          await tx
            .delete(cartItems)
            .where(and(eq(cartItems.cartId, cart.id), eq(cartItems.dishId, replaceId)));
        }
        if (newQty === 0) {
          await tx
            .delete(cartItems)
            .where(and(eq(cartItems.cartId, cart.id), eq(cartItems.dishId, dish.id)));
        } else {
          await tx
            .insert(cartItems)
            .values({ cartId: cart.id, dishId: dish.id, quantity: newQty })
            .onConflictDoUpdate({
              target: [cartItems.cartId, cartItems.dishId],
              set: { quantity: newQty },
            });
        }
        await tx.update(carts).set({ updatedAt: new Date() }).where(eq(carts.id, cart.id));

        return ok({
          cart: buildCartView({
            cartId: cart.id,
            restaurant,
            lines: nextLines,
            profile,
          }),
        });
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        lastError = error;
        continue;
      }
      throw error;
    }
  }
  throw lastError instanceof Error ? lastError : new Error("Could not create the cart.");
}
