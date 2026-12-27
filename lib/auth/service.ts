import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { cityCentre } from "../commerce/cities";
import type { Db } from "../db/client";
import { apiTokens, profiles, users } from "../db/schema";
import type { EvalTokenProfile, ProfilePatch, SignupInput } from "../validation/profile";
import { hashPassword, verifyPassword } from "./password";
import { EVAL_TOKEN_TTL_SECONDS, generateToken, hashToken } from "./tokens";
import type { AuthPayload } from "./types";

export class EmailTakenError extends Error {
  constructor() {
    super("An account with this email already exists.");
    this.name = "EmailTakenError";
  }
}

/** Shared column map, so session and service return the same profile shape. */
export const profileColumns = {
  name: profiles.name,
  addressLine: profiles.addressLine,
  city: profiles.city,
  lat: profiles.lat,
  lng: profiles.lng,
  diet: profiles.diet,
  allergens: profiles.allergens,
  defaultBudget: profiles.defaultBudget,
};

async function loadAuthPayload(db: Db, userId: string): Promise<AuthPayload | null> {
  const rows = await db
    .select({
      user: { id: users.id, email: users.email, createdAt: users.createdAt },
      profile: profileColumns,
    })
    .from(users)
    .innerJoin(profiles, eq(profiles.userId, users.id))
    .where(eq(users.id, userId))
    .limit(1);
  return rows[0] ?? null;
}

function isUniqueViolation(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current && typeof current === "object"; depth++) {
    if ((current as { code?: string }).code === "23505") return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

export async function signupUser(db: Db, input: SignupInput): Promise<AuthPayload> {
  const passwordHash = await hashPassword(input.password);

  let userId: string;
  try {
    userId = await db.transaction(async (tx) => {
      const [user] = await tx
        .insert(users)
        .values({ email: input.email, passwordHash })
        .returning({ id: users.id });
      await tx.insert(profiles).values({
        userId: user.id,
        name: input.name,
        addressLine: input.addressLine,
        city: input.city,
        lat: input.lat,
        lng: input.lng,
        diet: input.diet,
        allergens: input.allergens,
        defaultBudget: input.defaultBudget,
      });
      return user.id;
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw new EmailTakenError();
    throw error;
  }

  const payload = await loadAuthPayload(db, userId);
  if (!payload) throw new Error("Profile missing after signup.");
  return payload;
}

let dummyHashPromise: Promise<string> | undefined;

function dummyHash(): Promise<string> {
  dummyHashPromise ??= hashPassword("twiggy-timing-dummy-password");
  return dummyHashPromise;
}

export async function loginUser(
  db: Db,
  email: string,
  password: string,
): Promise<AuthPayload | null> {
  const normalisedEmail = email.trim().toLowerCase();
  const rows = await db
    .select({ id: users.id, passwordHash: users.passwordHash })
    .from(users)
    .where(eq(users.email, normalisedEmail))
    .limit(1);
  const row = rows[0];

  if (!row) {
    // Spend the same scrypt work so a missing email is not faster than a wrong password.
    await verifyPassword(password, await dummyHash());
    return null;
  }

  const ok = await verifyPassword(password, row.passwordHash);
  if (!ok) return null;
  return loadAuthPayload(db, row.id);
}

/**
 * PLAN §5: create a fresh user for the eval profile and return an MCP bearer token.
 * The user's password is a random secret that is never stored in plain text.
 */
export async function createEvalToken(
  db: Db,
  input: EvalTokenProfile,
): Promise<{ token: string; userId: string; expiresAt: Date }> {
  const token = generateToken();
  const email = `eval+${randomUUID()}@twiggy.test`;
  const passwordHash = await hashPassword(generateToken());
  const expiresAt = new Date(Date.now() + EVAL_TOKEN_TTL_SECONDS * 1000);

  const userId = await db.transaction(async (tx) => {
    const [user] = await tx
      .insert(users)
      .values({ email, passwordHash })
      .returning({ id: users.id });
    await tx.insert(profiles).values({
      userId: user.id,
      name: "Eval User",
      addressLine: `${input.city} city centre`,
      city: input.city,
      lat: input.lat,
      lng: input.lng,
      diet: input.diet,
      allergens: input.allergens,
      defaultBudget: input.budget,
    });
    await tx.insert(apiTokens).values({
      userId: user.id,
      tokenHash: hashToken(token),
      label: "eval",
      expiresAt,
    });
    return user.id;
  });

  return { token, userId, expiresAt };
}

export async function updateProfileForUser(
  db: Db,
  userId: string,
  patch: ProfilePatch,
): Promise<AuthPayload | null> {
  const update: Partial<typeof profiles.$inferInsert> = { updatedAt: new Date() };
  if (patch.name !== undefined) update.name = patch.name;
  if (patch.addressLine !== undefined) update.addressLine = patch.addressLine;
  if (patch.city !== undefined) {
    update.city = patch.city;
    const { lat, lng } = cityCentre(patch.city);
    update.lat = lat;
    update.lng = lng;
  }
  if (patch.diet !== undefined) update.diet = patch.diet;
  if (patch.allergens !== undefined) update.allergens = patch.allergens;
  if (patch.defaultBudget !== undefined) update.defaultBudget = patch.defaultBudget;

  await db.update(profiles).set(update).where(eq(profiles.userId, userId));
  return loadAuthPayload(db, userId);
}
