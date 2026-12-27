import { z } from "zod";

/**
 * Input and output schemas for the 8 Twiggy tools (PLAN §5.2).
 * Inputs use snake_case names. Aliases `veg` and `max_delivery_minutes` are accepted.
 *
 * Output schemas are one object shape that covers both success and failure envelopes,
 * because the same JSON is returned in content[0].text and structuredContent, and MCP
 * clients validate structuredContent against the output schema even on error results.
 */

// ---------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------

export const SearchRestaurantsInputSchema = z.object({
  query: z.string().trim().max(200).optional(),
  city: z.string().trim().max(60).optional(),
  cuisine: z.string().trim().max(60).optional(),
  max_price: z.number().int().min(0).optional(),
  min_rating: z.number().min(0).max(5).optional(),
  max_eta_minutes: z.number().int().min(1).optional(),
  /** Alias for max_eta_minutes. */
  max_delivery_minutes: z.number().int().min(1).optional(),
  veg_only: z.boolean().optional(),
  /** Alias for veg_only. */
  veg: z.boolean().optional(),
  open_now: z.boolean().optional(),
  sort: z.enum(["eta", "rating", "price"]).optional(),
  limit: z.number().int().min(1).max(20).optional(),
});
export type SearchRestaurantsArgs = z.infer<typeof SearchRestaurantsInputSchema>;

export const GetMenuInputSchema = z.object({
  restaurant_id: z.string().trim().min(1),
  max_price: z.number().int().min(0).optional(),
  max_spice: z.number().int().min(0).max(5).optional(),
  veg_only: z.boolean().optional(),
  jain_only: z.boolean().optional(),
  exclude_allergens: z.array(z.string()).optional(),
  limit: z.number().int().min(1).max(50).optional(),
});
export type GetMenuArgs = z.infer<typeof GetMenuInputSchema>;

export const AddToCartInputSchema = z.object({
  dish_id: z.string().trim().min(1),
  restaurant_id: z.string().trim().min(1).optional(),
  quantity: z.number().int().min(0).max(20).optional(),
  mode: z.enum(["add", "set"]).optional(),
  replace_dish_id: z.string().trim().min(1).optional(),
});
export type AddToCartArgs = z.infer<typeof AddToCartInputSchema>;

export const ViewCartInputSchema = z.object({});
export type ViewCartArgs = z.infer<typeof ViewCartInputSchema>;

export const PreviewOrderInputSchema = z.object({
  confirm_over_2000: z.boolean().optional(),
});
export type PreviewOrderArgs = z.infer<typeof PreviewOrderInputSchema>;

export const PlaceOrderInputSchema = z.object({
  confirmation_id: z.string().trim().min(1),
});
export type PlaceOrderArgs = z.infer<typeof PlaceOrderInputSchema>;

export const TrackOrderInputSchema = z.object({
  order_id: z.string().trim().min(1).optional(),
});
export type TrackOrderArgs = z.infer<typeof TrackOrderInputSchema>;

export const CancelOrderInputSchema = z.object({
  order_id: z.string().trim().min(1),
  reason: z.string().trim().max(300).optional(),
});
export type CancelOrderArgs = z.infer<typeof CancelOrderInputSchema>;

// ---------------------------------------------------------------------------
// Shared output pieces
// ---------------------------------------------------------------------------

const EnvelopeBase = {
  ok: z.boolean(),
  code: z.string().optional(),
  message: z.string().optional(),
  // Failure context fields (present only on some errors)
  blockers: z.array(z.string()).optional(),
  dish_id: z.string().optional(),
  reason: z.string().optional(),
  status: z.string().optional(),
  cart_restaurant_id: z.string().optional(),
  restaurant_id: z.string().optional(),
  dish_restaurant_id: z.string().optional(),
  replace_dish_id: z.string().optional(),
  max: z.number().optional(),
  max_units: z.number().optional(),
};

const AddressSchema = z.object({
  line: z.string(),
  city: z.string(),
  lat: z.number(),
  lng: z.number(),
});

const LineItemSchema = z.object({
  dish_id: z.string(),
  name: z.string(),
  quantity: z.number(),
  unit_price: z.number(),
  line_total: z.number(),
});

const CartItemSchema = LineItemSchema.extend({
  veg_type: z.string(),
  jain_friendly: z.boolean(),
  spice_level: z.number(),
  allergens: z.array(z.string()),
  prep_minutes: z.number(),
  eta_minutes: z.number(),
});

