import type { dishes, restaurants } from "../db/schema";

export type RestaurantRecord = typeof restaurants.$inferSelect;
export type DishRecord = typeof dishes.$inferSelect;
