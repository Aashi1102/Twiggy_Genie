import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { McpContext } from "./server";
import {
  addToCartTool,
  cancelOrderTool,
  getMenuTool,
  placeOrderTool,
  previewOrderTool,
  searchRestaurantsTool,
  trackOrderTool,
  viewCartTool,
  type ToolContext,
  type ToolEnvelope,
} from "../tools";
import {
  AddToCartInputSchema,
  AddToCartOutputSchema,
  CancelOrderInputSchema,
  CancelOrderOutputSchema,
  GetMenuInputSchema,
  GetMenuOutputSchema,
  PlaceOrderInputSchema,
  PlaceOrderOutputSchema,
  PreviewOrderInputSchema,
  PreviewOrderOutputSchema,
  SearchRestaurantsInputSchema,
  SearchRestaurantsOutputSchema,
  TrackOrderInputSchema,
  TrackOrderOutputSchema,
  ViewCartInputSchema,
  CartOutputSchema,
} from "../tools/schemas";

/** PLAN §5: the same JSON goes in content[0].text and structuredContent; isError on ok:false. */
export function toCallResult(envelope: ToolEnvelope): CallToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify(envelope) }],
    structuredContent: envelope as Record<string, unknown>,
    ...(envelope.ok ? {} : { isError: true }),
  };
}

export function registerTwiggyTools(server: McpServer, context: McpContext): void {
  server.registerTool(
    "search_restaurants",
    {
      title: "Search restaurants",
      description:
        "Find open restaurants in a city (default: the user's city) by cuisine, query, price, rating, ETA, or veg-only. Results are already filtered for the user's diet and allergens, and each restaurant has one safe suggested dish. ETA = prep time + travel time + handoff.",
      inputSchema: SearchRestaurantsInputSchema,
      outputSchema: SearchRestaurantsOutputSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async (args) => toCallResult(await searchRestaurantsTool(context, args)),
  );

  server.registerTool(
    "get_menu",
    {
      title: "Get restaurant menu",
      description:
        "Get a restaurant's menu with id, price, veg type, Jain flag, spice level, allergens, prep time, and ETA. The whole menu is returned by default; each dish has safe_for_user and blocked_reasons for this user. Optional filters: max_price, max_spice, veg_only, jain_only, exclude_allergens, limit.",
      inputSchema: GetMenuInputSchema,
      outputSchema: GetMenuOutputSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async (args) => toCallResult(await getMenuTool(context, args)),
  );

  server.registerTool(
    "add_to_cart",
    {
      title: "Add a dish to the cart",
      description:
        "Add a dish to the user's cart, or set its quantity (mode=set, quantity=0 removes it). Use replace_dish_id to swap a dish in one call. Blocked without writing if the dish contains one of the user's allergens, breaks their diet, or the restaurant is closed. One restaurant per cart: adding from another restaurant returns restaurant_mismatch and keeps the current cart.",
      inputSchema: AddToCartInputSchema,
      outputSchema: AddToCartOutputSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async (args) => toCallResult(await addToCartTool(context, args)),
  );

  server.registerTool(
    "view_cart",
    {
      title: "View the cart",
      description:
        "Show the user's open cart: items, total, restaurant, ETA, soft-budget warning, current guardrail blockers, and whether the cart is eligible for preview_order.",
      inputSchema: ViewCartInputSchema,
      outputSchema: CartOutputSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async (args) => toCallResult(await viewCartTool(context, args)),
  );

  server.registerTool(
    "preview_order",
    {
      title: "Preview the order",
      description:
        "Validate the cart and show the final total, ETA, items, and address, and return a single-use confirmation_id (valid 10 minutes). This does NOT place an order. If the total is above ₹2,000, the first call returns confirmation_id=null and requires_over_2000_ack=true; call again with confirm_over_2000=true to get the confirmation_id. Show the preview to the user and get their yes before place_order.",
      inputSchema: PreviewOrderInputSchema,
      outputSchema: PreviewOrderOutputSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async (args) => toCallResult(await previewOrderTool(context, args)),
  );

  server.registerTool(
    "place_order",
    {
      title: "Place the order",
      description:
        "Place the order for a confirmation_id from preview_order. Re-checks the owner, expiry, cart contents, restaurant open state, diet, and allergens. The id works once. A cart change after preview returns cart_changed. Never call this without a fresh preview that the user confirmed.",
      inputSchema: PlaceOrderInputSchema,
      outputSchema: PlaceOrderOutputSchema,
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    },
    async (args) => toCallResult(await placeOrderTool(context, args)),
  );

  server.registerTool(
    "track_order",
    {
      title: "Track an order",
      description:
        "Get an order's status, timeline events, ETA, items, and whether it can still be cancelled. Without order_id, returns the user's latest active order, else the latest order. Status advances on read: PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED.",
      inputSchema: TrackOrderInputSchema,
      outputSchema: TrackOrderOutputSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async (args) => toCallResult(await trackOrderTool(context, args)),
  );

  server.registerTool(
    "cancel_order",
    {
      title: "Cancel an order",
      description:
        "Cancel an order. Allowed only while the order is PLACED or ACCEPTED; later statuses return cannot_cancel. Cancelling an already cancelled order returns it unchanged.",
      inputSchema: CancelOrderInputSchema,
      outputSchema: CancelOrderOutputSchema,
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    },
    async (args) => toCallResult(await cancelOrderTool(context, args)),
  );
}
