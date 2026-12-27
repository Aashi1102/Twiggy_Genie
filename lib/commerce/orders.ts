import { and, desc, eq } from "drizzle-orm";
import type { Db } from "../db/client";
import {
  carts,
  confirmations,
  dishes,
  orderEvents,
  orderItems,
  orders,
  restaurants,
} from "../db/schema";
import { findOpenCartRow, loadCartLines, type CartLine } from "./cart";
import {
  computeCartHash,
  computeCartTotal,
  CONFIRMATION_TTL_MS,
  generateConfirmationId,
  isOver2000,
} from "./cart-core";
import { isUniqueViolation, isUuid } from "./db-util";
import { checkDishForCart } from "./dish-check";
import { etaMinutes, profileLocation } from "./eta";
import { findCity } from "./cities";
import type { DishRecord, RestaurantRecord } from "./records";
import {
  canCancelStatus,
  currentSimSpeed,
  deriveStatus,
  nextStatuses,
  promisedEtaAt,
  statusReachedAt,
} from "./simulator";
import { fail, ok, type CommerceProfile, type ServiceResult } from "./types";

type OrderRow = typeof orders.$inferSelect;
type ConfirmationRow = typeof confirmations.$inferSelect;

export type OrderAddressSnapshot = {
  line: string;
  city: string;
  lat: number;
  lng: number;
};

export type OrderLineView = {
  dishId: string;
  name: string;
  quantity: number;
  unitPrice: number;
  lineTotal: number;
};

export type OrderEventView = {
  status: OrderRow["status"];
  at: Date;
};

export type OrderView = {
  id: string;
  restaurantId: string;
  restaurantName: string;
  status: OrderRow["status"];
  items: OrderLineView[];
  total: number;
  placedAt: Date;
  events: OrderEventView[];
  etaMinutes: number;
  etaAt: Date;
  canCancel: boolean;
  cancelledAt: Date | null;
  cancelReason: string | null;
};

export type PreviewOrderData = {
  confirmationId: string | null;
  expiresAt: Date | null;
  restaurant: { id: string; name: string; city: string; cuisine: string };
  items: OrderLineView[];
  total: number;
  etaMinutes: number;
  address: OrderAddressSnapshot;
  requiresOver2000Ack: boolean;
  blockers: string[];
};

export type PlacedOrderData = {
  id: string;
  confirmationId: string;
  restaurantId: string;
  restaurantName: string;
  status: "PLACED";
  items: OrderLineView[];
  total: number;
  etaMinutes: number;
  address: OrderAddressSnapshot;
  placedAt: Date;
};

function lineViews(lines: CartLine[]): OrderLineView[] {
  return lines.map(({ dish, quantity }) => ({
    dishId: dish.id,
    name: dish.name,
    quantity,
    unitPrice: dish.price,
    lineTotal: dish.price * quantity,
  }));
}

function maxEtaMinutes(
  lines: CartLine[],
  restaurant: RestaurantRecord,
  profile: CommerceProfile,
): number {
  if (lines.length === 0) return 0;
  const location = profileLocation(profile, restaurant.city);
  return Math.max(
    ...lines.map((line) => etaMinutes(line.dish.prepMinutes, restaurant, location)),
  );
}

function addressSnapshot(
  profile: CommerceProfile,
  fallbackCity: string,
): OrderAddressSnapshot {
  const city = findCity(profile.city) ?? findCity(fallbackCity) ?? "Bengaluru";
  const location = profileLocation(profile, fallbackCity);
  const line = profile.addressLine?.trim() || `${city} city centre`;
  return { line, city, lat: location.lat, lng: location.lng };
}

function cartLinesTotal(lines: CartLine[]): number {
  return computeCartTotal(lines.map((line) => ({ unitPrice: line.dish.price, quantity: line.quantity })));
}

function cartLinesHash(userId: string, restaurantId: string, lines: CartLine[]): string {
  return computeCartHash(
    userId,
    restaurantId,
    lines.map((line) => ({
      dishId: line.dish.id,
      quantity: line.quantity,
      unitPrice: line.dish.price,
    })),
  );
}

/**
 * PLAN §4/§5 preview_order.
 *  - blockers or closed restaurant → ok:false, no confirmation
 *  - total > ₹2,000 and confirmOver2000 is not true → ok with confirmationId null,
 *    requiresOver2000Ack true, and no active confirmation
 *  - otherwise creates a single-use confirmation (10 min) and supersedes older active ones
 */
