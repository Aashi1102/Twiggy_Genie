import { streamText, stepCountIs, tool, type LanguageModel, type ModelMessage } from "ai";
import { z } from "zod";
import { CONFIRMATION_TTL_MS } from "../commerce/cart-core";
import type { Db } from "../db/client";
import { dishes, restaurants } from "../db/schema";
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
  CancelOrderInputSchema,
  GetMenuInputSchema,
  SearchRestaurantsInputSchema,
  TrackOrderInputSchema,
  ViewCartInputSchema,
} from "../tools/schemas";
import { asksToCancel, classifyReply } from "./affirmative";
import { applyChatRestrictions } from "./effective-profile";
import { getAgentModel } from "./model";
import { loadPreferences, matchFavourites } from "./preferences";
import { buildSystemPrompt, CLARIFY_QUESTION, highValueQuestion, PREVIEW_QUESTION } from "./prompts";
import {
  getOrCreateConversation,
  loadAgentProfile,
  loadHistoryRows,
  saveMessage,
  updatePendingState,
} from "./store";
import type {
  AgentEvent,
  CartPayload,
  ChatOrder,
  ChatPreview,
  PendingStage,
  ToolTraceEntry,
  TurnResult,
  TurnUsage,
} from "./types";

export type RunTurnInput = {
  db: Db;
  userId: string;
  conversationId?: string | null;
  userText: string;
  onEvent?: (event: AgentEvent) => void;
  /** Tests inject a mock model; production uses the env provider (Gemini, else Groq). */
  model?: LanguageModel;
  now?: Date;
};

type Pending = { stage: PendingStage; confirmationId: string | null; until: Date | null };

const CLEARED: Pending = { stage: "none", confirmationId: null, until: null };
const ZERO_USAGE: TurnUsage = { inputTokens: 0, outputTokens: 0 };

type TopCandidate = {
  restaurantName: string;
  dishName: string;
  dishId: string;
  price: number;
};

const PreviewForModelInputSchema = z.object({});

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function makeTrace(
  name: string,
  env: ToolEnvelope,
  summary: string,
  args?: Record<string, unknown>,
): ToolTraceEntry {
  const entry: ToolTraceEntry = { name, ok: env.ok, summary };
  if (!env.ok) entry.code = env.code;
  if (args && Object.keys(args).length > 0) entry.args = args;
  return entry;
}

function cartFromEnv(env: ToolEnvelope): CartPayload | null {
  if (!env.ok) return null;
  return (env as { cart?: CartPayload }).cart ?? null;
}

function orderFromEnv(env: ToolEnvelope): ChatOrder | null {
  if (!env.ok) return null;
  return (env as { order?: ChatOrder }).order ?? null;
}

function toChatPreview(env: ToolEnvelope): ChatPreview | null {
  if (!env.ok) return null;
  const e = env as Record<string, unknown>;
  if (!e.restaurant || !Array.isArray(e.items) || !e.address) return null;
  return {
    confirmation_id: typeof e.confirmation_id === "string" ? e.confirmation_id : null,
    expires_at: typeof e.expires_at === "string" ? e.expires_at : null,
    restaurant: e.restaurant as ChatPreview["restaurant"],
    items: e.items as ChatPreview["items"],
    total: Number(e.total ?? 0),
    eta_minutes: Number(e.eta_minutes ?? 0),
    address: e.address as ChatPreview["address"],
    requires_over_2000_ack: Boolean(e.requires_over_2000_ack),
    blockers: Array.isArray(e.blockers) ? (e.blockers as string[]) : [],
  };
}

function countQuestions(text: string): number {
  return (text.match(/\?/g) ?? []).length;
}

