import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { CITY_CENTRES } from "../../lib/commerce/cities";
import type { CommerceProfile } from "../../lib/commerce/types";
import type { Db } from "../../lib/db/client";
import * as schema from "../../lib/db/schema";
import type { Diet } from "../../lib/guardrails";

export const BLR = CITY_CENTRES.Bengaluru;

export type TestDb = {
  db: Db;
  reset: () => Promise<void>;
  close: () => Promise<void>;
};

const TABLES = [
  "rate_limits",
  "messages",
  "conversations",
  "order_events",
  "order_items",
  "orders",
  "confirmations",
  "cart_items",
  "carts",
  "api_tokens",
  "sessions",
  "profiles",
  "users",
  "dishes",
  "restaurants",
];

/** In-process Postgres (PGlite) with the real migration applied. No external DB needed. */
export async function createTestDb(): Promise<TestDb> {
  const client = new PGlite();
  const db = drizzle(client, { schema }) as unknown as Db;
  const migrationDir = path.join(process.cwd(), "drizzle");
  const files = readdirSync(migrationDir)
    .filter((file) => file.endsWith(".sql"))
    .sort();
  for (const file of files) {
    const migration = readFileSync(path.join(migrationDir, file), "utf8");
    for (const chunk of migration.split("--> statement-breakpoint")) {
      const statement = chunk.trim();
      if (statement) await client.exec(statement);
    }
  }
  return {
    db,
    reset: async () => {
      await client.exec(`TRUNCATE TABLE ${TABLES.map((t) => `"${t}"`).join(", ")} CASCADE`);
    },
    close: async () => {
      await client.close();
    },
  };
}

export async function makeUser(
  db: Db,
  profile: Partial<Omit<CommerceProfile, "diet">> & { diet?: Diet } = {},
): Promise<{ userId: string; profile: CommerceProfile }> {
  const [user] = await db
    .insert(schema.users)
    .values({ email: `${randomUUID()}@test.local`, passwordHash: "not-used" })
    .returning({ id: schema.users.id });

  const full: CommerceProfile = {
    diet: profile.diet ?? "veg",
    allergens: profile.allergens ?? [],
    city: profile.city ?? "Bengaluru",
    lat: profile.lat ?? BLR.lat,
    lng: profile.lng ?? BLR.lng,
    addressLine: profile.addressLine ?? "1 Test Street",
    defaultBudget: profile.defaultBudget ?? 500,
  };

  await db.insert(schema.profiles).values({
    userId: user.id,
    name: "Test User",
    addressLine: full.addressLine ?? null,
    city: full.city ?? "Bengaluru",
    lat: full.lat ?? BLR.lat,
    lng: full.lng ?? BLR.lng,
    diet: full.diet as Diet,
    allergens: full.allergens as string[],
    defaultBudget: full.defaultBudget ?? 500,
  });

  return { userId: user.id, profile: full };
}

export async function addRestaurant(
  db: Db,
  input: Partial<typeof schema.restaurants.$inferInsert> & { id: string; name: string },
): Promise<void> {
  await db.insert(schema.restaurants).values({
    id: input.id,
    name: input.name,
    city: input.city ?? "Bengaluru",
    cuisine: input.cuisine ?? "North Indian",
    description: input.description ?? "Test restaurant.",
    descriptionClean: input.descriptionClean ?? "Test restaurant.",
    lat: input.lat ?? BLR.lat,
    lng: input.lng ?? BLR.lng,
    rating: input.rating ?? 4.2,
    openHours: input.openHours ?? "10:00-23:00",
    isOpen: input.isOpen ?? true,
    priceBand: input.priceBand ?? 2,
  });
}

export async function addDish(
  db: Db,
  input: Partial<typeof schema.dishes.$inferInsert> & {
    id: string;
    restaurantId: string;
    name: string;
  },
): Promise<void> {
  await db.insert(schema.dishes).values({
    id: input.id,
    restaurantId: input.restaurantId,
    name: input.name,
    vegType: input.vegType ?? "veg",
    jainFriendly: input.jainFriendly ?? false,
    spiceLevel: input.spiceLevel ?? 2,
    allergens: input.allergens ?? [],
    price: input.price ?? 200,
    prepMinutes: input.prepMinutes ?? 15,
    rating: input.rating ?? 4.0,
  });
}
