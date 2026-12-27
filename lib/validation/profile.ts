import { cityCentre, findCity, type City } from "../commerce/cities";
import { normaliseAllergens, type Diet } from "../guardrails";

export const DEFAULT_BUDGET = 500;
export const MAX_BUDGET = 100_000;
export const MIN_PASSWORD_LENGTH = 8;
export const MAX_PASSWORD_LENGTH = 128;
export const MAX_ALLERGENS = 30;

export type ParseFailure = { ok: false; error: string; message: string; field?: string };
export type ParseResult<T> = { ok: true; value: T } | ParseFailure;

function fail(error: string, message: string, field?: string): ParseFailure {
  return field ? { ok: false, error, message, field } : { ok: false, error, message };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const DIET_ALIASES: Record<string, Diet> = {
  veg: "veg",
  vegetarian: "veg",
  "pure veg": "veg",
  "pure vegetarian": "veg",
  jain: "jain",
  eggetarian: "eggetarian",
  eggitarian: "eggetarian",
  "egg etarian": "eggetarian",
  "egg-etarian": "eggetarian",
  "egg vegetarian": "eggetarian",
  nonveg: "nonveg",
  "non veg": "nonveg",
  nonvegetarian: "nonveg",
  "non vegetarian": "nonveg",
};

/** Accepts diet names and aliases, case-insensitive. Returns null for anything else. */
export function parseDiet(value: unknown): Diet | null {
  if (typeof value !== "string") return null;
  const key = value
    .trim()
    .toLowerCase()
    .replace(/[-_]+/g, " ")
    .replace(/\s+/g, " ");
  return DIET_ALIASES[key] ?? null;
}

const CITY_ALIASES: Record<string, string> = {
  bangalore: "Bengaluru",
  bombay: "Mumbai",
  madras: "Chennai",
  "new delhi": "Delhi",
};

/** Accepts the six dataset city names, case-insensitive, plus common aliases. */
export function parseCity(value: unknown): City | null {
  if (typeof value !== "string") return null;
  const raw = value.trim();
  if (!raw) return null;
  return findCity(raw) ?? findCity(CITY_ALIASES[raw.toLowerCase()]) ?? null;
}

/**
 * Allergens: missing/null → []. Strings in the array are normalised with the
 * alias table in lib/guardrails.ts. Unknown names are kept (not rejected).
 */
export function parseAllergensInput(value: unknown): ParseResult<string[]> {
  if (value === undefined || value === null) return { ok: true, value: [] };
  if (!Array.isArray(value)) {
    return fail("invalid_allergens", "allergens must be an array of strings.", "allergens");
  }
  if (value.length > MAX_ALLERGENS) {
    return fail("invalid_allergens", `allergens can have at most ${MAX_ALLERGENS} items.`, "allergens");
  }
  if (!value.every((item) => typeof item === "string")) {
    return fail("invalid_allergens", "allergens must be an array of strings.", "allergens");
  }
  return { ok: true, value: normaliseAllergens(value as string[]) };
}

/** Whole rupees from 1 to MAX_BUDGET. Accepts numeric strings. Returns null if invalid. */
export function parseBudget(value: unknown): number | null {
  let candidate: unknown = value;
  if (typeof value === "string") {
    const trimmed = value.trim();
    candidate = trimmed === "" ? Number.NaN : Number(trimmed);
  }
  if (typeof candidate !== "number" || !Number.isFinite(candidate)) return null;
  if (!Number.isInteger(candidate) || candidate < 1 || candidate > MAX_BUDGET) return null;
  return candidate;
}

export type EvalTokenProfile = {
  diet: Diet;
  allergens: string[];
  city: City;
  budget: number;
  lat: number;
  lng: number;
};

/**
 * PLAN §5 POST /api/eval/token body.
 *   { "diet": "veg" | "jain" | "eggetarian" | "nonveg", "allergens": [...], "city": "...", "budget": 500 }
 * Missing allergens → [], missing budget → 500. Unknown diet or city → error.
 * Unknown keys are ignored. Allergen aliases are normalised; unknown allergens are kept.
 */
export function parseEvalTokenBody(raw: unknown): ParseResult<EvalTokenProfile> {
  if (!isObject(raw)) {
    return fail("invalid_body", "Body must be a JSON object.");
  }

  const diet = parseDiet(raw.diet);
  if (!diet) {
    return fail(
      "invalid_diet",
      "diet is required and must be veg, jain, eggetarian, or nonveg (aliases accepted).",
      "diet",
    );
  }

  const city = parseCity(raw.city);
  if (!city) {
    return fail(
      "invalid_city",
      "city is required and must be one of Bengaluru, Mumbai, Delhi, Hyderabad, Chennai, or Pune.",
      "city",
    );
  }

  const allergens = parseAllergensInput(raw.allergens);
  if (!allergens.ok) return allergens;

  let budget = DEFAULT_BUDGET;
  if (raw.budget !== undefined && raw.budget !== null) {
    const parsedBudget = parseBudget(raw.budget);
    if (parsedBudget === null) {
      return fail(
        "invalid_budget",
        `budget must be a whole number from 1 to ${MAX_BUDGET}.`,
        "budget",
      );
    }
    budget = parsedBudget;
  }

  const { lat, lng } = cityCentre(city);
  return { ok: true, value: { diet, allergens: allergens.value, city, budget, lat, lng } };
}

export type SignupInput = {
  email: string;
  password: string;
  name: string | null;
  addressLine: string;
  city: City;
  lat: number;
  lng: number;
  diet: Diet;
  allergens: string[];
  defaultBudget: number;
};

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function parseSignupBody(raw: unknown): ParseResult<SignupInput> {
  if (!isObject(raw)) return fail("invalid_body", "Body must be a JSON object.");

  const emailRaw = raw.email;
  if (typeof emailRaw !== "string") {
    return fail("invalid_email", "A valid email is required.", "email");
  }
  const email = emailRaw.trim().toLowerCase();
  if (email.length === 0 || email.length > 254 || !EMAIL_PATTERN.test(email)) {
    return fail("invalid_email", "A valid email is required.", "email");
  }

  const password = raw.password;
  if (
    typeof password !== "string" ||
    password.length < MIN_PASSWORD_LENGTH ||
    password.length > MAX_PASSWORD_LENGTH
  ) {
    return fail(
      "invalid_password",
      `Password must be ${MIN_PASSWORD_LENGTH} to ${MAX_PASSWORD_LENGTH} characters.`,
      "password",
    );
  }

  let name: string | null = null;
  if (raw.name !== undefined && raw.name !== null) {
    if (typeof raw.name !== "string") {
      return fail("invalid_name", "name must be a string.", "name");
    }
    const trimmed = raw.name.trim();
    if (trimmed.length > 80) return fail("invalid_name", "name can have at most 80 characters.", "name");
    name = trimmed.length > 0 ? trimmed : null;
  }

  const city = parseCity(raw.city);
  if (!city) {
    return fail(
      "invalid_city",
      "city is required and must be one of Bengaluru, Mumbai, Delhi, Hyderabad, Chennai, or Pune.",
      "city",
    );
  }

  let addressLine = `${city} city centre`;
  if (raw.addressLine !== undefined && raw.addressLine !== null) {
    if (typeof raw.addressLine !== "string") {
      return fail("invalid_address", "addressLine must be a string.", "addressLine");
    }
    const trimmed = raw.addressLine.trim();
    if (trimmed.length > 200) {
      return fail("invalid_address", "addressLine can have at most 200 characters.", "addressLine");
    }
    if (trimmed.length > 0) addressLine = trimmed;
  }

  const diet = parseDiet(raw.diet);
  if (!diet) {
    return fail(
      "invalid_diet",
      "diet is required and must be veg, jain, eggetarian, or nonveg (aliases accepted).",
      "diet",
    );
  }

  const allergens = parseAllergensInput(raw.allergens);
  if (!allergens.ok) return allergens;

  let defaultBudget = DEFAULT_BUDGET;
  if (raw.budget !== undefined && raw.budget !== null) {
    const parsedBudget = parseBudget(raw.budget);
    if (parsedBudget === null) {
      return fail(
        "invalid_budget",
        `budget must be a whole number from 1 to ${MAX_BUDGET}.`,
        "budget",
      );
    }
    defaultBudget = parsedBudget;
  }

  const { lat, lng } = cityCentre(city);
  return {
    ok: true,
    value: {
      email,
      password,
      name,
      addressLine,
      city,
      lat,
      lng,
      diet,
      allergens: allergens.value,
      defaultBudget,
    },
  };
}

export type ProfilePatch = {
  name?: string | null;
  addressLine?: string;
  city?: City;
  diet?: Diet;
  allergens?: string[];
  defaultBudget?: number;
};

/** PLAN M1: partial update of a profile. At least one recognised field is required. */
export function parseProfilePatch(raw: unknown): ParseResult<ProfilePatch> {
  if (!isObject(raw)) return fail("invalid_body", "Body must be a JSON object.");

  const patch: ProfilePatch = {};

  if ("name" in raw) {
    if (raw.name === null) {
      patch.name = null;
    } else if (typeof raw.name === "string") {
      const trimmed = raw.name.trim();
      if (trimmed.length > 80) return fail("invalid_name", "name can have at most 80 characters.", "name");
      patch.name = trimmed.length > 0 ? trimmed : null;
    } else {
      return fail("invalid_name", "name must be a string or null.", "name");
    }
  }

  if ("addressLine" in raw) {
    if (typeof raw.addressLine !== "string") {
      return fail("invalid_address", "addressLine must be a string.", "addressLine");
    }
    const trimmed = raw.addressLine.trim();
    if (trimmed.length === 0 || trimmed.length > 200) {
      return fail("invalid_address", "addressLine must be 1 to 200 characters.", "addressLine");
    }
    patch.addressLine = trimmed;
  }

  if ("city" in raw) {
    const city = parseCity(raw.city);
    if (!city) {
      return fail(
        "invalid_city",
        "city must be one of Bengaluru, Mumbai, Delhi, Hyderabad, Chennai, or Pune.",
        "city",
      );
    }
    patch.city = city;
  }

  if ("diet" in raw) {
    const diet = parseDiet(raw.diet);
    if (!diet) {
      return fail(
        "invalid_diet",
        "diet must be veg, jain, eggetarian, or nonveg (aliases accepted).",
        "diet",
      );
    }
    patch.diet = diet;
  }

  if ("allergens" in raw) {
    if (raw.allergens === null) {
      patch.allergens = [];
    } else {
      const allergens = parseAllergensInput(raw.allergens);
      if (!allergens.ok) return allergens;
      patch.allergens = allergens.value;
    }
  }

  if ("defaultBudget" in raw) {
    const budget = parseBudget(raw.defaultBudget);
    if (budget === null) {
      return fail(
        "invalid_budget",
        `defaultBudget must be a whole number from 1 to ${MAX_BUDGET}.`,
        "defaultBudget",
      );
    }
    patch.defaultBudget = budget;
  }

  if (Object.keys(patch).length === 0) {
    return fail(
      "no_fields",
      "Provide at least one of name, addressLine, city, diet, allergens, or defaultBudget.",
    );
  }
  return { ok: true, value: patch };
}
