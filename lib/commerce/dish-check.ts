import { checkDish, type DishLike, type ProfileLike } from "../guardrails";
import type { DishRecord } from "./records";

export function toDishLike(dish: DishRecord): DishLike {
  return {
    name: dish.name,
    veg_type: dish.vegType,
    jain_friendly: dish.jainFriendly,
    allergens: dish.allergens,
  };
}

export function isDishSafe(dish: DishRecord, profile: ProfileLike): boolean {
  return checkDish(toDishLike(dish), profile).ok;
}

export type DishVerdict =
  | { ok: true }
  | {
      ok: false;
      code: "allergen_conflict" | "diet_conflict";
      reason: string;
      message: string;
    };

/** Guardrail result for one dish against the effective profile. Allergen wins over diet. */
export function checkDishForCart(dish: DishRecord, profile: ProfileLike): DishVerdict {
  const result = checkDish(toDishLike(dish), profile);
  if (result.ok) return { ok: true };

  const allergenReason = result.reasons.find((reason) => reason.startsWith("allergen:"));
  if (allergenReason) {
    const allergen = allergenReason.slice("allergen:".length).replace(/_/g, " ");
    return {
      ok: false,
      code: "allergen_conflict",
      reason: allergenReason,
      message: `${dish.name} contains ${allergen}, which is on your allergen list.`,
    };
  }

  return {
    ok: false,
    code: "diet_conflict",
    reason: result.reasons[0] ?? `diet:${profile.diet}`,
    message: `${dish.name} does not fit your ${profile.diet} diet.`,
  };
}

/** Unique blocker codes for all lines, for display in the cart and preview. */
export function cartBlockers(
  lines: ReadonlyArray<{ dish: DishRecord }>,
  profile: ProfileLike,
): string[] {
  const blockers = new Set<string>();
  for (const line of lines) {
    const verdict = checkDishForCart(line.dish, profile);
    if (!verdict.ok) blockers.add(verdict.reason);
  }
  return [...blockers];
}
