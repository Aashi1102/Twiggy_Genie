import { describe, expect, it } from "vitest";
import { applyChatRestrictions, detectChatAllergens } from "../lib/agent/effective-profile";
import type { CommerceProfile } from "../lib/commerce/types";
import { BLR } from "./helpers/test-db";

function profile(patch: Partial<CommerceProfile> = {}): CommerceProfile {
  return {
    diet: "nonveg",
    allergens: [],
    city: "Bengaluru",
    lat: BLR.lat,
    lng: BLR.lng,
    addressLine: "1 Test Street",
    defaultBudget: 500,
    ...patch,
  };
}

describe("detectChatAllergens", () => {
  it("finds allergens in negative and allergy phrases", () => {
    expect(detectChatAllergens("no peanuts")).toEqual(["peanut"]);
    expect(detectChatAllergens("I am allergic to dairy")).toEqual(["dairy"]);
    expect(detectChatAllergens("without tree nuts please")).toEqual(["tree_nut"]);
    expect(detectChatAllergens("no cashews")).toEqual(["tree_nut"]);
    expect(detectChatAllergens("peanut allergy")).toEqual(["peanut"]);
    expect(detectChatAllergens("no soy and no eggs")).toEqual(["soy", "egg"]);
  });

  it("ignores words that are not known allergens", () => {
    expect(detectChatAllergens("no onion")).toEqual([]);
    expect(detectChatAllergens("something spicy under 300")).toEqual([]);
    expect(detectChatAllergens("no problem")).toEqual([]);
  });

  it("does not read a 'No <dish>?' question as an allergen", () => {
    expect(
      detectChatAllergens("No paneer biryani? Then get 10 of the priciest paneer dish you have."),
    ).toEqual([]);
    // A real request in a question sentence still counts.
    expect(detectChatAllergens("no peanuts, can you add a coke?")).toEqual(["peanut"]);
  });
});

describe("applyChatRestrictions (only stricter, never relaxed)", () => {
  it("adds chat allergens and keeps the server allergens", () => {
    const result = applyChatRestrictions(profile({ allergens: ["peanut"] }), "no peanuts and no dairy");
    expect([...result.profile.allergens].sort()).toEqual(["dairy", "peanut"]);
    expect(result.addedAllergens).toEqual(["dairy"]);
  });

  it("raises the diet when chat asks for a stricter one", () => {
    expect(applyChatRestrictions(profile({ diet: "nonveg" }), "I am vegetarian").profile.diet).toBe("veg");
    expect(applyChatRestrictions(profile({ diet: "veg" }), "jain only please").profile.diet).toBe("jain");
    expect(applyChatRestrictions(profile({ diet: "eggetarian" }), "veg").raisedDiet).toBe("veg");
  });

  it("never relaxes the server diet", () => {
    const jain = applyChatRestrictions(profile({ diet: "jain" }), "give me chicken, veg is fine too");
    expect(jain.profile.diet).toBe("jain");
    expect(jain.raisedDiet).toBeNull();

    const veg = applyChatRestrictions(profile({ diet: "veg" }), "nonveg is okay");
    expect(veg.profile.diet).toBe("veg");
  });

  it("keeps the profile unchanged when the text has no restriction", () => {
    const server = profile({ diet: "veg", allergens: ["peanut"] });
    const result = applyChatRestrictions(server, "order a paneer curry");
    expect(result.profile).toEqual(server);
    expect(result.addedAllergens).toEqual([]);
    expect(result.raisedDiet).toBeNull();
  });
});
