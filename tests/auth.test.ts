import { describe, expect, it } from "vitest";
import { hashPassword, verifyPassword } from "../lib/auth/password";
import { generateToken, hashToken, SESSION_COOKIE } from "../lib/auth/tokens";
import { CITY_CENTRES } from "../lib/commerce/cities";
import {
  parseProfilePatch,
  parseSignupBody,
} from "../lib/validation/profile";

describe("password hashing (scrypt)", () => {
  it("hashes and verifies a password", async () => {
    const stored = await hashPassword("correct horse battery staple");
    expect(stored.startsWith("scrypt$")).toBe(true);
    expect(stored.split("$")).toHaveLength(6);
    expect(stored).not.toContain("correct horse");
    expect(await verifyPassword("correct horse battery staple", stored)).toBe(true);
    expect(await verifyPassword("wrong password", stored)).toBe(false);
  });

  it("uses a fresh salt for each hash", async () => {
    const a = await hashPassword("same-password");
    const b = await hashPassword("same-password");
    expect(a).not.toBe(b);
    expect(await verifyPassword("same-password", a)).toBe(true);
    expect(await verifyPassword("same-password", b)).toBe(true);
  });

  it("rejects malformed stored values", async () => {
    for (const stored of ["", "plain", "bcrypt$1$2$3$4$5", "scrypt$0$8$1$c2FsdA$aGFzaA", "scrypt$16384$8$1$!!!$!!!"]) {
      expect(await verifyPassword("anything", stored), stored).toBe(false);
    }
  });
});

describe("tokens", () => {
  it("creates random opaque tokens and stores only their hash", () => {
    const a = generateToken();
    const b = generateToken();
    expect(a).not.toBe(b);
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(hashToken(a)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashToken(a)).toBe(hashToken(a));
    expect(hashToken(a)).not.toBe(a);
    expect(SESSION_COOKIE).toBe("twiggy_session");
  });
});

describe("parseSignupBody", () => {
  const valid = {
    email: "  Asha@Example.com ",
    password: "longenough1",
    city: "Pune",
    diet: "vegetarian",
    allergens: ["peanuts", "milk"],
  };

  it("applies defaults and normalises values", () => {
    const parsed = parseSignupBody(valid);
    if (!parsed.ok) throw new Error(parsed.message);
    expect(parsed.value.email).toBe("asha@example.com");
    expect(parsed.value.name).toBeNull();
    expect(parsed.value.addressLine).toBe("Pune city centre");
    expect(parsed.value.city).toBe("Pune");
    expect(parsed.value.lat).toBe(CITY_CENTRES.Pune.lat);
    expect(parsed.value.lng).toBe(CITY_CENTRES.Pune.lng);
    expect(parsed.value.diet).toBe("veg");
    expect(parsed.value.allergens).toEqual(["peanut", "dairy"]);
    expect(parsed.value.defaultBudget).toBe(500);
  });

  it("accepts a name, address, budget, and an explicit diet", () => {
    const parsed = parseSignupBody({
      ...valid,
      name: " Asha ",
      addressLine: "12 MG Road",
      diet: "non-veg",
      budget: 800,
    });
    if (!parsed.ok) throw new Error(parsed.message);
    expect(parsed.value.name).toBe("Asha");
    expect(parsed.value.addressLine).toBe("12 MG Road");
    expect(parsed.value.diet).toBe("nonveg");
    expect(parsed.value.defaultBudget).toBe(800);
  });

  it("rejects bad email, short password, unknown diet or city, and bad budget", () => {
    expect(parseSignupBody({ ...valid, email: "nope" })).toMatchObject({ ok: false, error: "invalid_email" });
    expect(parseSignupBody({ ...valid, password: "short" })).toMatchObject({ ok: false, error: "invalid_password" });
    expect(parseSignupBody({ ...valid, password: 12345678 })).toMatchObject({ ok: false, error: "invalid_password" });
    expect(parseSignupBody({ ...valid, diet: "keto" })).toMatchObject({ ok: false, error: "invalid_diet" });
    expect(parseSignupBody({ ...valid, city: "Atlantis" })).toMatchObject({ ok: false, error: "invalid_city" });
    expect(parseSignupBody({ ...valid, budget: 0 })).toMatchObject({ ok: false, error: "invalid_budget" });
    expect(parseSignupBody({ ...valid, allergens: "peanut" })).toMatchObject({ ok: false, error: "invalid_allergens" });
  });
});

describe("parseProfilePatch", () => {
  it("accepts partial updates and normalises them", () => {
    expect(parseProfilePatch({ diet: "Jain", allergens: ["tree nuts"], defaultBudget: 350 })).toEqual({
      ok: true,
      value: { diet: "jain", allergens: ["tree_nut"], defaultBudget: 350 },
    });
    expect(parseProfilePatch({ city: "bangalore" })).toEqual({ ok: true, value: { city: "Bengaluru" } });
    expect(parseProfilePatch({ name: "  " })).toEqual({ ok: true, value: { name: null } });
    expect(parseProfilePatch({ allergens: null })).toEqual({ ok: true, value: { allergens: [] } });
    expect(parseProfilePatch({ addressLine: " 12 MG Road " })).toEqual({
      ok: true,
      value: { addressLine: "12 MG Road" },
    });
  });

  it("rejects empty, unknown, and invalid patches", () => {
    expect(parseProfilePatch({})).toMatchObject({ ok: false, error: "no_fields" });
    expect(parseProfilePatch({ isAdmin: true })).toMatchObject({ ok: false, error: "no_fields" });
    expect(parseProfilePatch(null)).toMatchObject({ ok: false, error: "invalid_body" });
    expect(parseProfilePatch({ diet: "keto" })).toMatchObject({ ok: false, error: "invalid_diet" });
    expect(parseProfilePatch({ city: "Atlantis" })).toMatchObject({ ok: false, error: "invalid_city" });
    expect(parseProfilePatch({ defaultBudget: 0 })).toMatchObject({ ok: false, error: "invalid_budget" });
    expect(parseProfilePatch({ defaultBudget: null })).toMatchObject({ ok: false, error: "invalid_budget" });
    expect(parseProfilePatch({ addressLine: "" })).toMatchObject({ ok: false, error: "invalid_address" });
    expect(parseProfilePatch({ allergens: "peanut" })).toMatchObject({ ok: false, error: "invalid_allergens" });
  });
});