export async function previewOrder(
  db: Db,
  userId: string,
  profile: CommerceProfile,
  options: { confirmOver2000?: boolean; now?: Date } = {},
): Promise<ServiceResult<{ preview: PreviewOrderData }>> {
  const now = options.now ?? new Date();

  return db.transaction(async (tx) => {
    const cart = await findOpenCartRow(tx, userId, true);
    if (!cart) return fail("empty_cart", "Your cart is empty.");
    const lines = await loadCartLines(tx, cart.id);
    if (lines.length === 0) return fail("empty_cart", "Your cart is empty.");

    const [restaurant] = await tx
      .select()
      .from(restaurants)
      .where(eq(restaurants.id, cart.restaurantId))
      .limit(1);
    if (!restaurant) return fail("empty_cart", "Your cart has no restaurant.");
    if (!restaurant.isOpen) {
      return fail("restaurant_closed", `${restaurant.name} is closed and cannot take orders.`);
    }

    const verdicts = lines.map((line) => ({ line, verdict: checkDishForCart(line.dish, profile) }));
    const blockers = [
      ...new Set(
        verdicts
          .filter((entry) => !entry.verdict.ok)
          .map((entry) => (entry.verdict.ok ? "" : entry.verdict.reason)),
      ),
    ];
    if (blockers.length > 0) {
      const hasAllergen = blockers.some((reason) => reason.startsWith("allergen:"));
      const code = hasAllergen ? "allergen_conflict" : "diet_conflict";
      return fail(
        code,
        hasAllergen
          ? "Your cart has a dish with one of your allergens. Remove it before previewing."
          : "Your cart has a dish that does not fit your diet. Remove it before previewing.",
        { blockers },
      );
    }

    const total = cartLinesTotal(lines);
    const hash = cartLinesHash(userId, cart.restaurantId, lines);
    const address = addressSnapshot(profile, restaurant.city);
    const eta = maxEtaMinutes(lines, restaurant, profile);

    // Any new preview replaces older active confirmations, even the first call over ₹2,000.
    await tx
      .update(confirmations)
      .set({ status: "superseded" })
      .where(and(eq(confirmations.userId, userId), eq(confirmations.status, "active")));

    const requiresOver2000Ack = isOver2000(total);
    const base: PreviewOrderData = {
      confirmationId: null,
      expiresAt: null,
      restaurant: {
        id: restaurant.id,
        name: restaurant.name,
        city: restaurant.city,
        cuisine: restaurant.cuisine,
      },
      items: lineViews(lines),
      total,
      etaMinutes: eta,
      address,
      requiresOver2000Ack,
      blockers: [],
    };

    if (requiresOver2000Ack && !options.confirmOver2000) {
      return ok({ preview: base });
    }

    const id = generateConfirmationId();
    const expiresAt = new Date(now.getTime() + CONFIRMATION_TTL_MS);
    await tx.insert(confirmations).values({
      id,
      userId,
      cartId: cart.id,
      restaurantId: cart.restaurantId,
      cartHash: hash,
      total,
      status: "active",
      requiresOver2000Ack,
      expiresAt,
      createdAt: now,
    });

    return ok({ preview: { ...base, confirmationId: id, expiresAt } });
  });
}

/**
 * PLAN §4/§5 place_order(confirmation_id), single argument.
 * One transaction: lock confirmation FOR UPDATE, then the cart. Re-check owner, status,
 * expiry, cart hash, total, closed restaurant, and guardrails. Mark confirmation used and
 * cart converted. Replays and parallel calls are rejected.
 */
