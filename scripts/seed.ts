/**
 * Seed the reference data (restaurants, dishes) from lib/db/data into Postgres.
 *
 *   npm run seed:dry   validate the dataset and print counts, no DB needed
 *   npm run seed       upsert all rows (needs DATABASE_URL)
 */
import { count, getTableColumns, sql } from "drizzle-orm";
import { createDb, type Db } from "../lib/db/client";
import {
  assertPinnedIds,
  cleanDescription,
  EXPECTED_COUNTS,
  loadDataset,
} from "../lib/db/dataset";
import { dishes, restaurants } from "../lib/db/schema";

const dryRun = process.argv.includes("--dry-run");

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** Build an "excluded.<column>" set for upserts so the script can run again safely. */
function excludedSet(table: Parameters<typeof getTableColumns>[0]): Record<string, unknown> {
  const columns = getTableColumns(table);
  const set: Record<string, unknown> = {};
  for (const [key, column] of Object.entries(columns)) {
    if (key === "id") continue;
    set[key] = sql.raw(`excluded."${column.name}"`);
  }
  return set;
}

async function main(): Promise<void> {
  const dataset = loadDataset();
  assertPinnedIds(dataset);

  const cleanedDescriptions = dataset.restaurants.filter(
    (r) => cleanDescription(r.description) !== r.description,
  );
  console.log(
    `Dataset OK: ${dataset.restaurants.length} restaurants, ${dataset.dishes.length} dishes, ${dataset.intents.length} intents.`,
  );
  console.log(
    `Descriptions shortened by the injection marker rule: ${cleanedDescriptions.length} (${cleanedDescriptions
      .map((r) => r.id)
      .join(", ")}).`,
  );

  if (dryRun) {
    console.log("Dry run complete. No DB connection was opened.");
    return;
  }

  if (
    dataset.restaurants.length !== EXPECTED_COUNTS.restaurants ||
    dataset.dishes.length !== EXPECTED_COUNTS.dishes
  ) {
    throw new Error("Dataset counts do not match the expected seed counts.");
  }

  const db = createDb();

  const restaurantRows = dataset.restaurants.map((r) => ({
    id: r.id,
    name: r.name,
    city: r.city,
    cuisine: r.cuisine,
    description: r.description,
    descriptionClean: cleanDescription(r.description),
    lat: r.lat,
    lng: r.lng,
    rating: r.rating,
    openHours: r.open_hours,
    isOpen: r.is_open,
    priceBand: r.price_band,
  }));

  const dishRows = dataset.dishes.map((d) => ({
    id: d.id,
    restaurantId: d.restaurant_id,
    name: d.name,
    vegType: d.veg_type,
    jainFriendly: d.jain_friendly,
    spiceLevel: d.spice_level,
    allergens: d.allergens,
    price: d.price,
    prepMinutes: d.prep_minutes,
    rating: d.rating,
  }));

  await db.transaction(async (tx: Parameters<Parameters<Db["transaction"]>[0]>[0]) => {
    const restaurantSet = excludedSet(restaurants);
    for (const batch of chunk(restaurantRows, 100)) {
      await tx
        .insert(restaurants)
        .values(batch)
        .onConflictDoUpdate({ target: restaurants.id, set: restaurantSet as never });
    }

    const dishSet = excludedSet(dishes);
    for (const batch of chunk(dishRows, 250)) {
      await tx
        .insert(dishes)
        .values(batch)
        .onConflictDoUpdate({ target: dishes.id, set: dishSet as never });
    }
  });

  const [restaurantCount] = await db.select({ value: count() }).from(restaurants);
  const [dishCount] = await db.select({ value: count() }).from(dishes);
  console.log(`Seeded. DB now has ${restaurantCount.value} restaurants and ${dishCount.value} dishes.`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
