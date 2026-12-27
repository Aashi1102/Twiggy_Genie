import { createHash, randomBytes } from "node:crypto";

export const MAX_ITEM_QTY = 20;
export const MAX_CART_UNITS = 50;
export const OVER_2000_LIMIT = 2000;
export const CONFIRMATION_TTL_MINUTES = 10;
export const CONFIRMATION_TTL_MS = CONFIRMATION_TTL_MINUTES * 60 * 1000;
export const DEFAULT_BUDGET_FALLBACK = 500;

export type QtyMode = "add" | "set";

export function computeLineTotal(unitPrice: number, quantity: number): number {
  return unitPrice * quantity;
}

export function computeCartTotal(
  items: ReadonlyArray<{ unitPrice: number; quantity: number }>,
): number {
  return items.reduce((sum, item) => sum + item.unitPrice * item.quantity, 0);
}

export function computeCartUnits(items: ReadonlyArray<{ quantity: number }>): number {
  return items.reduce((sum, item) => sum + item.quantity, 0);
}

export function nextQuantity(existing: number, quantity: number, mode: QtyMode): number {
  return mode === "set" ? quantity : existing + quantity;
}

export function isQuantityValidForMode(quantity: number, mode: QtyMode): boolean {
  if (!Number.isInteger(quantity)) return false;
  if (mode === "set") return quantity >= 0 && quantity <= MAX_ITEM_QTY;
  return quantity >= 1 && quantity <= MAX_ITEM_QTY;
}

/** PLAN §3: sha256(user_id | restaurant_id | sorted(dish_id:quantity:price)). */
export function computeCartHash(
  userId: string,
  restaurantId: string,
  items: ReadonlyArray<{ dishId: string; quantity: number; unitPrice: number }>,
): string {
  const sorted = [...items].sort((a, b) => a.dishId.localeCompare(b.dishId));
  const payload = [
    userId,
    restaurantId,
    sorted.map((item) => `${item.dishId}:${item.quantity}:${item.unitPrice}`).join(","),
  ].join("|");
  return createHash("sha256").update(payload).digest("hex");
}

/** Confirmation id: cfm_ + 16 random bytes. */
export function generateConfirmationId(): string {
  return `cfm_${randomBytes(16).toString("base64url")}`;
}

export function isOver2000(total: number): boolean {
  return total > OVER_2000_LIMIT;
}