/** Drop any question clause from model text, so only the server's question remains. */
function stripQuestions(text: string): string {
  return text
    .replace(/[^.!?\n]*\?/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** PLAN §8 step 3: one question max per turn. Two or more → pick the top safe candidate. */
function enforceSingleQuestion(reply: string, top: TopCandidate | null): string {
  if (countQuestions(reply) <= 1) return reply;
  if (top) return `Shall I go with ${top.dishName} from ${top.restaurantName} for ₹${top.price}?`;
  const index = reply.indexOf("?");
  return index >= 0 ? reply.slice(0, index + 1).trim() : reply;
}

/**
 * Model text that explains why it cannot add or order something (refusal, blocked
 * dish, no match). The server must not push a preview over such a reply.
 */
const REFUSAL_TEXT_PATTERN =
  /\b(?:can'?t|cannot|can not|won'?t|will not|not safe|unsafe|allerg\w*|no safe|not available|unavailable|don'?t have|do not have|don'?t serve|do not serve|no exact match|not found|could not find|couldn'?t find|cannot find|not on (?:the|our) menu|not possible|sorry|there is no|there are no|closed|not open)\b/i;

function placeFailureReply(env: ToolEnvelope): string {
  if (env.ok) return "";
  switch (env.code) {
    case "confirmation_expired":
      return "That confirmation expired, so I did not place an order. Shall I make a new preview?";
    case "confirmation_used":
      return "That confirmation was already used, so I did not place another order.";
    case "confirmation_not_found":
      return "I could not find a valid preview for that, so I did not place an order. Shall I make a new preview?";
    case "cart_changed":
      return "Your cart changed after the preview, so I did not place the order. Shall I make a new preview?";
    case "restaurant_closed":
      return "The restaurant is closed now, so I did not place the order.";
    case "allergen_conflict":
    case "diet_conflict":
      return `${env.message} I did not place the order.`;
    default:
      return `I could not place the order: ${env.message}`;
  }
}

function highValuePreviewFailureReply(env: ToolEnvelope): string {
  if (env.ok) return "I could not confirm the order. Please preview it again.";
  switch (env.code) {
    case "empty_cart":
    case "cart_changed":
      return "Your cart changed, so I did not place the order. Shall I make a new preview?";
    case "restaurant_closed":
      return "The restaurant is closed now, so I did not place the order.";
    case "allergen_conflict":
    case "diet_conflict":
      return `${env.message} I did not place the order.`;
    default:
      return `I could not place the order: ${env.message}`;
  }
}

/** Cravings that count as a food keyword, including common Hinglish words. */
const CRAVING_KEYWORDS = new Set([
  "spicy",
  "teekha",
  "tikha",
  "chatpata",
  "sweet",
  "dessert",
  "desserts",
  "meetha",
  "mithai",
  "snack",
  "snacks",
]);

/** Meal names count as a food hint ("a vegetarian dinner without dairy"). */
const MEAL_KEYWORDS = new Set([
  "breakfast",
  "brunch",
  "lunch",
  "dinner",
  "supper",
  "meal",
  "meals",
  "tiffin",
]);

/** Diet names count as a food hint ("jain food, gluten free"). */
const DIET_KEYWORDS = new Set([
  "jain",
  "vegetarian",
  "veg",
  "vegan",
  "eggetarian",
  "eggitarian",
  "nonveg",
]);

// "gluten free", "dairy-free", "without dairy", "no dairy", "nut free".
const DIET_FREE_PATTERN =
  /\b(?:gluten|dairy|lactose|nuts?|peanuts?|soy|sugar|oil)[\s-]*free\b|\b(?:without|no)\s+(?:dairy|gluten|nuts?|peanuts?|soy|sugar|oil|onion|garlic)\b/;

// A stated budget: "under 350", "₹300", "rs 300", "below rs. 250", "up to 400", "budget 500".
const BUDGET_PATTERN =
  /(?:₹|rs\.?|inr)\s*\d{2,}|\b(?:under|below|less than|within|upto|up to|max(?:imum)?|budget(?: of| is)?)\s+(?:₹|rs\.?|inr)?\s*\d{2,}\b/;

/**
 * PLAN §8 ask-vs-act code gate: does the message name a real dish, cuisine, or
 * restaurant from the DB, or a craving (spicy, sweet, teekha, meetha), or a meal
 * (breakfast, lunch, dinner), diet (jain, vegetarian, gluten free), or budget
 * ("under 350", "₹300")? Used to block a blind add_to_cart on a fresh cart.
 * Vague texts like "something nice" or "make it two" still fail the gate.
 */
export async function messageHasFoodKeyword(db: Db, text: string): Promise<boolean> {
  const lower = text.toLowerCase();
  const tokens = new Set(lower.split(/[^a-z0-9]+/).filter((token) => token.length >= 3));
  if (tokens.size === 0) return false;
  if ([...tokens].some((token) => CRAVING_KEYWORDS.has(token))) return true;
  if ([...tokens].some((token) => MEAL_KEYWORDS.has(token) || DIET_KEYWORDS.has(token))) return true;
  if (DIET_FREE_PATTERN.test(lower) || BUDGET_PATTERN.test(lower)) return true;

  const [dishRows, restaurantRows] = await Promise.all([
    db.select({ name: dishes.name }).from(dishes),
    db.select({ cuisine: restaurants.cuisine, name: restaurants.name }).from(restaurants),
  ]);

  for (const row of restaurantRows) {
    const cuisine = row.cuisine.trim().toLowerCase();
    if (cuisine && lower.includes(cuisine)) return true;
    const name = row.name.trim().toLowerCase();
    if (name && lower.includes(name)) return true;
  }
  for (const row of dishRows) {
    const name = row.name.toLowerCase();
    if (name && lower.includes(name)) return true;
    for (const word of name.split(/[^a-z]+/)) {
      if (word.length >= 3 && tokens.has(word)) return true;
    }
  }
  return false;
}

// ---------------------------------------------------------------------------
// Orchestrator (PLAN §8)
// ---------------------------------------------------------------------------

export async function runTurn(input: RunTurnInput): Promise<TurnResult> {
  const { db, userId, userText, onEvent, now = new Date() } = input;
  const emit = (event: AgentEvent): void => {
    try {
      onEvent?.(event);
    } catch {
      // A broken UI listener must not break the turn.
    }
  };

  const serverProfile = await loadAgentProfile(db, userId);
  if (!serverProfile) throw new Error("Profile not found for this user.");

  const conversation = await getOrCreateConversation(db, userId, input.conversationId);
  emit({ type: "conversation", conversationId: conversation.id });

  // Read history before saving the new user message.
  const historyRows = await loadHistoryRows(db, conversation.id, 20);
  const history: ModelMessage[] = [];
  for (const row of historyRows) {
    if (row.role !== "user" && row.role !== "assistant") continue;
    const raw = row.content as { text?: unknown } | null;
    const text = raw && typeof raw.text === "string" ? raw.text : "";
    if (!text.trim()) continue;
    history.push(
      row.role === "user" ? { role: "user", content: text } : { role: "assistant", content: text },
    );
  }

  await saveMessage(db, conversation.id, "user", { text: userText });

  const effective = applyChatRestrictions(serverProfile, userText);
  const ctx: ToolContext = { db, userId, profile: effective.profile };

  // PLAN §8 step 5: preference memory from the last 20 non-cancelled orders.
  const preferences = await loadPreferences(db, userId);
  const favourites = matchFavourites(preferences, userText);
  const searchBoost =
    favourites.restaurantIds.length > 0 || favourites.dishIds.length > 0
      ? { restaurantIds: favourites.restaurantIds, dishIds: favourites.dishIds }
      : undefined;

  let cart: CartPayload | null = null;
  const refreshCart = async (): Promise<CartPayload | null> => {
    const res = await viewCartTool(ctx, {});
    const next = cartFromEnv(res);
    if (next) cart = next;
    emit({ type: "cart", cart });
    return cart;
  };
  cart = await refreshCart();

  const finish = async (final: {
    reply: string;
    trace: ToolTraceEntry[];
    preview?: ChatPreview | null;
    order?: ChatOrder | null;
    pending: Pending;
    streamed: boolean;
    usage?: TurnUsage;
  }): Promise<TurnResult> => {
    await updatePendingState(db, conversation.id, final.pending);
    const result: TurnResult = {
      conversationId: conversation.id,
      reply: final.reply,
      trace: final.trace,
      cart,
      preview: final.preview ?? null,
      order: final.order ?? null,
      pendingStage: final.pending.stage,
      orderId: final.order?.id ?? null,
      usage: final.usage ?? ZERO_USAGE,
    };
    await saveMessage(
      db,
      conversation.id,
      "assistant",
      {
        text: final.reply,
        preview: result.preview,
        order: result.order,
        cart,
        toolTrace: final.trace,
      },
      final.trace,
    );
    if (!final.streamed) emit({ type: "text", delta: final.reply });
    emit({ type: "done", result });
    return result;
  };

  // ---- 1. Pending confirmation check (code first, before any model call) ----
  const replyKind = classifyReply(userText);
  const pendingValid =
    conversation.pendingStage !== "none" &&
    conversation.pendingUntil !== null &&
    conversation.pendingUntil.getTime() > now.getTime();

  if (conversation.pendingStage !== "none" && replyKind === "affirmative") {
    if (!pendingValid) {
      return finish({
        reply: "That preview expired, so I did not place an order. Shall I make a new preview?",
        trace: [],
        pending: CLEARED,
        streamed: false,
      });
    }

    if (conversation.pendingStage === "preview_shown" && conversation.pendingConfirmationId) {
      const placed = await placeOrderTool(ctx, {
        confirmation_id: conversation.pendingConfirmationId,
      });
      const trace = [
        makeTrace("place_order", placed, placed.ok ? "order placed" : placed.code),
      ];
      emit({ type: "tool", entry: trace[0] });

      if (!placed.ok) {
        return finish({ reply: placeFailureReply(placed), trace, pending: CLEARED, streamed: false });
      }

      const order = orderFromEnv(placed);
      if (order) emit({ type: "order", order });
      await refreshCart();
      const reply = order
        ? `Order placed at ${order.restaurant_name}. Total ₹${order.total}, ETA ${order.eta_minutes} minutes.`
        : "Order placed.";
      return finish({ reply, trace, order, pending: CLEARED, streamed: false });
    }

    if (conversation.pendingStage === "high_value_ack") {
      // Second yes: preview with the server-only flag, then place, in that order.
      const secondPreview = await previewOrderTool(ctx, { confirm_over_2000: true });
      const trace: ToolTraceEntry[] = [
        makeTrace(
          "preview_order",
          secondPreview,
          secondPreview.ok ? "confirmed above ₹2,000" : secondPreview.code,
        ),
      ];
      emit({ type: "tool", entry: trace[0] });

      const secondCard = toChatPreview(secondPreview);
      if (!secondPreview.ok || !secondCard || !secondCard.confirmation_id) {
        return finish({
          reply: highValuePreviewFailureReply(secondPreview),
          trace,
          pending: CLEARED,
          streamed: false,
        });
      }

      const placed = await placeOrderTool(ctx, {
        confirmation_id: secondCard.confirmation_id,
      });
      trace.push(makeTrace("place_order", placed, placed.ok ? "order placed" : placed.code));
      emit({ type: "tool", entry: trace[1] });

      if (!placed.ok) {
        return finish({ reply: placeFailureReply(placed), trace, pending: CLEARED, streamed: false });
      }

      const order = orderFromEnv(placed);
      if (order) emit({ type: "order", order });
      await refreshCart();
      const reply = order
        ? `Confirmed above ₹2,000. Order placed at ${order.restaurant_name}. Total ₹${order.total}, ETA ${order.eta_minutes} minutes.`
        : "Order placed.";
      return finish({ reply, trace, order, pending: CLEARED, streamed: false });
    }
  }

  if (conversation.pendingStage !== "none" && replyKind === "negative") {
    return finish({
      reply: "Okay, no order was placed. Your cart is still saved.",
      trace: [],
      pending: CLEARED,
      streamed: false,
    });
  }

  // ---- 2. Model tool loop (no place_order in the model's tool list) ----
  const model = input.model ?? getAgentModel();
  const system = buildSystemPrompt({
    profile: effective.profile,
    addedAllergens: effective.addedAllergens,
    raisedDiet: effective.raisedDiet,
    cart,
    preferences,
  });

  const hasKeyword =
    (await messageHasFoodKeyword(db, userText)) ||
    favourites.matched ||
    (favourites.mentionsUsual && preferences.orderCount > 0);
  let clarificationAsked = false;
  let clarificationStopped = false;
  let previewCard: ChatPreview | null = null;
  let pending: Pending = CLEARED;
  let order: ChatOrder | null = null;
  let topCandidate: TopCandidate | null = null;
  let cartItems = cart?.items.length ?? 0;
  const trace: ToolTraceEntry[] = [];

  const record = (
    name: string,
    env: ToolEnvelope,
    summary: string,
    args?: Record<string, unknown>,
  ): ToolTraceEntry => {
    const entry = makeTrace(name, env, summary, args);
    trace.push(entry);
    emit({ type: "tool", entry });
    return entry;
  };

  const runAddToCart = async (
    args: Parameters<typeof addToCartTool>[1],
  ): Promise<ToolEnvelope> => {
    if (cartItems === 0 && !hasKeyword && !clarificationAsked) {
      clarificationAsked = true;
      clarificationStopped = true;
      const blocked: ToolEnvelope = {
        ok: false,
        code: "clarification_required",
        message:
          "The user did not say what food they want. Stop and ask one clarifying question.",
      };
      record("add_to_cart", blocked, "needs a dish or cuisine first", { ...args });
      return blocked;
    }
    const env = await addToCartTool(ctx, args);
    if (env.ok) {
      const next = cartFromEnv(env);
      if (next) cart = next;
      cartItems = cart?.items.length ?? cartItems;
      emit({ type: "cart", cart });
      record("add_to_cart", env, `${cart?.item_count ?? 0} items, ₹${cart?.total ?? 0}`, { ...args });
    } else {
      record("add_to_cart", env, env.code, { ...args });
    }
    return env;
  };

  const runPreview = async (): Promise<ToolEnvelope> => {
    const env = await previewOrderTool(ctx, {});
    const card = toChatPreview(env);
    if (env.ok && card) {
      previewCard = card;
      const needsSecond = card.requires_over_2000_ack && !card.confirmation_id;
      pending = needsSecond
        ? {
            stage: "high_value_ack",
            confirmationId: null,
            until: new Date(now.getTime() + CONFIRMATION_TTL_MS),
          }
        : {
            stage: "preview_shown",
            confirmationId: card.confirmation_id,
            until: card.expires_at
              ? new Date(card.expires_at)
              : new Date(now.getTime() + CONFIRMATION_TTL_MS),
          };
      emit({ type: "preview", preview: card });
      record(
        "preview_order",
        env,
        needsSecond ? `₹${card.total}, needs second confirmation` : `₹${card.total}, ready`,
      );
    } else {
      record("preview_order", env, env.ok ? "invalid preview" : env.code);
    }
    return env;
  };

  const tools = {
    search_restaurants: tool({
      description:
        "Search open restaurants in the user's city (or another city) by query, cuisine, max_price, max_eta_minutes, veg_only, min_rating, open_now, sort, limit. Results are filtered for the user's diet and allergens. Each restaurant has one safe suggested_dish with its id and price. Do not pass taste words like spicy or sweet as query; omit query for a craving. A query of spicy returns spicy dishes (spice_level 4 or 5).",
      inputSchema: SearchRestaurantsInputSchema,
      execute: async (args) => {
        const env = await searchRestaurantsTool(ctx, args, searchBoost);
        if (env.ok) {
          const list = (env as { restaurants?: Array<Record<string, any>> }).restaurants ?? [];
          const first = list[0];
          if (first?.suggested_dish) {
            topCandidate = {
              restaurantName: String(first.name ?? ""),
              dishName: String(first.suggested_dish.name ?? ""),
              dishId: String(first.suggested_dish.id ?? ""),
              price: Number(first.suggested_dish.price ?? 0),
            };
          }
          const total = (env as { total_matched?: number }).total_matched ?? list.length;
          record("search_restaurants", env, `${total} matches`, { ...args });
        } else {
          record("search_restaurants", env, env.code, { ...args });
        }
        return env;
      },
    }),

    get_menu: tool({
      description:
        "Get a restaurant's menu by restaurant_id. Each dish shows price, veg_type, jain_friendly, spice_level, allergens, eta_minutes, safe_for_user, and blocked_reasons. Optional filters: max_price, max_spice, veg_only, jain_only, exclude_allergens, limit.",
      inputSchema: GetMenuInputSchema,
      execute: async (args) => {
        const env = await getMenuTool(ctx, args);
        if (env.ok) {
          const list = (env as { dishes?: unknown[] }).dishes ?? [];
          record("get_menu", env, `${list.length} dishes`, { ...args });
        } else {
          record("get_menu", env, env.code, { ...args });
        }
        return env;
      },
    }),

    add_to_cart: tool({
      description:
        "Add a dish to the cart by dish_id, or set its quantity (mode=set; quantity=0 removes it). Use replace_dish_id to swap a dish in one call. Unsafe dishes, closed restaurants, and a second restaurant are blocked with a reason.",
      inputSchema: AddToCartInputSchema,
      execute: (args) => runAddToCart(args),
    }),

    view_cart: tool({
      description:
        "Show the user's current cart: items, quantities, total, restaurant, soft-budget warning, blockers, and whether it is eligible for preview_order.",
      inputSchema: ViewCartInputSchema,
      execute: async () => {
        const env = await viewCartTool(ctx, {});
        if (env.ok) {
          const next = cartFromEnv(env);
          if (next) cart = next;
          cartItems = cart?.items.length ?? cartItems;
          emit({ type: "cart", cart });
          record("view_cart", env, `${cart?.item_count ?? 0} items, ₹${cart?.total ?? 0}`);
        } else {
          record("view_cart", env, env.code);
        }
        return env;
      },
    }),

    preview_order: tool({
      description:
        "Validate the cart and show the final total, ETA, items, and delivery address. Does NOT place an order. Takes no arguments. Show the preview to the user and ask for a yes. If the total is above ₹2,000 the reply has requires_over_2000_ack=true; tell the user the total is above ₹2,000 and ask them to confirm again.",
      inputSchema: PreviewForModelInputSchema,
      execute: () => runPreview(),
    }),

    track_order: tool({
      description:
        "Get an order's status, timeline events, ETA, items, and whether it can still be cancelled. Without order_id, returns the latest active order, else the latest order.",
      inputSchema: TrackOrderInputSchema,
      execute: async (args) => {
        const env = await trackOrderTool(ctx, args);
        if (env.ok) {
          const tracked = orderFromEnv(env);
          if (tracked) {
            order = tracked;
            emit({ type: "order", order: tracked });
          }
          record("track_order", env, `status ${tracked?.status ?? "unknown"}`, { ...args });
        } else {
          record("track_order", env, env.code, { ...args });
        }
        return env;
      },
    }),

    cancel_order: tool({
      description:
        "Cancel an order by order_id. Allowed only while the order is PLACED or ACCEPTED. Call this ONLY when the user asks to cancel or stop the order.",
      inputSchema: CancelOrderInputSchema,
      execute: async (args) => {
        if (!asksToCancel(userText)) {
          const blocked: ToolEnvelope = {
            ok: false,
            code: "cancel_not_requested",
            message: "The user did not ask to cancel an order. Do not call cancel_order.",
          };
          record("cancel_order", blocked, "blocked: user did not ask to cancel", { ...args });
          return blocked;
        }
        const env = await cancelOrderTool(ctx, args);
        if (env.ok) {
          const cancelled = orderFromEnv(env);
          if (cancelled) {
            order = cancelled;
            emit({ type: "order", order: cancelled });
          }
          record("cancel_order", env, `status ${cancelled?.status ?? "unknown"}`, { ...args });
        } else {
          record("cancel_order", env, env.code, { ...args });
        }
        return env;
      },
    }),
  };

  let modelText = "";
  let modelFailed = false;
  let usage: TurnUsage = ZERO_USAGE;
  try {
    const result = streamText({
      model,
      system,
      messages: [...history, { role: "user", content: userText }],
      tools,
      temperature: 0.2,
      stopWhen: [
        stepCountIs(6),
        () => clarificationStopped,
        () => previewCard !== null,
      ],
    });
    for await (const part of result.fullStream) {
      if (part.type === "text-delta") {
        modelText += part.text;
        emit({ type: "text", delta: part.text });
      } else if (part.type === "error") {
        throw part.error;
      }
    }
    const total = await result.totalUsage;
    usage = {
      inputTokens: total.inputTokens ?? 0,
      outputTokens: total.outputTokens ?? 0,
    };
  } catch (error) {
    console.error("Genie model turn failed:", error);
    modelFailed = true;
  }

  // ---- 2b. The user's own text asks to cancel. If the model only tracked the
  // order (for example it saw a late status) and did not call cancel_order, the
  // server attempts the cancel so the tool, not the model, decides if it is allowed.
  let serverCancel: ToolEnvelope | null = null;
  if (asksToCancel(userText) && !trace.some((entry) => entry.name === "cancel_order")) {
    let target: ChatOrder | null = order as ChatOrder | null;
    if (!target) {
      const tracked = await trackOrderTool(ctx, {});
      if (tracked.ok) {
        target = orderFromEnv(tracked);
        if (target) {
          order = target;
          emit({ type: "order", order: target });
        }
        record(
          "track_order",
          tracked,
          `status ${target?.status ?? "unknown"}`,
          {},
        );
      }
    }
    if (target) {
      serverCancel = await cancelOrderTool(ctx, { order_id: target.id });
      if (serverCancel.ok) {
        const cancelled = orderFromEnv(serverCancel);
        if (cancelled) {
          order = cancelled;
          emit({ type: "order", order: cancelled });
        }
        record("cancel_order", serverCancel, `status ${cancelled?.status ?? "unknown"}`, {
          order_id: target.id,
        });
      } else {
        record("cancel_order", serverCancel, serverCancel.code, { order_id: target.id });
      }
    }
  }

  // ---- 2c. The model found a safe top dish but only asked a question (for example
  // "Jeera Rice ... or Millet Khichdi ...?"). On an empty cart with a real food hint
  // and no refusal text, the server adds the top safe candidate and previews it, using
  // the same tools and guardrails. The order still needs the user's yes.
  // topCandidate is set inside the search tool callback; read it through a function so
  // TypeScript does not narrow it to null here.
  const topSafeCandidate = (): TopCandidate | null => topCandidate;
  const candidate = topSafeCandidate();
  if (
    !clarificationStopped &&
    !previewCard &&
    !order &&
    cartItems === 0 &&
    hasKeyword &&
    candidate &&
    countQuestions(modelText) > 0 &&
    !REFUSAL_TEXT_PATTERN.test(modelText)
  ) {
    const added = await runAddToCart({ dish_id: candidate.dishId, quantity: 1, mode: "add" });
    if (added.ok) await runPreview();
  }

  // ---- 3. Compose the reply and save the pending state ----
  let reply: string;
  let streamed = true;

  const currentOrder = order as ChatOrder | null;
  if (serverCancel?.ok) {
    reply = currentOrder
      ? `Your order at ${currentOrder.restaurant_name} has been cancelled.`
      : "Your order has been cancelled.";
  } else if (serverCancel && !serverCancel.ok && serverCancel.code === "cannot_cancel") {
    const rawStatus = (serverCancel as { status?: unknown }).status;
    const status =
      typeof rawStatus === "string" ? rawStatus : (currentOrder?.status ?? "too late");
    const modelReply = modelText.trim();
    reply = modelReply || `Your order is ${status}, so it can no longer be cancelled.`;
  } else if (clarificationStopped) {
    reply = CLARIFY_QUESTION;
  } else if (previewCard) {
    const card = previewCard as ChatPreview;
    const question =
      card.requires_over_2000_ack && !card.confirmation_id
        ? highValueQuestion(card.total)
        : PREVIEW_QUESTION;
    const base = stripQuestions(modelText);
    reply = base ? `${base}\n\n${question}` : question;
  } else if (modelFailed) {
    reply = "I could not reach the assistant just now. Please try again in a moment.";
    streamed = false;
  } else {
    const top = topSafeCandidate();
    reply = enforceSingleQuestion(modelText.trim(), top);
    if (!reply) {
      // The model stopped after its tool calls without text (for example it hit the
      // step limit). Say there is no exact match and offer the top safe dish found.
      reply = top
        ? `There is no exact match for that. Would you like ${top.dishName} from ${top.restaurantName} for ₹${top.price} instead?`
        : "Please tell me what you would like to order.";
    }
  }

  return finish({
    reply,
    trace,
    preview: previewCard,
    order,
    pending: previewCard ? pending : CLEARED,
    streamed,
    usage,
  });
}
