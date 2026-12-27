import { describe, expect, it } from "vitest";
import { CITY_CENTRES } from "../lib/commerce/cities";
import { parseEvalTokenBody } from "../lib/validation/profile";
import { POST } from "../app/api/eval/token/route";

function expectOk(result: ReturnType<typeof parseEvalTokenBody>) {
  if (!result.ok) throw new Error(`Expected ok, got ${result.error}: ${result.message}`);
  return result.value;
}

function expectFail(result: ReturnType<typeof parseEvalTokenBody>) {
  if (result.ok) throw new Error("Expected failure, got ok");
  return result;
}

describe("parseEvalTokenBody", () => {
  it("accepts the contract example and fills the city centre", () => {
    const value = expectOk(
      parseEvalTokenBody({
        diet: "veg",
        allergens: ["peanut"],
        city: "Bengaluru",
        budget: 500,
      }),
    );
    expect(value).toEqual({
      diet: "veg",
      allergens: ["peanut"],
      city: "Bengaluru",
      budget: 500,
      lat: CITY_CENTRES.Bengaluru.lat,
      lng: CITY_CENTRES.Bengaluru.lng,
    });
  });

  it("defaults missing allergens to [] and missing budget to 500", () => {
    const value = expectOk(parseEvalTokenBody({ diet: "jain", city: "Mumbai" }));
    expect(value.allergens).toEqual([]);
    expect(value.budget).toBe(500);
  });

  it("normalises diet aliases and case", () => {
    const cases: Array<[string, string]> = [
      ["veg", "veg"],
      ["VEG", "veg"],
      ["vegetarian", "veg"],
      ["Jain", "jain"],
      ["eggetarian", "eggetarian"],
      ["eggitarian", "eggetarian"],
      ["nonveg", "nonveg"],
      ["non-veg", "nonveg"],
      ["Non Veg", "nonveg"],
      ["non-vegetarian", "nonveg"],
      [" non_veg ", "nonveg"],
    ];
    for (const [input, expected] of cases) {
      const value = expectOk(parseEvalTokenBody({ diet: input, city: "Pune" }));
      expect(value.diet, input).toBe(expected);
    }
  });

  it("matches city names without case sensitivity and accepts common aliases", () => {
    expect(expectOk(parseEvalTokenBody({ diet: "veg", city: "bengaluru" })).city).toBe("Bengaluru");
    expect(expectOk(parseEvalTokenBody({ diet: "veg", city: "Bangalore" })).city).toBe("Bengaluru");
    expect(expectOk(parseEvalTokenBody({ diet: "veg", city: "BOMBAY" })).city).toBe("Mumbai");
    expect(expectOk(parseEvalTokenBody({ diet: "veg", city: "madras" })).city).toBe("Chennai");
    expect(expectOk(parseEvalTokenBody({ diet: "veg", city: "new delhi" })).city).toBe("Delhi");
    expect(expectOk(parseEvalTokenBody({ diet: "veg", city: "hyderabad" })).city).toBe("Hyderabad");
  });

  it("normalises allergen aliases and removes duplicates", () => {
    const value = expectOk(
      parseEvalTokenBody({
        diet: "veg",
        city: "Delhi",
        allergens: ["peanuts", "Peanut", "Tree Nuts", "milk", "soya", "eggs", "seafood", "wheat", "dairy products"],
      }),
    );
    expect(value.allergens).toEqual([
      "peanut",
      "tree_nut",
      "dairy",
      "soy",
      "egg",
      "shellfish",
      "gluten",
    ]);
  });

  it("keeps unknown allergen names instead of rejecting them", () => {
    const value = expectOk(
      parseEvalTokenBody({ diet: "veg", city: "Pune", allergens: ["Nightshade", "sesame seeds"] }),
    );
    expect(value.allergens).toEqual(["nightshade", "sesame_seeds"]);
  });

  it("ignores an empty string allergen and unknown body keys", () => {
    const value = expectOk(
      parseEvalTokenBody({
        diet: "veg",
        city: "Pune",
        allergens: ["", "  "],
        extra: "ignored",
        isAdmin: true,
      }),
    );
    expect(value.allergens).toEqual([]);
  });

  it("accepts numeric strings for budget and rejects bad budgets", () => {
    expect(expectOk(parseEvalTokenBody({ diet: "veg", city: "Pune", budget: "650" })).budget).toBe(650);
    expect(expectOk(parseEvalTokenBody({ diet: "veg", city: "Pune", budget: 1 })).budget).toBe(1);

    for (const budget of [0, -10, 12.5, "abc", "", 100_001, Number.NaN, Number.POSITIVE_INFINITY, true, []]) {
      const result = expectFail(parseEvalTokenBody({ diet: "veg", city: "Pune", budget }));
      expect(result.error, String(budget)).toBe("invalid_budget");
      expect(result.field).toBe("budget");
    }
  });

  it("rejects a missing or unknown diet", () => {
    for (const diet of [undefined, null, "", "keto", "vegan", 1, ["veg"]]) {
      const result = expectFail(parseEvalTokenBody({ diet, city: "Pune" }));
      expect(result.error, String(diet)).toBe("invalid_diet");
      expect(result.field).toBe("diet");
    }
  });

  it("rejects a missing or unknown city", () => {
    for (const city of [undefined, null, "", "Atlantis", 7, ["Pune"]]) {
      const result = expectFail(parseEvalTokenBody({ diet: "veg", city }));
      expect(result.error, String(city)).toBe("invalid_city");
      expect(result.field).toBe("city");
    }
  });

  it("rejects non-array or non-string allergens", () => {
    for (const allergens of ["peanut", 42, { peanut: true }, ["peanut", 7]]) {
      const result = expectFail(parseEvalTokenBody({ diet: "veg", city: "Pune", allergens }));
      expect(result.error, JSON.stringify(allergens)).toBe("invalid_allergens");
      expect(result.field).toBe("allergens");
    }
  });

  it("rejects bodies that are not JSON objects", () => {
    for (const raw of [null, undefined, "veg", 42, [], [{ diet: "veg" }]]) {
      const result = expectFail(parseEvalTokenBody(raw));
      expect(result.error).toBe("invalid_body");
    }
  });
});

describe("POST /api/eval/token validation (no DB access on bad input)", () => {
  function post(body: string): Promise<Response> {
    return POST(
      new Request("http://localhost/api/eval/token", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
      }),
    );
  }

  it("returns 400 with a field name for an unknown diet", async () => {
    const response = await post(JSON.stringify({ diet: "keto", city: "Pune" }));
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: "invalid_diet", field: "diet" });
  });

  it("returns 400 for an unknown city", async () => {
    const response = await post(JSON.stringify({ diet: "veg", city: "Atlantis" }));
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: "invalid_city", field: "city" });
  });

  it("returns 400 for invalid JSON and non-object JSON", async () => {
    const badJson = await post("{not json");
    expect(badJson.status).toBe(400);
    expect(await badJson.json()).toMatchObject({ error: "invalid_json" });

    const arrayBody = await post("[]");
    expect(arrayBody.status).toBe(400);
    expect(await arrayBody.json()).toMatchObject({ error: "invalid_body" });
  });
});
