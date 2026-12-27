import type { CommerceProfile } from "../commerce/types";
import { ALLERGENS, normaliseAllergens, type Allergen, type Diet } from "../guardrails";

/**
 * PLAN §7: the effective profile is the server profile plus additions from the chat
 * text. Chat text can only make it stricter (add an allergen, raise the diet). It can
 * never relax the server profile.
 */

export type EffectiveProfileResult = {
  profile: CommerceProfile;
  addedAllergens: string[];
  raisedDiet: Diet | null;
};

const DIET_STRICTNESS: Record<Diet, number> = {
  nonveg: 0,
  eggetarian: 1,
  veg: 2,
  jain: 3,
};

const EXTRA_ALLERGEN_WORDS: Record<string, Allergen> = {
  cashew: "tree_nut",
  cashews: "tree_nut",
  almond: "tree_nut",
  almonds: "tree_nut",
  badam: "tree_nut",
  pista: "tree_nut",
  pistachio: "tree_nut",
  pistachios: "tree_nut",
  walnut: "tree_nut",
  walnuts: "tree_nut",
  maida: "gluten",
  paneer: "dairy",
  cheese: "dairy",
  butter: "dairy",
  ghee: "dairy",
  curd: "dairy",
  yogurt: "dairy",
  tofu: "soy",
  moongfali: "peanut",
  groundnut: "peanut",
  groundnuts: "peanut",
};

const KNOWN_ALLERGENS = new Set<string>(ALLERGENS);

const PHRASE_FILLER = new Set([
  "any",
  "more",
  "foods",
  "food",
  "dishes",
  "dish",
  "eating",
  "eat",
  "having",
  "have",
  "has",
  "my",
  "me",
  "the",
  "a",
  "an",
  "all",
  "am",
  "i",
]);

/** Allergen named right at the start of the phrase ("tree nuts please" → tree_nut). */
function allergenAtStart(phrase: string): string | null {
  const words = phrase
    .toLowerCase()
    .replace(/[^a-z\s]/g, " ")
    .split(/\s+/)
    .filter((word) => word.length > 0 && !PHRASE_FILLER.has(word));
  if (words.length === 0) return null;

  const two = words.slice(0, 2).join(" ");
  const hitTwo = EXTRA_ALLERGEN_WORDS[two] ?? normaliseAllergens([two])[0];
  if (hitTwo && KNOWN_ALLERGENS.has(hitTwo)) return hitTwo;

  const one = words[0];
  const hitOne = EXTRA_ALLERGEN_WORDS[one] ?? normaliseAllergens([one])[0];
  if (hitOne && KNOWN_ALLERGENS.has(hitOne)) return hitOne;
  return null;
}

const NEGATIVE_TRIGGER =
  "(?:no|without|avoid|skip|free of|allergic to|allergy to|cannot eat|can't eat|cant eat|don't eat|dont eat|do not eat)";

/** Allergens the user asks to avoid in this message ("no peanuts", "allergic to dairy"). */
export function detectChatAllergens(text: string): string[] {
  const found = new Set<string>();
  // Split into sentences first and keep the "?", so a short echo question like
  // "No paneer biryani?" is not read as "no paneer" (a dairy restriction). Inside a
  // sentence, split into clauses so "no soy and no eggs" gives two negative phrases.
  const sentences = text.toLowerCase().split(/(?<=[.!?])|\n+/);
  const negativePattern = new RegExp(
    `\\b${NEGATIVE_TRIGGER}\\s+(?:any\\s+)?([a-z][a-z\\s]{0,30})`,
    "i",
  );
  const allergyPattern = /\b([a-z]+(?:\s+[a-z]+)?)\s+allerg(?:y|ies)\b/i;
  // A whole question that is only "no <words>?" ("No paneer biryani?") asks about
  // availability, not about an allergy. A comma or another clause makes it a real request.
  const echoNoQuestion = /^no\b[^,.!?]*\?$/;

  for (const sentence of sentences) {
    const trimmedSentence = sentence.trim();
    if (!trimmedSentence) continue;
    const isEchoNoQuestion = echoNoQuestion.test(trimmedSentence);

    for (const clause of trimmedSentence.replace(/\?/g, " ").split(/[,.;!\n]+|\b(?:and|but)\b/)) {
      const trimmed = clause.trim();
      if (!trimmed) continue;

      const allergy = allergyPattern.exec(trimmed);
      if (allergy) {
        const allergen = allergenAtStart(allergy[1] ?? "");
        if (allergen) found.add(allergen);
      }

      if (isEchoNoQuestion) continue;

      const negative = negativePattern.exec(trimmed);
      if (negative) {
        const allergen = allergenAtStart(negative[1] ?? "");
        if (allergen) found.add(allergen);
      }
    }
  }

  return [...found];
}

function detectRaisedDiet(text: string, serverDiet: Diet): Diet | null {
  const lower = text.toLowerCase();
  let requested: Diet | null = null;

  if (/\bjain\b/.test(lower)) requested = "jain";
  else if (/\b(eggetarian|eggitarian|egg[-\s]?etarian)\b/.test(lower)) requested = "eggetarian";
  else if (/\b(veg|vegetarian|pure veg|only veg|no non[-\s]?veg|non[-\s]?veg nahi)\b/.test(lower)) {
    requested = "veg";
  }

  if (!requested) return null;
  return DIET_STRICTNESS[requested] > DIET_STRICTNESS[serverDiet] ? requested : null;
}

export function applyChatRestrictions(
  serverProfile: CommerceProfile,
  text: string,
): EffectiveProfileResult {
  const chatAllergens = detectChatAllergens(text);
  const addedAllergens = chatAllergens.filter(
    (allergen) => !serverProfile.allergens.includes(allergen),
  );
  const raisedDiet = detectRaisedDiet(text, serverProfile.diet as Diet);

  const profile: CommerceProfile = {
    ...serverProfile,
    diet: raisedDiet ?? serverProfile.diet,
    allergens: normaliseAllergens([...(serverProfile.allergens ?? []), ...chatAllergens]),
  };

  return { profile, addedAllergens, raisedDiet };
}
