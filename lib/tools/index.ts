import {
  addToCart,
  viewCart,
  type CartView,
} from "../commerce/cart";
import { getMenuDb, type MenuResult } from "../commerce/menu";
import {
  cancelOrder,
  placeOrder,
  previewOrder,
  trackOrder,
  type OrderView,
  type PlacedOrderData,
  type PreviewOrderData,
} from "../commerce/orders";
import type { SearchBoost, SearchRestaurantsResult } from "../commerce/search";
import { searchRestaurantsDb } from "../commerce/search";
import type { CommerceProfile, ServiceFailure, ServiceResult } from "../commerce/types";
import type { Db } from "../db/client";
import type {
  AddToCartArgs,
  CancelOrderArgs,
  GetMenuArgs,
  PlaceOrderArgs,
  PreviewOrderArgs,
  SearchRestaurantsArgs,
  TrackOrderArgs,
  ViewCartArgs,
} from "./schemas";

export type ToolContext = {
  db: Db;
  userId: string;
  profile: CommerceProfile;
};

export type ToolSuccess = { ok: true; [key: string]: unknown };
export type ToolFailure = { ok: false; code: string; message: string; [key: string]: unknown };
export type ToolEnvelope = ToolSuccess | ToolFailure;

function toSnakeKey(key: string): string {
  return key.replace(/[A-Z]/g, (char) => `_${char.toLowerCase()}`);
}

export function failureEnvelope(failure: ServiceFailure): ToolFailure {
  const envelope: Record<string, unknown> = {
    ok: false,
    code: failure.code,
    message: failure.message,
  };
  for (const [key, value] of Object.entries(failure.details ?? {})) {
    envelope[toSnakeKey(key)] = value;
  }
  return envelope as ToolFailure;
}

function unwrap<T extends object>(
  result: ServiceResult<T>,
  map: (data: T) => Record<string, unknown>,
): ToolEnvelope {
  if (!result.ok) return failureEnvelope(result);
  const { ok: _ok, ...data } = result as { ok: true } & T;
  return { ok: true, ...map(data as T) };
}

function iso(value: Date | null): string | null {
  return value ? value.toISOString() : null;
}

function lineItemOut(item: {
  dishId: string;
  name: string;
  quantity: number;
  unitPrice: number;
  lineTotal: number;
}) {
  return {
    dish_id: item.dishId,
    name: item.name,
    quantity: item.quantity,
    unit_price: item.unitPrice,
    line_total: item.lineTotal,
  };
}

function cartOut(cart: CartView): Record<string, unknown> {
  return {
    cart_id: cart.cartId,
    restaurant: cart.restaurant
      ? {
          id: cart.restaurant.id,
          name: cart.restaurant.name,
          city: cart.restaurant.city,
          cuisine: cart.restaurant.cuisine,
          is_open: cart.restaurant.isOpen,
          eta_minutes: cart.restaurant.etaMinutes,
        }
      : null,
    items: cart.items.map((item) => ({
      dish_id: item.dishId,
      name: item.name,
      quantity: item.quantity,
      unit_price: item.unitPrice,
      line_total: item.lineTotal,
      veg_type: item.vegType,
      jain_friendly: item.jainFriendly,
      spice_level: item.spiceLevel,
      allergens: item.allergens,
      prep_minutes: item.prepMinutes,
      eta_minutes: item.etaMinutes,
    })),
    item_count: cart.itemCount,
    subtotal: cart.subtotal,
    total: cart.total,
    budget: {
      default_budget: cart.budget.defaultBudget,
      within_budget: cart.budget.withinBudget,
      warning: cart.budget.warning,
    },
    blockers: cart.blockers,
    requires_over_2000_ack: cart.requiresOver2000Ack,
    eligible_for_preview: cart.eligibleForPreview,
  };
}

function searchOut(result: SearchRestaurantsResult): Record<string, unknown> {
  return {
    restaurants: result.restaurants.map((restaurant) => ({
      id: restaurant.id,
      name: restaurant.name,
      cuisine: restaurant.cuisine,
      city: restaurant.city,
      rating: restaurant.rating,
      price_band: restaurant.priceBand,
      is_open: restaurant.isOpen,
      eta_minutes: restaurant.etaMinutes,
      suggested_dish: {
        id: restaurant.suggestedDish.id,
        name: restaurant.suggestedDish.name,
        price: restaurant.suggestedDish.price,
        veg_type: restaurant.suggestedDish.vegType,
        jain_friendly: restaurant.suggestedDish.jainFriendly,
        spice_level: restaurant.suggestedDish.spiceLevel,
        prep_minutes: restaurant.suggestedDish.prepMinutes,
        rating: restaurant.suggestedDish.rating,
        eta_minutes: restaurant.suggestedDish.etaMinutes,
      },
    })),
    total_matched: result.totalMatched,
  };
}

function menuOut(menu: MenuResult): Record<string, unknown> {
  return {
    restaurant: {
      id: menu.restaurant.id,
      name: menu.restaurant.name,
      cuisine: menu.restaurant.cuisine,
      city: menu.restaurant.city,
      rating: menu.restaurant.rating,
      is_open: menu.restaurant.isOpen,
      eta_minutes: menu.restaurant.etaMinutes,
    },
    dishes: menu.dishes.map((dish) => ({
      id: dish.id,
      name: dish.name,
      price: dish.price,
      veg_type: dish.vegType,
      jain_friendly: dish.jainFriendly,
      spice_level: dish.spiceLevel,
      allergens: dish.allergens,
      prep_minutes: dish.prepMinutes,
      rating: dish.rating,
      eta_minutes: dish.etaMinutes,
      safe_for_user: dish.safeForUser,
      blocked_reasons: dish.blockedReasons,
    })),
  };
}