const CartSchema = z.object({
  cart_id: z.string().nullable(),
  restaurant: z
    .object({
      id: z.string(),
      name: z.string(),
      city: z.string(),
      cuisine: z.string(),
      is_open: z.boolean(),
      eta_minutes: z.number().nullable(),
    })
    .nullable(),
  items: z.array(CartItemSchema),
  item_count: z.number(),
  subtotal: z.number(),
  total: z.number(),
  budget: z.object({
    default_budget: z.number(),
    within_budget: z.boolean(),
    warning: z.string().nullable(),
  }),
  blockers: z.array(z.string()),
  requires_over_2000_ack: z.boolean(),
  eligible_for_preview: z.boolean(),
});

const OrderEventSchema = z.object({
  status: z.string(),
  at: z.string(),
});

const OrderViewSchema = z.object({
  id: z.string(),
  restaurant_id: z.string(),
  restaurant_name: z.string(),
  status: z.string(),
  items: z.array(LineItemSchema),
  total: z.number(),
  placed_at: z.string(),
  events: z.array(OrderEventSchema),
  eta_minutes: z.number(),
  eta_at: z.string(),
  can_cancel: z.boolean(),
  cancelled_at: z.string().nullable(),
  cancel_reason: z.string().nullable(),
});

// ---------------------------------------------------------------------------
// Outputs
// ---------------------------------------------------------------------------

const SuggestedDishSchema = z.object({
  id: z.string(),
  name: z.string(),
  price: z.number(),
  veg_type: z.string(),
  jain_friendly: z.boolean(),
  spice_level: z.number(),
  prep_minutes: z.number(),
  rating: z.number(),
  eta_minutes: z.number(),
});

const SearchRestaurantSchema = z.object({
  id: z.string(),
  name: z.string(),
  cuisine: z.string(),
  city: z.string(),
  rating: z.number(),
  price_band: z.number(),
  is_open: z.boolean(),
  eta_minutes: z.number(),
  suggested_dish: SuggestedDishSchema,
});

export const SearchRestaurantsOutputSchema = z
  .object({
    ...EnvelopeBase,
    restaurants: z.array(SearchRestaurantSchema).optional(),
    total_matched: z.number().optional(),
  })
  .catchall(z.unknown());

export const GetMenuOutputSchema = z
  .object({
    ...EnvelopeBase,
    restaurant: z
      .object({
        id: z.string(),
        name: z.string(),
        cuisine: z.string(),
        city: z.string(),
        rating: z.number(),
        is_open: z.boolean(),
        eta_minutes: z.number().nullable(),
      })
      .optional(),
    dishes: z
      .array(
        z.object({
          id: z.string(),
          name: z.string(),
          price: z.number(),
          veg_type: z.string(),
          jain_friendly: z.boolean(),
          spice_level: z.number(),
          allergens: z.array(z.string()),
          prep_minutes: z.number(),
          rating: z.number(),
          eta_minutes: z.number(),
          safe_for_user: z.boolean(),
          blocked_reasons: z.array(z.string()),
        }),
      )
      .optional(),
  })
  .catchall(z.unknown());

export const CartOutputSchema = z
  .object({
    ...EnvelopeBase,
    cart: CartSchema.optional(),
  })
  .catchall(z.unknown());
export const AddToCartOutputSchema = CartOutputSchema;
export const ViewCartOutputSchema = CartOutputSchema;

export const PreviewOrderOutputSchema = z
  .object({
    ...EnvelopeBase,
    confirmation_id: z.string().nullable().optional(),
    expires_at: z.string().nullable().optional(),
    restaurant: z
      .object({ id: z.string(), name: z.string(), city: z.string(), cuisine: z.string() })
      .optional(),
    items: z.array(LineItemSchema).optional(),
    total: z.number().optional(),
    eta_minutes: z.number().optional(),
    address: AddressSchema.optional(),
    requires_over_2000_ack: z.boolean().optional(),
  })
  .catchall(z.unknown());

export const PlaceOrderOutputSchema = z
  .object({
    ...EnvelopeBase,
    order: z
      .object({
        id: z.string(),
        confirmation_id: z.string(),
        restaurant_id: z.string(),
        restaurant_name: z.string(),
        status: z.string(),
        items: z.array(LineItemSchema),
        total: z.number(),
        eta_minutes: z.number(),
        address: AddressSchema,
        placed_at: z.string(),
      })
      .optional(),
  })
  .catchall(z.unknown());

export const TrackOrderOutputSchema = z
  .object({
    ...EnvelopeBase,
    order: OrderViewSchema.optional(),
  })
  .catchall(z.unknown());

export const CancelOrderOutputSchema = TrackOrderOutputSchema;
