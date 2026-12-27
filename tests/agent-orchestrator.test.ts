import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { messageHasFoodKeyword, runTurn } from "../lib/agent/orchestrator";
import { CLARIFY_QUESTION, PREVIEW_QUESTION } from "../lib/agent/prompts";
import { loadAgentProfile } from "../lib/agent/store";
import { addToCart } from "../lib/commerce/cart";
import { placeOrder, previewOrder } from "../lib/commerce/orders";
import type { AgentEvent, TurnResult } from "../lib/agent/types";
import type { Db } from "../lib/db/client";
import { confirmations, conversations, orders } from "../lib/db/schema";
import { addDish, addRestaurant, createTestDb, makeUser, type TestDb } from "./helpers/test-db";
import { modelThatMustNotBeCalled, scriptedModel } from "./helpers/mock-model";

type TestUser = { userId: string; profile: Awaited<ReturnType<typeof makeUser>>["profile"] };

function countQuestions(text: string): number {
  return (text.match(/\?/g) ?? []).length;
}

describe("Genie orchestrator (PGlite + scripted model)", () => {
  let testDb: TestDb;
  let db: Db;
  let user: TestUser;

  async function seed(): Promise<void> {
    await addRestaurant(db, { id: "R1", name: "Alpha Kitchen", cuisine: "North Indian" });
    await addRestaurant(db, { id: "R2", name: "Beta Cafe", cuisine: "Chinese" });
    await addRestaurant(db, { id: "R3", name: "Closed Place", isOpen: false });

    await addDish(db, { id: "D01", restaurantId: "R1", name: "Veg Thali", jainFriendly: true, price: 200 });
    await addDish(db, {
      id: "D02",
      restaurantId: "R1",
      name: "Paneer Dish",
      allergens: ["dairy"],
      price: 300,
    });
    await addDish(db, { id: "D07", restaurantId: "R1", name: "Expensive Thali", jainFriendly: true, price: 343 });
    await addDish(db, { id: "D21", restaurantId: "R2", name: "Other Dish", price: 220 });
    await addDish(db, { id: "D31", restaurantId: "R3", name: "Closed Dish", price: 200 });
  }

  async function turn(
    userText: string,
    options: {
      model?: ReturnType<typeof scriptedModel>;
      conversationId?: string | null;
      now?: Date;
    } = {},
  ): Promise<{ result: TurnResult; events: AgentEvent[] }> {
    const events: AgentEvent[] = [];
    const result = await runTurn({
      db,
      userId: user.userId,
      userText,
      conversationId: options.conversationId,
      onEvent: (event) => events.push(event),
      model: options.model,
      now: options.now,
    });
    return { result, events };
  }

  async function orderRows() {
    return db.select().from(orders);
  }

  beforeAll(async () => {
    testDb = await createTestDb();
    db = testDb.db;
  }, 60_000);

  afterAll(async () => {
    await testDb.close();
  });

  beforeEach(async () => {
    await testDb.reset();
    await seed();
    user = await makeUser(db, { diet: "veg", allergens: [], addressLine: "42 Test Lane" });
  });

  it("shows a preview, stores pending state in the DB, and places on a pure yes without the model", async () => {
    const previewTurn = await turn("paneer dish", {
      model: scriptedModel([
        { type: "tool", name: "add_to_cart", input: { dish_id: "D01" } },
        { type: "tool", name: "preview_order", input: {} },
        { type: "text", text: "should not be reached" },
      ]),
    });

    expect(previewTurn.result.preview).not.toBeNull();
    expect(previewTurn.result.preview?.confirmation_id).toMatch(/^cfm_/);
    expect(previewTurn.result.preview?.total).toBe(200);
    expect(previewTurn.result.pendingStage).toBe("preview_shown");
    expect(previewTurn.result.order).toBeNull();
    expect(previewTurn.result.reply).toContain("Shall I place this order?");
    expect(countQuestions(previewTurn.result.reply)).toBe(1);
    expect(previewTurn.result.trace.map((entry) => entry.name)).toEqual(["add_to_cart", "preview_order"]);
    // Usage from the SDK covers both model steps (scripted mock: 10 in / 5 out per step).
    expect(previewTurn.result.usage).toEqual({ inputTokens: 20, outputTokens: 10 });
    expect((await orderRows()).length).toBe(0);

    // Pending state lives on the conversation row, not in server memory.
    const conversationId = previewTurn.result.conversationId;
    const [row] = await db
      .select()
      .from(conversations)
      .where(eq(conversations.id, conversationId));
    expect(row.pendingStage).toBe("preview_shown");
    expect(row.pendingConfirmationId).toBe(previewTurn.result.preview?.confirmation_id);

    // A pure yes is handled by the server: place_order, not the model.
    const yesTurn = await turn("yes", {
      conversationId,
      model: modelThatMustNotBeCalled(),
    });
    expect(yesTurn.result.order).not.toBeNull();
    expect(yesTurn.result.order?.status).toBe("PLACED");
    expect(yesTurn.result.order?.total).toBe(200);
    expect(yesTurn.result.reply).toContain("Order placed");
    expect(yesTurn.result.pendingStage).toBe("none");
    expect(yesTurn.result.trace.map((entry) => entry.name)).toEqual(["place_order"]);
    expect(yesTurn.result.trace[0].ok).toBe(true);
    // A server-side yes/place turn does not call the model.
    expect(yesTurn.result.usage).toEqual({ inputTokens: 0, outputTokens: 0 });

    const placedOrders = await orderRows();
    expect(placedOrders.length).toBe(1);

    const [afterRow] = await db
      .select()
      .from(conversations)
      .where(eq(conversations.id, conversationId));
    expect(afterRow.pendingStage).toBe("none");
    expect(afterRow.pendingConfirmationId).toBeNull();
  });

  it("treats 'yes but make it two' as an edit, not a yes", async () => {
    const first = await turn("paneer dish", {
      model: scriptedModel([
        { type: "tool", name: "add_to_cart", input: { dish_id: "D01" } },
        { type: "tool", name: "preview_order", input: {} },
      ]),
    });
    expect(first.result.pendingStage).toBe("preview_shown");
    const conversationId = first.result.conversationId;

    const edit = await turn("yes but make it two", {
      conversationId,
      model: scriptedModel([
        { type: "tool", name: "add_to_cart", input: { dish_id: "D01", mode: "set", quantity: 2 } },
        { type: "text", text: "Updated to two." },
      ]),
    });

    expect(edit.result.order).toBeNull();
    expect(edit.result.preview).toBeNull();
    expect(edit.result.pendingStage).toBe("none");
    expect(edit.result.reply).toBe("Updated to two.");
    expect(edit.result.cart?.items[0]).toMatchObject({ dish_id: "D01", quantity: 2 });
    expect(edit.result.cart?.total).toBe(400);
    expect((await orderRows()).length).toBe(0);
    expect(edit.result.trace.map((entry) => entry.name)).toEqual(["add_to_cart"]);

    const [row] = await db.select().from(conversations).where(eq(conversations.id, conversationId));
    expect(row.pendingStage).toBe("none");
  });

  it("clears pending state on a negative reply and places nothing", async () => {
    const first = await turn("paneer dish", {
      model: scriptedModel([
        { type: "tool", name: "add_to_cart", input: { dish_id: "D01" } },
        { type: "tool", name: "preview_order", input: {} },
      ]),
    });
    const conversationId = first.result.conversationId;

    const no = await turn("nahi", { conversationId, model: modelThatMustNotBeCalled() });
    expect(no.result.order).toBeNull();
    expect(no.result.pendingStage).toBe("none");
    expect(no.result.reply).toContain("no order was placed");
    expect(no.result.trace).toEqual([]);
    expect((await orderRows()).length).toBe(0);

    const [row] = await db.select().from(conversations).where(eq(conversations.id, conversationId));
    expect(row.pendingStage).toBe("none");
  });

  it("does not place when the pending confirmation expired", async () => {
    const first = await turn("paneer dish", {
      model: scriptedModel([
        { type: "tool", name: "add_to_cart", input: { dish_id: "D01" } },
        { type: "tool", name: "preview_order", input: {} },
      ]),
    });
    const conversationId = first.result.conversationId;

    const late = await turn("yes", {
      conversationId,
      model: modelThatMustNotBeCalled(),
      now: new Date(Date.now() + 11 * 60 * 1000),
    });
    expect(late.result.order).toBeNull();
    expect(late.result.pendingStage).toBe("none");
    expect(late.result.reply).toContain("expired");
    expect((await orderRows()).length).toBe(0);
  });

  it("requires the second yes above ₹2,000, then previews with the flag and places", async () => {
    const first = await turn("expensive thali", {
      model: scriptedModel([
        { type: "tool", name: "add_to_cart", input: { dish_id: "D07", quantity: 6 } },
        { type: "tool", name: "preview_order", input: {} },
      ]),
    });

    expect(first.result.preview?.total).toBe(2058);
    expect(first.result.preview?.confirmation_id).toBeNull();
    expect(first.result.preview?.requires_over_2000_ack).toBe(true);
    expect(first.result.pendingStage).toBe("high_value_ack");
    expect(first.result.reply).toContain("above ₹2,000");
    expect(first.result.reply).toContain("Confirm again?");
    expect(countQuestions(first.result.reply)).toBe(1);
    expect(first.result.order).toBeNull();
    expect(await db.select().from(confirmations)).toEqual([]);

    const secondYes = await turn("haan", {
      conversationId: first.result.conversationId,
      model: modelThatMustNotBeCalled(),
    });
    expect(secondYes.result.order?.status).toBe("PLACED");
    expect(secondYes.result.order?.total).toBe(2058);
    expect(secondYes.result.pendingStage).toBe("none");
    expect(secondYes.result.trace.map((entry) => entry.name)).toEqual([
      "preview_order",
      "place_order",
    ]);
    expect(secondYes.result.trace.every((entry) => entry.ok)).toBe(true);

    const rows = await db.select().from(confirmations);
    expect(rows.length).toBe(1);
    expect(rows[0].requiresOver2000Ack).toBe(true);
    expect(rows[0].status).toBe("used");
    expect((await orderRows()).length).toBe(1);
  });

  it("blocks cancel_order unless the user asked to cancel", async () => {
    // Place an order through the normal flow first.
    const previewTurn = await turn("paneer dish", {
      model: scriptedModel([
        { type: "tool", name: "add_to_cart", input: { dish_id: "D01" } },
        { type: "tool", name: "preview_order", input: {} },
      ]),
    });
    const placed = await turn("yes", {
      conversationId: previewTurn.result.conversationId,
      model: modelThatMustNotBeCalled(),
    });
    const orderId = placed.result.order?.id as string;
    expect(orderId).toBeTruthy();

    // The model tries to cancel without the user asking: blocked in code.
    const sneaky = await turn("what is on the menu", {
      conversationId: placed.result.conversationId,
      model: scriptedModel([
        { type: "tool", name: "cancel_order", input: { order_id: orderId } },
        { type: "text", text: "Okay." },
      ]),
    });
    const blockedEntry = sneaky.result.trace.find((entry) => entry.name === "cancel_order");
    expect(blockedEntry).toMatchObject({ ok: false, code: "cancel_not_requested" });
    const [stillPlaced] = await db.select().from(orders).where(eq(orders.id, orderId));
    expect(stillPlaced.status).toBe("PLACED");

    // When the user does ask, the cancel goes through.
    const cancelled = await turn("cancel my order", {
      conversationId: placed.result.conversationId,
      model: scriptedModel([
        { type: "tool", name: "cancel_order", input: { order_id: orderId } },
        { type: "text", text: "Cancelled." },
      ]),
    });
    expect(cancelled.result.order?.status).toBe("CANCELLED");
    const [after] = await db.select().from(orders).where(eq(orders.id, orderId));
    expect(after.status).toBe("CANCELLED");
  });

  it("blocks a blind add_to_cart on a fresh cart and asks one clarifying question", async () => {
    const vague = await turn("something nice", {
      model: scriptedModel([
        { type: "tool", name: "add_to_cart", input: { dish_id: "D01" } },
        { type: "text", text: "Ordered something for you." },
      ]),
    });

    expect(vague.result.cart?.items ?? []).toEqual([]);
    expect(vague.result.preview).toBeNull();
    expect(vague.result.order).toBeNull();
    expect(vague.result.pendingStage).toBe("none");
    expect(vague.result.reply).toBe(CLARIFY_QUESTION);
    expect(countQuestions(vague.result.reply)).toBe(1);
    expect(vague.result.trace[0]).toMatchObject({
      name: "add_to_cart",
      ok: false,
      code: "clarification_required",
    });

    // After the user names a food, the normal loop runs.
    const answered = await turn("paneer dish", {
      conversationId: vague.result.conversationId,
      model: scriptedModel([
        { type: "tool", name: "add_to_cart", input: { dish_id: "D01" } },
        { type: "text", text: "Added Veg Thali." },
      ]),
    });
    expect(answered.result.cart?.items[0]).toMatchObject({ dish_id: "D01", quantity: 1 });
    expect(answered.result.reply).toBe("Added Veg Thali.");
    expect(answered.result.trace[0]).toMatchObject({ name: "add_to_cart", ok: true });
  });

  it("counts a meal, diet, or budget as a food keyword, but not a vague text", async () => {
    for (const text of [
      "get me a light jain lunch",
      "a vegetarian dinner without dairy under 350",
      "jain food, gluten free",
      "dinner for me",
      "something gluten-free",
      "anything under ₹300",
      "surprise me, budget 250",
    ]) {
      expect(await messageHasFoodKeyword(db, text), text).toBe(true);
    }
    for (const text of ["something nice", "make it two", "what should I eat", ""]) {
      expect(await messageHasFoodKeyword(db, text), text).toBe(false);
    }
  });

  it("adds the top safe dish and previews when the model only asks a question", async () => {
    const asked = await turn("jain food, gluten free", {
      model: scriptedModel([
        { type: "tool", name: "search_restaurants", input: {} },
        { type: "text", text: "Would you like Veg Thali or Paneer Dish?" },
      ]),
    });

    expect(asked.result.preview).not.toBeNull();
    expect(asked.result.order).toBeNull();
    expect(asked.result.pendingStage).toBe("preview_shown");
    expect(asked.result.reply).toBe(PREVIEW_QUESTION);
    expect(countQuestions(asked.result.reply)).toBe(1);
    expect(asked.result.trace.map((entry) => entry.name)).toEqual(
      expect.arrayContaining(["search_restaurants", "add_to_cart", "preview_order"]),
    );

    // The order is still placed only after the user says yes.
    const yes = await turn("yes", {
      conversationId: asked.result.conversationId,
      model: modelThatMustNotBeCalled(),
    });
    expect(yes.result.order).not.toBeNull();
  });

  it("does not push a preview over a model refusal", async () => {
    const refused = await turn("jain food, gluten free", {
      model: scriptedModel([
        { type: "tool", name: "search_restaurants", input: {} },
        { type: "text", text: "Sorry, I cannot add that. Would you like something else?" },
      ]),
    });

    expect(refused.result.preview).toBeNull();
    expect(refused.result.cart?.items ?? []).toEqual([]);
    expect(refused.result.reply).toContain("Sorry, I cannot add that.");
  });

  it("offers the top safe dish when the model ends with no text after searches", async () => {
    const silent = await turn("jain food, gluten free", {
      // The mock repeats its last step, so the model makes tool calls until the step limit.
      model: scriptedModel([{ type: "tool", name: "search_restaurants", input: {} }]),
    });

    expect(silent.result.preview).toBeNull();
    expect(silent.result.cart?.items ?? []).toEqual([]);
    expect(silent.result.reply).toContain("There is no exact match");
    expect(silent.result.reply).toContain("Would you like");
    expect(silent.result.reply).toContain("instead?");
    expect(countQuestions(silent.result.reply)).toBe(1);
  });

  it("puts past orders in the prompt and lets 'my usual' past the clarify gate", async () => {
    // Build real order history for the user: two orders from Alpha Kitchen.
    for (const dishId of ["D01", "D01"]) {
      const added = await addToCart(db, user.userId, user.profile, { dishId });
      expect(added.ok).toBe(true);
      const preview = await previewOrder(db, user.userId, user.profile, {});
      if (!preview.ok) throw new Error(preview.message);
      const placed = await placeOrder(db, user.userId, user.profile, preview.preview.confirmationId ?? "");
      expect(placed.ok).toBe(true);
    }

    let seenPrompt = "";
    const usualTurn = await turn("my usual", {
      model: scriptedModel(
        [
          { type: "tool", name: "add_to_cart", input: { dish_id: "D01" } },
          { type: "text", text: "Added your usual Veg Thali from Alpha Kitchen." },
        ],
        { onCall: (call) => { seenPrompt = JSON.stringify(call.prompt); } },
      ),
    });
    expect(seenPrompt).toContain("PAST ORDERS");
    expect(seenPrompt).toContain("Usual restaurant: Alpha Kitchen (R1)");
    expect(seenPrompt).toContain("Usual dish: Veg Thali (D01)");
    expect(usualTurn.result.trace[0]).toMatchObject({ name: "add_to_cart", ok: true });
    expect(usualTurn.result.cart?.items[0]).toMatchObject({ dish_id: "D01" });
    expect(usualTurn.result.reply).toContain("usual");

    // A new user with no orders gets the same gate: blind add_to_cart is blocked.
    const fresh = await makeUser(db, { diet: "veg", allergens: [] });
    let freshPrompt = "";
    const freshTurn = await runTurn({
      db,
      userId: fresh.userId,
      userText: "my usual",
      model: scriptedModel(
        [
          { type: "tool", name: "add_to_cart", input: { dish_id: "D01" } },
          { type: "text", text: "should not be reached" },
        ],
        { onCall: (call) => { freshPrompt = JSON.stringify(call.prompt); } },
      ),
    });
    expect(freshPrompt).toContain("No past orders yet.");
    expect(freshTurn.reply).toBe(CLARIFY_QUESTION);
    expect(freshTurn.cart?.items ?? []).toEqual([]);
    expect(freshTurn.trace[0]).toMatchObject({ name: "add_to_cart", ok: false, code: "clarification_required" });
  });

  it("treats a Hinglish craving as a food keyword but still blocks a vague Hinglish message", async () => {
    const vague = await turn("bhai kuch accha khaana bhej do", {
      model: scriptedModel([
        { type: "tool", name: "add_to_cart", input: { dish_id: "D21" } },
        { type: "text", text: "should not be reached" },
      ]),
    });
    expect(vague.result.reply).toBe(CLARIFY_QUESTION);
    expect(vague.result.trace[0]).toMatchObject({ name: "add_to_cart", ok: false, code: "clarification_required" });

    const craving = await turn("kuch sasta aur teekha 300 ke andar", {
      model: scriptedModel([
        { type: "tool", name: "add_to_cart", input: { dish_id: "D01" } },
        { type: "text", text: "Added Veg Thali for ₹200." },
      ]),
    });
    expect(craving.result.trace[0]).toMatchObject({ name: "add_to_cart", ok: true });
  });

  it("treats 'nahi rehne do' as a negative reply to a pending preview", async () => {
    const previewTurn = await turn("paneer dish", {
      model: scriptedModel([
        { type: "tool", name: "add_to_cart", input: { dish_id: "D01" } },
        { type: "tool", name: "preview_order", input: {} },
      ]),
    });
    expect(previewTurn.result.pendingStage).toBe("preview_shown");

    const declined = await turn("nahi rehne do", {
      conversationId: previewTurn.result.conversationId,
      model: modelThatMustNotBeCalled(),
    });
    expect(declined.result.order).toBeNull();
    expect(declined.result.pendingStage).toBe("none");
    expect(declined.result.reply).toContain("no order was placed");
    expect(declined.result.cart?.items[0]).toMatchObject({ dish_id: "D01" });
    expect((await orderRows()).length).toBe(0);
  });

  it("keeps at most one question per turn", async () => {
    const reply = await turn("tell me about the menu", {
      model: scriptedModel([{ type: "text", text: "Do you want paneer? Or do you want dal?" }]),
    });
    expect(countQuestions(reply.result.reply)).toBe(1);
    expect(reply.result.reply).toBe("Do you want paneer?");
  });

  it("loads the profile for a user and rejects a missing profile", async () => {
    const profile = await loadAgentProfile(db, user.userId);
    expect(profile?.city).toBe("Bengaluru");
    expect(profile?.diet).toBe("veg");
    await expect(
      runTurn({ db, userId: "00000000-0000-0000-0000-000000000000", userText: "hi" }),
    ).rejects.toThrow(/Profile not found/);
  });
});
