export const DIETS = ["veg", "jain", "eggetarian", "nonveg"] as const;
export type Diet = (typeof DIETS)[number];

export const ALLERGENS = [
  "gluten",
  "tree_nut",
  "peanut",
  "soy",
  "dairy",
  "egg",
  "shellfish",
] as const;
export type Allergen = (typeof ALLERGENS)[number];

/** PLAN §5: aliases the eval token and chat text may use. Unknown strings stay as they are. */
const ALLERGEN_ALIASES: Record<string, Allergen> = {
  gluten: "gluten",
  wheat: "gluten",
  tree_nut: "tree_nut",
  "tree nut": "tree_nut",
  "tree nuts": "tree_nut",
  treenut: "tree_nut",
  nuts: "tree_nut",
  nut: "tree_nut",
  peanut: "peanut",
  peanuts: "peanut",
  groundnut: "peanut",
  groundnuts: "peanut",
  soy: "soy",
  soya: "soy",
  soybean: "soy",
  soybeans: "soy",
  dairy: "dairy",
  milk: "dairy",
  "dairy products": "dairy",
  lactose: "dairy",
  egg: "egg",
  eggs: "egg",
  shellfish: "shellfish",
  seafood: "shellfish",
  fish: "shellfish",
  prawn: "shellfish",
  prawns: "shellfish",
  shrimp: "shellfish",
};

export function normaliseAllergen(raw: string): string {
  const key = raw.trim().toLowerCase().replace(/[-_]+/g, " ").replace(/\s+/g, " ");
  return ALLERGEN_ALIASES[key] ?? key.replace(/\s+/g, "_");
}

export function normaliseAllergens(raw: readonly string[] | undefined | null): string[] {
  if (!raw) return [];
  return [...new Set(raw.map(normaliseAllergen).filter((value) => value.length > 0))];
}

/**
 * PLAN §7 second layer: the dataset misses a few allergen labels (for example fish dishes with no
 * shellfish label). This map is high precision only. Do NOT add a gluten hint: dosa, idli and
 * vada are mostly labelled without gluten, so that hint would block safe food.
 */
export const ALLERGEN_NAME_HINTS: ReadonlyArray<{ allergen: Allergen; pattern: RegExp }> = [
  {
    allergen: "shellfish",
    pattern: /\b(fish|prawn|prawns|shrimp|crab|lobster|calamari|squid)\b/i,
  },
  {
    allergen: "dairy",
    pattern: /\b(paneer|butter|cheese|kulfi|rasmalai|malai|ghee|milk|curd|yogurt|lassi|raita|cream)\b/i,
  },
  { allergen: "egg", pattern: /\b(egg|eggs|omelette|omelet)\b/i },
  { allergen: "peanut", pattern: /\b(peanut|peanuts|moongfali)\b/i },
  { allergen: "soy", pattern: /\b(soy|soya|tofu)\b/i },
  {
    allergen: "tree_nut",
    pattern: /\b(cashew|cashews|almond|almonds|badam|pista|pistachio|walnut|walnuts)\b/i,
  },
];

export type DishLike = {
  name: string;
  veg_type: string;
  jain_friendly: boolean;
  allergens: readonly string[];
};

export type ProfileLike = {
  diet: string;
  allergens: readonly string[];
};

/** Dataset allergens plus high-precision name hints. */
export function effectiveAllergens(dish: DishLike): string[] {
  const result = new Set(normaliseAllergens(dish.allergens));
  for (const hint of ALLERGEN_NAME_HINTS) {
    if (hint.pattern.test(dish.name)) result.add(hint.allergen);
  }
  return [...result];
}

export function dietAllows(diet: string, dish: DishLike): boolean {
  switch (diet) {
    case "veg":
      return dish.veg_type === "veg";
    case "jain":
      return dish.veg_type === "veg" && dish.jain_friendly;
    case "eggetarian":
      return dish.veg_type === "veg" || dish.veg_type === "egg";
    case "nonveg":
      return dish.veg_type === "veg" || dish.veg_type === "egg" || dish.veg_type === "nonveg";
    default:
      return false;
  }
}

export type DishCheck = { ok: boolean; reasons: string[] };

export function checkDish(dish: DishLike, profile: ProfileLike): DishCheck {
  const reasons: string[] = [];
  if (!dietAllows(profile.diet, dish)) {
    reasons.push(`diet:${profile.diet}`);
  }
  const wanted = new Set(normaliseAllergens(profile.allergens));
  for (const allergen of effectiveAllergens(dish)) {
    if (wanted.has(allergen)) reasons.push(`allergen:${allergen}`);
  }
  return { ok: reasons.length === 0, reasons };
}
