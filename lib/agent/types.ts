export type PendingStage = "none" | "preview_shown" | "high_value_ack";

export type CartPayload = {
  cart_id: string | null;
  restaurant: {
    id: string;
    name: string;
    city: string;
    cuisine: string;
    is_open: boolean;
    eta_minutes: number | null;
  } | null;
  items: Array<{
    dish_id: string;
    name: string;
    quantity: number;
    unit_price: number;
    line_total: number;
    veg_type: string;
    jain_friendly: boolean;
    spice_level: number;
    allergens: string[];
    prep_minutes: number;
    eta_minutes: number;
  }>;
  item_count: number;
  subtotal: number;
  total: number;
  budget: { default_budget: number; within_budget: boolean; warning: string | null };
  blockers: string[];
  requires_over_2000_ack: boolean;
  eligible_for_preview: boolean;
};

export type PreviewLineItem = {
  dish_id: string;
  name: string;
  quantity: number;
  unit_price: number;
  line_total: number;
};

export type ChatPreview = {
  confirmation_id: string | null;
  expires_at: string | null;
  restaurant: { id: string; name: string; city: string; cuisine: string };
  items: PreviewLineItem[];
  total: number;
  eta_minutes: number;
  address: { line: string; city: string; lat: number; lng: number };
  requires_over_2000_ack: boolean;
  blockers: string[];
};

export type ChatOrder = {
  id: string;
  restaurant_id?: string;
  restaurant_name: string;
  status: string;
  items: PreviewLineItem[];
  total: number;
  eta_minutes: number;
  placed_at?: string;
  eta_at?: string;
  can_cancel?: boolean;
  events?: Array<{ status: string; at: string }>;
  cancelled_at?: string | null;
  cancel_reason?: string | null;
  address?: { line: string; city: string; lat: number; lng: number };
};

export type ToolTraceEntry = {
  name: string;
  ok: boolean;
  summary: string;
  code?: string;
  args?: Record<string, unknown>;
};

export type StoredMessage = {
  id: string;
  role: "user" | "assistant";
  text: string;
  toolTrace: ToolTraceEntry[];
  preview: ChatPreview | null;
  order: ChatOrder | null;
  createdAt: string;
};

export type ChatState = {
  conversationId: string | null;
  messages: StoredMessage[];
};

export type TurnUsage = {
  inputTokens: number;
  outputTokens: number;
};

export type TurnResult = {
  conversationId: string;
  reply: string;
  trace: ToolTraceEntry[];
  cart: CartPayload | null;
  preview: ChatPreview | null;
  order: ChatOrder | null;
  pendingStage: PendingStage;
  orderId: string | null;
  usage: TurnUsage;
};

export type AgentEvent =
  | { type: "conversation"; conversationId: string }
  | { type: "text"; delta: string }
  | { type: "tool"; entry: ToolTraceEntry }
  | { type: "cart"; cart: CartPayload | null }
  | { type: "preview"; preview: ChatPreview }
  | { type: "order"; order: ChatOrder }
  | { type: "done"; result: TurnResult }
  | { type: "error"; message: string };
