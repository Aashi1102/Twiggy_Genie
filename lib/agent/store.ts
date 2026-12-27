import { and, desc, eq } from "drizzle-orm";
import type { CommerceProfile } from "../commerce/types";
import type { Db } from "../db/client";
import { conversations, messages, profiles } from "../db/schema";
import { isUuid } from "../commerce/db-util";
import type {
  CartPayload,
  ChatOrder,
  ChatPreview,
  ChatState,
  PendingStage,
  StoredMessage,
  ToolTraceEntry,
} from "./types";

export type ConversationRow = typeof conversations.$inferSelect;
export type MessageRow = typeof messages.$inferSelect;

export async function loadAgentProfile(db: Db, userId: string): Promise<CommerceProfile | null> {
  const rows = await db
    .select({
      name: profiles.name,
      addressLine: profiles.addressLine,
      city: profiles.city,
      lat: profiles.lat,
      lng: profiles.lng,
      diet: profiles.diet,
      allergens: profiles.allergens,
      defaultBudget: profiles.defaultBudget,
    })
    .from(profiles)
    .where(eq(profiles.userId, userId))
    .limit(1);
  return rows[0] ?? null;
}

/** Owned conversation by id, else a fresh conversation for this user. */
export async function getOrCreateConversation(
  db: Db,
  userId: string,
  conversationId?: string | null,
): Promise<ConversationRow> {
  if (conversationId && isUuid(conversationId)) {
    const rows = await db
      .select()
      .from(conversations)
      .where(and(eq(conversations.id, conversationId), eq(conversations.userId, userId)))
      .limit(1);
    if (rows[0]) return rows[0];
  }
  const [created] = await db.insert(conversations).values({ userId }).returning();
  return created;
}

export async function loadLatestConversation(
  db: Db,
  userId: string,
): Promise<ConversationRow | null> {
  const rows = await db
    .select()
    .from(conversations)
    .where(eq(conversations.userId, userId))
    .orderBy(desc(conversations.createdAt))
    .limit(1);
  return rows[0] ?? null;
}

/** Last N messages in ascending order (oldest first) for the model prompt. */
export async function loadHistoryRows(
  db: Db,
  conversationId: string,
  limit = 20,
): Promise<MessageRow[]> {
  const rows = await db
    .select()
    .from(messages)
    .where(eq(messages.conversationId, conversationId))
    .orderBy(desc(messages.createdAt))
    .limit(limit);
  return rows.reverse();
}

export async function saveMessage(
  db: Db,
  conversationId: string,
  role: "user" | "assistant",
  content: Record<string, unknown>,
  toolTrace: ToolTraceEntry[] | null = null,
): Promise<void> {
  await db.insert(messages).values({ conversationId, role, content, toolTrace });
}

export async function updatePendingState(
  db: Db,
  conversationId: string,
  pending: { stage: PendingStage; confirmationId: string | null; until: Date | null },
): Promise<void> {
  await db
    .update(conversations)
    .set({
      pendingStage: pending.stage,
      pendingConfirmationId: pending.stage === "preview_shown" ? pending.confirmationId : null,
      pendingUntil: pending.until,
      updatedAt: new Date(),
    })
    .where(eq(conversations.id, conversationId));
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function toStoredMessage(row: MessageRow): StoredMessage {
  const content = asRecord(row.content);
  const trace = Array.isArray(row.toolTrace) ? (row.toolTrace as ToolTraceEntry[]) : [];
  return {
    id: row.id,
    role: row.role === "assistant" ? "assistant" : "user",
    text: typeof content.text === "string" ? content.text : "",
    toolTrace: trace,
    preview: (content.preview as ChatPreview | null | undefined) ?? null,
    order: (content.order as ChatOrder | null | undefined) ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

export function storedCart(content: Record<string, unknown>): CartPayload | null {
  return (content.cart as CartPayload | null | undefined) ?? null;
}

/** Latest conversation and its messages for the chat page. */
export async function loadChatState(db: Db, userId: string): Promise<ChatState> {
  const conversation = await loadLatestConversation(db, userId);
  if (!conversation) return { conversationId: null, messages: [] };
  const rows = await loadHistoryRows(db, conversation.id, 60);
  return {
    conversationId: conversation.id,
    messages: rows.filter((row) => row.role === "user" || row.role === "assistant").map(toStoredMessage),
  };
}