export async function placeOrder(
  db: Db,
  userId: string,
  profile: CommerceProfile,
  confirmationId: string,
  options: { now?: Date } = {},
): Promise<ServiceResult<{ order: PlacedOrderData }>> {
  if (typeof confirmationId !== "string" || confirmationId.trim() === "") {
    return fail("confirmation_not_found", "A confirmation id is required. Run preview_order first.");
  }
  const now = options.now ?? new Date();

  try {
    return await db.transaction(async (tx) => {
      const [confirmation] = await tx
        .select()
        .from(confirmations)
        .where(eq(confirmations.id, confirmationId))
        .limit(1)
        .for("update");
      if (!confirmation || confirmation.userId !== userId) {
        return fail("confirmation_not_found", "No valid preview matches this confirmation id.");
      }
      if (confirmation.status === "used") {
        return fail("confirmation_used", "This confirmation id was already used.");
      }
      if (confirmation.status !== "active") {
        return fail(
          "confirmation_expired",
          "This confirmation is no longer valid. Run preview_order again.",
        );
      }
      if (confirmation.expiresAt.getTime() <= now.getTime()) {
        await tx
          .update(confirmations)
          .set({ status: "expired" })
          .where(eq(confirmations.id, confirmation.id));
        return fail("confirmation_expired", "This confirmation expired. Run preview_order again.");
      }

      const [cart] = await tx
        .select()
        .from(carts)
        .where(eq(carts.id, confirmation.cartId))
        .limit(1)
        .for("update");
      if (!cart || cart.userId !== userId || cart.status !== "open") {
        return fail("cart_changed", "The cart changed after the preview. Run preview_order again.");
      }

      const lines = await loadCartLines(tx, cart.id);
      if (lines.length === 0) {
        return fail("cart_changed", "The cart is empty. Run preview_order again.");
      }
      const total = cartLinesTotal(lines);
      const hash = cartLinesHash(userId, cart.restaurantId, lines);
      if (
        cart.restaurantId !== confirmation.restaurantId ||
        hash !== confirmation.cartHash ||
        total !== confirmation.total
      ) {
        return fail("cart_changed", "The cart changed after the preview. Run preview_order again.");
      }

      const [restaurant] = await tx
        .select()
        .from(restaurants)
        .where(eq(restaurants.id, cart.restaurantId))
        .limit(1);
      if (!restaurant) {
        return fail("cart_changed", "The restaurant is no longer available.");
      }
      if (!restaurant.isOpen) {
        return fail("restaurant_closed", `${restaurant.name} is closed and cannot take orders.`);
      }

      for (const line of lines) {
        const verdict = checkDishForCart(line.dish, profile);
        if (!verdict.ok) {
          return fail(verdict.code, verdict.message, {
            dishId: line.dish.id,
            reason: verdict.reason,
          });
        }
      }

      const address = addressSnapshot(profile, restaurant.city);
      const eta = maxEtaMinutes(lines, restaurant, profile);
      const items = lineViews(lines);

      const [order] = await tx
        .insert(orders)
        .values({
          userId,
          restaurantId: restaurant.id,
          confirmationId: confirmation.id,
          status: "PLACED",
          subtotal: total,
          total,
          address,
          placedAt: now,
        })
        .returning();

      await tx.insert(orderItems).values(
        lines.map((line) => ({
          orderId: order.id,
          dishId: line.dish.id,
          name: line.dish.name,
          unitPrice: line.dish.price,
          quantity: line.quantity,
        })),
      );
      await tx.insert(orderEvents).values({
        orderId: order.id,
        status: "PLACED",
        at: now,
      });
      await tx.update(confirmations).set({ status: "used", usedAt: now }).where(
        eq(confirmations.id, confirmation.id),
      );
      await tx.update(carts).set({ status: "converted", updatedAt: now }).where(
        eq(carts.id, cart.id),
      );

      return ok({
        order: {
          id: order.id,
          confirmationId: confirmation.id,
          restaurantId: restaurant.id,
          restaurantName: restaurant.name,
          status: "PLACED" as const,
          items,
          total,
          etaMinutes: eta,
          address,
          placedAt: now,
        },
      });
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      return fail("confirmation_used", "This confirmation id was already used.");
    }
    throw error;
  }
}

async function advanceOrderRow(
  tx: Db,
  order: OrderRow,
  now: Date,
  speed: number,
): Promise<OrderRow> {
  if (order.status === "CANCELLED" || order.status === "DELIVERED") return order;
  const derived = deriveStatus(order.placedAt, now, speed);
  const newStatuses = nextStatuses(order.status, derived);
  if (newStatuses.length === 0) return order;

  for (const status of newStatuses) {
    await tx.insert(orderEvents).values({
      orderId: order.id,
      status,
      at: statusReachedAt(order.placedAt, status, speed),
    });
  }
  const nextStatus = newStatuses[newStatuses.length - 1];
  const [updated] = await tx
    .update(orders)
    .set({ status: nextStatus })
    .where(eq(orders.id, order.id))
    .returning();
  return updated;
}

async function loadOrderView(
  db: Db,
  order: OrderRow,
  profile: CommerceProfile | null | undefined,
): Promise<OrderView> {
  const itemRows = await db
    .select({ item: orderItems, dish: dishes })
    .from(orderItems)
    .leftJoin(dishes, eq(orderItems.dishId, dishes.id))
    .where(eq(orderItems.orderId, order.id));

  const [restaurant] = await db
    .select()
    .from(restaurants)
    .where(eq(restaurants.id, order.restaurantId))
    .limit(1);

  const eventRows = await db
    .select({ status: orderEvents.status, at: orderEvents.at })
    .from(orderEvents)
    .where(eq(orderEvents.orderId, order.id))
    .orderBy(orderEvents.at);

  const items: OrderLineView[] = itemRows
    .map((row) => ({
      dishId: row.item.dishId,
      name: row.item.name,
      quantity: row.item.quantity,
      unitPrice: row.item.unitPrice,
      lineTotal: row.item.unitPrice * row.item.quantity,
    }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.dishId.localeCompare(b.dishId));

  let eta = 0;
  if (restaurant && itemRows.length > 0) {
    const location: { lat: number; lng: number } = profile
      ? profileLocation(profile, restaurant.city)
      : { lat: restaurant.lat, lng: restaurant.lng };
    eta = Math.max(
      ...itemRows.map((row) =>
        etaMinutes((row.dish as DishRecord | null)?.prepMinutes ?? 0, restaurant, location),
      ),
    );
  }

  const events: OrderEventView[] = eventRows.map((event) => ({
    status: event.status,
    at: event.at,
  }));
  if (events.length === 0) events.push({ status: "PLACED", at: order.placedAt });

  return {
    id: order.id,
    restaurantId: order.restaurantId,
    restaurantName: restaurant?.name ?? order.restaurantId,
    status: order.status,
    items,
    total: order.total,
    placedAt: order.placedAt,
    events,
    etaMinutes: eta,
    etaAt: promisedEtaAt(order.placedAt, eta),
    canCancel: canCancelStatus(order.status),
    cancelledAt: order.cancelledAt,
    cancelReason: order.cancelReason,
  };
}

/**
 * PLAN §5 track_order. Default order: the user's latest active order, else the latest order.
 * Advances the simulator on read and writes each newly reached status to order_events once.
 */
export async function trackOrder(
  db: Db,
  userId: string,
  options: {
    orderId?: string;
    profile?: CommerceProfile | null;
    now?: Date;
    speed?: number;
  } = {},
): Promise<ServiceResult<{ order: OrderView }>> {
  const now = options.now ?? new Date();
  const speed = options.speed ?? currentSimSpeed();

  if (options.orderId !== undefined && !isUuid(options.orderId)) {
    return fail("order_not_found", "Order not found.");
  }

  return db.transaction(async (tx) => {
    let row: OrderRow | undefined;

    if (options.orderId !== undefined) {
      const rows = await tx
        .select()
        .from(orders)
        .where(and(eq(orders.id, options.orderId), eq(orders.userId, userId)))
        .limit(1)
        .for("update");
      row = rows[0];
    } else {
      const recent = await tx
        .select()
        .from(orders)
        .where(eq(orders.userId, userId))
        .orderBy(desc(orders.placedAt))
        .limit(20);
      const chosen =
        recent.find((order) => order.status !== "DELIVERED" && order.status !== "CANCELLED") ??
        recent[0];
      if (chosen) {
        const locked = await tx
          .select()
          .from(orders)
          .where(eq(orders.id, chosen.id))
          .limit(1)
          .for("update");
        row = locked[0];
      }
    }

    if (!row) {
      return fail(
        "order_not_found",
        options.orderId !== undefined ? "Order not found." : "You have no orders yet.",
      );
    }

    const advanced = await advanceOrderRow(tx, row, now, speed);
    return ok({ order: await loadOrderView(tx, advanced, options.profile) });
  });
}

/**
 * PLAN §4/§5 cancel_order. Allowed only in PLACED and ACCEPTED. Later statuses return
 * cannot_cancel and leave the advanced status in place. Cancelling twice is idempotent.
 */
export async function cancelOrder(
  db: Db,
  userId: string,
  orderId: string,
  options: {
    reason?: string;
    profile?: CommerceProfile | null;
    now?: Date;
    speed?: number;
  } = {},
): Promise<ServiceResult<{ order: OrderView }>> {
  if (!isUuid(orderId)) return fail("order_not_found", "Order not found.");
  const now = options.now ?? new Date();
  const speed = options.speed ?? currentSimSpeed();

  return db.transaction(async (tx) => {
    const rows = await tx
      .select()
      .from(orders)
      .where(and(eq(orders.id, orderId), eq(orders.userId, userId)))
      .limit(1)
      .for("update");
    let order = rows[0];
    if (!order) return fail("order_not_found", "Order not found.");

    if (order.status === "CANCELLED") {
      return ok({ order: await loadOrderView(tx, order, options.profile) });
    }

    order = await advanceOrderRow(tx, order, now, speed);
    if (!canCancelStatus(order.status)) {
      return fail(
        "cannot_cancel",
        `Order is ${order.status} and can no longer be cancelled.`,
        { status: order.status },
      );
    }

    const [updated] = await tx
      .update(orders)
      .set({
        status: "CANCELLED",
        cancelledAt: now,
        cancelReason: options.reason?.trim() || null,
      })
      .where(eq(orders.id, order.id))
      .returning();
    await tx.insert(orderEvents).values({
      orderId: order.id,
      status: "CANCELLED",
      at: now,
    });
    return ok({ order: await loadOrderView(tx, updated, options.profile) });
  });
}