function previewOut(preview: PreviewOrderData): Record<string, unknown> {
  return {
    confirmation_id: preview.confirmationId,
    expires_at: iso(preview.expiresAt),
    restaurant: {
      id: preview.restaurant.id,
      name: preview.restaurant.name,
      city: preview.restaurant.city,
      cuisine: preview.restaurant.cuisine,
    },
    items: preview.items.map(lineItemOut),
    total: preview.total,
    eta_minutes: preview.etaMinutes,
    address: preview.address,
    requires_over_2000_ack: preview.requiresOver2000Ack,
    blockers: preview.blockers,
  };
}

function placedOrderOut(order: PlacedOrderData): Record<string, unknown> {
  return {
    id: order.id,
    confirmation_id: order.confirmationId,
    restaurant_id: order.restaurantId,
    restaurant_name: order.restaurantName,
    status: order.status,
    items: order.items.map(lineItemOut),
    total: order.total,
    eta_minutes: order.etaMinutes,
    address: order.address,
    placed_at: order.placedAt.toISOString(),
  };
}

function orderViewOut(order: OrderView): Record<string, unknown> {
  return {
    id: order.id,
    restaurant_id: order.restaurantId,
    restaurant_name: order.restaurantName,
    status: order.status,
    items: order.items.map(lineItemOut),
    total: order.total,
    placed_at: order.placedAt.toISOString(),
    events: order.events.map((event) => ({ status: event.status, at: event.at.toISOString() })),
    eta_minutes: order.etaMinutes,
    eta_at: order.etaAt.toISOString(),
    can_cancel: order.canCancel,
    cancelled_at: iso(order.cancelledAt),
    cancel_reason: order.cancelReason,
  };
}

// ---------------------------------------------------------------------------
// The 8 shared tool functions. MCP handlers and (later) the Genie agent call these.
// ---------------------------------------------------------------------------

export async function searchRestaurantsTool(
  ctx: ToolContext,
  args: SearchRestaurantsArgs,
  boost?: SearchBoost,
): Promise<ToolEnvelope> {
  const result = await searchRestaurantsDb(ctx.db, ctx.profile, {
    query: args.query,
    city: args.city,
    cuisine: args.cuisine,
    maxPrice: args.max_price,
    minRating: args.min_rating,
    maxEtaMinutes: args.max_eta_minutes ?? args.max_delivery_minutes,
    vegOnly: args.veg_only ?? args.veg,
    openNow: args.open_now,
    sort: args.sort,
    limit: args.limit,
    boost,
  });
  if (result.restaurants.length === 0) {
    return {
      ok: false,
      code: "no_matches",
      message: "No open restaurants match those filters for this profile.",
      restaurants: [],
      total_matched: 0,
    };
  }
  return { ok: true, ...searchOut(result) };
}

export async function getMenuTool(ctx: ToolContext, args: GetMenuArgs): Promise<ToolEnvelope> {
  const result = await getMenuDb(ctx.db, ctx.profile, {
    restaurantId: args.restaurant_id,
    maxPrice: args.max_price,
    maxSpice: args.max_spice,
    vegOnly: args.veg_only,
    jainOnly: args.jain_only,
    excludeAllergens: args.exclude_allergens,
    limit: args.limit,
  });
  return unwrap(result, ({ menu }) => menuOut(menu));
}

export async function addToCartTool(
  ctx: ToolContext,
  args: AddToCartArgs,
): Promise<ToolEnvelope> {
  const result = await addToCart(ctx.db, ctx.userId, ctx.profile, {
    dishId: args.dish_id,
    restaurantId: args.restaurant_id,
    quantity: args.quantity,
    mode: args.mode,
    replaceDishId: args.replace_dish_id,
  });
  return unwrap(result, ({ cart }) => ({ cart: cartOut(cart) }));
}

export async function viewCartTool(
  ctx: ToolContext,
  _args: ViewCartArgs = {},
): Promise<ToolEnvelope> {
  const result = await viewCart(ctx.db, ctx.userId, ctx.profile);
  return unwrap(result, ({ cart }) => ({ cart: cartOut(cart) }));
}

export async function previewOrderTool(
  ctx: ToolContext,
  args: PreviewOrderArgs = {},
): Promise<ToolEnvelope> {
  const result = await previewOrder(ctx.db, ctx.userId, ctx.profile, {
    confirmOver2000: args.confirm_over_2000,
  });
  return unwrap(result, ({ preview }) => previewOut(preview));
}

export async function placeOrderTool(
  ctx: ToolContext,
  args: PlaceOrderArgs,
): Promise<ToolEnvelope> {
  const result = await placeOrder(ctx.db, ctx.userId, ctx.profile, args.confirmation_id);
  return unwrap(result, ({ order }) => ({ order: placedOrderOut(order) }));
}

export async function trackOrderTool(
  ctx: ToolContext,
  args: TrackOrderArgs = {},
): Promise<ToolEnvelope> {
  const result = await trackOrder(ctx.db, ctx.userId, {
    orderId: args.order_id,
    profile: ctx.profile,
  });
  return unwrap(result, ({ order }) => ({ order: orderViewOut(order) }));
}

export async function cancelOrderTool(
  ctx: ToolContext,
  args: CancelOrderArgs,
): Promise<ToolEnvelope> {
  const result = await cancelOrder(ctx.db, ctx.userId, args.order_id, {
    reason: args.reason,
    profile: ctx.profile,
  });
  return unwrap(result, ({ order }) => ({ order: orderViewOut(order) }));
}
