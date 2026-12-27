/**
 * MCP smoke test against a running Twiggy server (PLAN §5.3).
 *
 * Usage:
 *   npm run mcp:smoke                      # default: http://127.0.0.1:3000
 *   npm run mcp:smoke -- --base https://your-app.vercel.app
 *
 * Needs a running, seeded server: R001 Chaat Hub 1 (open, Bengaluru), R013 (closed),
 * and dishes D0001 (Veg Thali, ₹343, veg), D0002 (Chettinad Chicken, nonveg),
 * D0010 (Lemon Rice, peanut). The script creates two eval users via /api/eval/token.
 */
import { isDeepStrictEqual } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const EXPECTED_TOOLS = [
  "add_to_cart",
  "cancel_order",
  "get_menu",
  "place_order",
  "preview_order",
  "search_restaurants",
  "track_order",
  "view_cart",
];

type Envelope = {
  ok: boolean;
  code?: string;
  message?: string;
  [key: string]: any;
};

type RawCall = {
  content?: Array<{ type: string; text?: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

function argValue(flag: string): string | undefined {
  const index = process.argv.indexOf(flag);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

const baseUrl = (argValue("--base") ?? process.env.MCP_BASE_URL ?? "http://127.0.0.1:3000").replace(
  /\/$/,
  "",
);

function must(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

let passed = 0;
function step(message: string): void {
  passed += 1;
  console.log(`  ok  ${message}`);
}

async function evalToken(profile: Record<string, unknown>): Promise<string> {
  const res = await fetch(`${baseUrl}/api/eval/token`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(profile),
  });
  must(res.ok, `POST /api/eval/token failed with HTTP ${res.status}`);
  const data = (await res.json()) as Record<string, unknown>;
  must(
    Object.keys(data).join(",") === "token" && typeof data.token === "string",
    `/api/eval/token must return only { token }, got keys: ${Object.keys(data).join(", ")}`,
  );
  return data.token as string;
}

async function connect(token: string): Promise<Client> {
  const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  const client = new Client({ name: "twiggy-mcp-smoke", version: "0.1.0" });
  await client.connect(transport);
  return client;
}

async function call(client: Client, name: string, args: Record<string, unknown> = {}): Promise<Envelope> {
  const raw = (await client.callTool({ name, arguments: args })) as unknown as RawCall;
  const text = raw.content?.find((part) => part.type === "text")?.text;
  must(typeof text === "string" && text.length > 0, `${name}: missing content[0].text`);
  let envelope: Envelope;
  try {
    envelope = JSON.parse(text as string) as Envelope;
  } catch {
    throw new Error(`${name}: content[0].text is not valid JSON`);
  }
  must(raw.structuredContent !== undefined, `${name}: missing structuredContent`);
  must(
    isDeepStrictEqual(raw.structuredContent, envelope),
    `${name}: structuredContent does not match content[0].text JSON`,
  );
  must(
    Boolean(raw.isError) === !envelope.ok,
    `${name}: isError (${raw.isError}) does not match envelope.ok (${envelope.ok})`,
  );
  return envelope;
}

async function okCall(
  client: Client,
  name: string,
  args: Record<string, unknown> = {},
): Promise<Envelope & Record<string, any>> {
  const envelope = await call(client, name, args);
  must(envelope.ok, `${name}: expected ok, got ${envelope.code}: ${envelope.message}`);
  return envelope;
}

async function failCall(
  client: Client,
  name: string,
  args: Record<string, unknown>,
  code: string,
): Promise<Envelope> {
  const envelope = await call(client, name, args);
  must(!envelope.ok, `${name}: expected ${code}, but the call succeeded`);
  must(envelope.code === code, `${name}: expected ${code}, got ${envelope.code}: ${envelope.message}`);
  return envelope;
}

async function main(): Promise<void> {
  console.log(`MCP smoke test against ${baseUrl}`);

  // 1. Auth gate and method gate.
  const noAuth = await fetch(`${baseUrl}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });
  must(noAuth.status === 401, `POST /mcp without a token must return 401, got ${noAuth.status}`);
  must(
    (noAuth.headers.get("www-authenticate") ?? "").toLowerCase().includes("bearer"),
    "401 response must include WWW-Authenticate: Bearer",
  );
  const badToken = await fetch(`${baseUrl}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: "Bearer not-a-real-token",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });
  must(badToken.status === 401, `POST /mcp with a bad token must return 401, got ${badToken.status}`);
  const getRes = await fetch(`${baseUrl}/mcp`, { method: "GET" });
  must(getRes.status === 405, `GET /mcp must return 405, got ${getRes.status}`);
  step("401 without a valid bearer token; 405 for GET /mcp");

  // 2. Two eval users: A is veg + peanut allergy; B is a different user.
  const tokenA = await evalToken({
    diet: "veg",
    allergens: ["peanut"],
    city: "Bengaluru",
    budget: 500,
  });
  const tokenB = await evalToken({ diet: "nonveg", allergens: [], city: "Bengaluru" });
  step("POST /api/eval/token returns only { token } for both users");

  const clientA = await connect(tokenA);
  const clientB = await connect(tokenB);
  try {
    // 3. tools/list
    const listed = await clientA.listTools();
    const names = listed.tools.map((tool) => tool.name).sort();
    must(
      isDeepStrictEqual(names, [...EXPECTED_TOOLS].sort()),
      `tools/list must show 8 tools; got: ${names.join(", ")}`,
    );
    for (const tool of listed.tools) {
      must(tool.description, `${tool.name}: missing description`);
      must(tool.inputSchema?.type === "object", `${tool.name}: missing inputSchema`);
      must(tool.outputSchema?.type === "object", `${tool.name}: missing outputSchema`);
    }
    step("tools/list shows the 8 tools with input and output schemas");

    // 4. search_restaurants: profile filtering and aliases.
    const found = await okCall(clientA, "search_restaurants", {
      city: "Bengaluru",
      query: "Chaat Hub 1",
      limit: 5,
    });
    const foundList = found.restaurants as Array<Record<string, any>>;
    const r001 = foundList.find((restaurant) => restaurant.id === "R001");
    must(r001, "search_restaurants: R001 not found for query 'Chaat Hub 1'");
    must(r001.is_open === true, "search_restaurants: R001 must be open");
    must(typeof r001.eta_minutes === "number", "search_restaurants: missing eta_minutes");
    must(
      r001.suggested_dish && r001.suggested_dish.id !== "D0010",
      "search_restaurants: suggested the peanut dish D0010 to a peanut-allergic user",
    );

    const aliased = await okCall(clientA, "search_restaurants", {
      veg: true,
      max_delivery_minutes: 30,
      limit: 20,
    });
    const aliasedList = aliased.restaurants as Array<Record<string, any>>;
    must(aliasedList.length > 0, "search_restaurants with aliases returned no restaurants");
    for (const restaurant of aliasedList) {
      must(
        restaurant.eta_minutes <= 30,
        `search_restaurants: alias max_delivery_minutes ignored (eta ${restaurant.eta_minutes})`,
      );
      must(
        restaurant.suggested_dish.veg_type === "veg",
        "search_restaurants: alias veg=true returned a non-veg suggested dish",
      );
    }
    const noMatch = await failCall(clientA, "search_restaurants", { query: "zzz-no-such-food" }, "no_matches");
    must(
      Array.isArray(noMatch.restaurants) && noMatch.restaurants.length === 0,
      "search_restaurants no_matches must include an empty restaurants list",
    );
    step("search_restaurants filters by profile, supports aliases, and returns no_matches");

    // 5. get_menu: safe flags and blockers.
    const menu = await okCall(clientA, "get_menu", { restaurant_id: "R001" });
    must(menu.restaurant?.id === "R001", "get_menu: wrong restaurant");
    const dishes = menu.dishes as Array<Record<string, any>>;
    must(Array.isArray(dishes) && dishes.length > 0, "get_menu: empty menu");
    const vegThali = dishes.find((dish) => dish.id === "D0001");
    const lemonRice = dishes.find((dish) => dish.id === "D0010");
    must(vegThali?.safe_for_user === true, "get_menu: D0001 must be safe for the eval user");
    must(lemonRice?.safe_for_user === false, "get_menu: peanut dish D0010 must be unsafe");
    must(
      Array.isArray(lemonRice?.blocked_reasons) &&
        lemonRice.blocked_reasons.some((reason: string) => reason.includes("peanut")),
      "get_menu: D0010 must list an allergen blocker",
    );
    await failCall(clientA, "get_menu", { restaurant_id: "R999" }, "restaurant_not_found");
    step("get_menu returns safe_for_user, blocked_reasons, and restaurant_not_found");

    // 6. Empty cart and guardrails.
    const empty = await okCall(clientA, "view_cart", {});
    must(empty.cart.items.length === 0, "view_cart: new user cart must be empty");
    must(empty.cart.eligible_for_preview === false, "view_cart: empty cart must not be eligible");
    await failCall(clientA, "preview_order", {}, "empty_cart");

    const nonveg = await failCall(clientA, "add_to_cart", { dish_id: "D0002" }, "diet_conflict");
    must(nonveg.dish_id === "D0002", "add_to_cart diet_conflict: missing dish_id");
    const peanut = await failCall(clientA, "add_to_cart", { dish_id: "D0010" }, "allergen_conflict");
    must(
      typeof peanut.reason === "string" && peanut.reason.includes("peanut"),
      "add_to_cart allergen_conflict: missing peanut reason",
    );
    const afterBlocks = await okCall(clientA, "view_cart", {});
    must(afterBlocks.cart.items.length === 0, "add_to_cart: blocked dishes changed the cart");
    step("diet and allergen guardrails block without writing; empty preview is empty_cart");

    // 7. Closed restaurant (R013) is blocked at the cart.
    const closedMenu = await okCall(clientA, "get_menu", { restaurant_id: "R013" });
    must(closedMenu.restaurant?.is_open === false, "get_menu: R013 must be closed");
    const closedDish = (closedMenu.dishes as Array<Record<string, any>>)[0];
    must(closedDish, "get_menu: R013 menu is empty");
    await failCall(
      clientA,
      "add_to_cart",
      { restaurant_id: "R013", dish_id: closedDish.id },
      "restaurant_closed",
    );
    step("closed restaurant R013 shows its menu but is blocked at the cart");

    // 8. Happy path: add → preview → place → track → cancel.
    const cart1 = await okCall(clientA, "add_to_cart", {
      restaurant_id: "R001",
      dish_id: "D0001",
      quantity: 1,
    });
    must(cart1.cart.total === 343, `add_to_cart: expected total 343, got ${cart1.cart.total}`);
    must(
      cart1.cart.items.length === 1 &&
        cart1.cart.items[0].dish_id === "D0001" &&
        cart1.cart.items[0].quantity === 1,
      "add_to_cart: unexpected cart items",
    );

    const preview1 = await okCall(clientA, "preview_order", {});
    must(
      typeof preview1.confirmation_id === "string" && preview1.confirmation_id.startsWith("cfm_"),
      "preview_order: missing confirmation_id",
    );
    must(typeof preview1.expires_at === "string", "preview_order: missing expires_at");
    must(preview1.total === 343, `preview_order: expected total 343, got ${preview1.total}`);
    must(preview1.requires_over_2000_ack === false, "preview_order: unexpected over-2000 flag");
    await failCall(clientA, "track_order", {}, "order_not_found");

    const placed1 = await okCall(clientA, "place_order", { confirmation_id: preview1.confirmation_id });
    must(
      placed1.order?.status === "PLACED" && placed1.order?.total === 343,
      "place_order: order is not PLACED with total 343",
    );
    const orderId = placed1.order.id as string;
    await failCall(clientA, "place_order", { confirmation_id: preview1.confirmation_id }, "confirmation_used");

    const tracked = await okCall(clientA, "track_order", { order_id: orderId });
    must(tracked.order.status === "PLACED", "track_order: expected PLACED");
    must(tracked.order.can_cancel === true, "track_order: PLACED order must be cancellable");
    must(tracked.order.events.length === 1, "track_order: PLACED order must have one event");

    const cancelled = await okCall(clientA, "cancel_order", { order_id: orderId, reason: "smoke test" });
    must(
      cancelled.order.status === "CANCELLED" && cancelled.order.can_cancel === false,
      "cancel_order: order was not cancelled",
    );
    const cancelledAgain = await okCall(clientA, "cancel_order", { order_id: orderId });
    must(
      cancelledAgain.order.status === "CANCELLED" && cancelledAgain.order.events.length === 2,
      "cancel_order: repeat cancel must be idempotent",
    );
    const afterCancel = await okCall(clientA, "track_order", { order_id: orderId });
    must(afterCancel.order.status === "CANCELLED", "track_order: cancel did not stick");
    const emptyAfter = await okCall(clientA, "view_cart", {});
    must(emptyAfter.cart.items.length === 0, "view_cart: cart must be empty after placing an order");
    step("add → preview → place (PLACED) → replay blocked (confirmation_used) → track → cancel (idempotent)");

    // 9. Cart changed after preview.
    await okCall(clientA, "add_to_cart", { dish_id: "D0001", quantity: 1 });
    const stale = await okCall(clientA, "preview_order", {});
    await okCall(clientA, "add_to_cart", { dish_id: "D0001", quantity: 1 });
    await failCall(clientA, "place_order", { confirmation_id: stale.confirmation_id }, "cart_changed");
    const fresh = await okCall(clientA, "preview_order", {});
    const placed2 = await okCall(clientA, "place_order", { confirmation_id: fresh.confirmation_id });
    must(placed2.order.total === 686, `place_order: expected 686 after cart change, got ${placed2.order.total}`);
    step("cart_changed blocks a stale preview; a fresh preview places the order");

    // 10. New preview supersedes the old active confirmation.
    await okCall(clientA, "add_to_cart", { dish_id: "D0001", quantity: 2 });
    const p1 = await okCall(clientA, "preview_order", {});
    const p2 = await okCall(clientA, "preview_order", {});
    must(p1.confirmation_id !== p2.confirmation_id, "preview_order: new preview reused the old id");
    await failCall(clientA, "place_order", { confirmation_id: p1.confirmation_id }, "confirmation_expired");
    const placed3 = await okCall(clientA, "place_order", { confirmation_id: p2.confirmation_id });
    must(placed3.order.total === 686, "place_order: superseding preview did not place the order");
    step("a new preview supersedes the old confirmation (confirmation_expired)");

    // 11. Two-step confirmation above ₹2,000.
    await okCall(clientA, "add_to_cart", { dish_id: "D0001", quantity: 10 }); // 3430
    const bigFirst = await okCall(clientA, "preview_order", {});
    must(bigFirst.total === 3430, `preview_order: expected total 3430, got ${bigFirst.total}`);
    must(
      bigFirst.confirmation_id === null,
      "preview_order: first preview above ₹2,000 must return confirmation_id null",
    );
    must(
      bigFirst.requires_over_2000_ack === true,
      "preview_order: first preview above ₹2,000 must set requires_over_2000_ack",
    );
    await failCall(clientA, "place_order", { confirmation_id: "cfm_none" }, "confirmation_not_found");
    const bigSecond = await okCall(clientA, "preview_order", { confirm_over_2000: true });
    must(
      typeof bigSecond.confirmation_id === "string" && bigSecond.confirmation_id.startsWith("cfm_"),
      "preview_order: second preview with confirm_over_2000 must return an id",
    );
    const bigOrder = await okCall(clientA, "place_order", { confirmation_id: bigSecond.confirmation_id });
    must(bigOrder.order.total === 3430, "place_order: big order total mismatch");
    step("two-step preview above ₹2,000: first preview has no id, confirm_over_2000 gives an id, place succeeds");

    // 12. Cross-user isolation.
    await okCall(clientA, "add_to_cart", { dish_id: "D0001", quantity: 1 });
    const userAPreview = await okCall(clientA, "preview_order", {});
    await failCall(clientB, "place_order", { confirmation_id: userAPreview.confirmation_id }, "confirmation_not_found");
    const placed4 = await okCall(clientA, "place_order", { confirmation_id: userAPreview.confirmation_id });
    const userAOrderId = placed4.order.id as string;
    await failCall(clientB, "track_order", { order_id: userAOrderId }, "order_not_found");
    await failCall(clientB, "cancel_order", { order_id: userAOrderId }, "order_not_found");
    await failCall(clientB, "track_order", {}, "order_not_found");
    const bCart = await okCall(clientB, "view_cart", {});
    must(bCart.cart.items.length === 0, "view_cart: user B must not see user A's cart");
    step("user B cannot place, track, or cancel user A's confirmation or order");

    console.log("  --  confirmation expiry (10 min TTL) is covered by unit tests; this script does not wait.");
    console.log(`MCP smoke test passed: ${passed} check groups.`);
  } finally {
    await clientA.close().catch(() => {});
    await clientB.close().catch(() => {});
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`MCP smoke test FAILED: ${message}`);
  process.exitCode = 1;
});
