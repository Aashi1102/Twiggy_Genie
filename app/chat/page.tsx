import { redirect } from "next/navigation";
import { Chat } from "../../components/Chat";
import { hasAgentModel } from "../../lib/agent/model";
import { loadChatState } from "../../lib/agent/store";
import type { CartPayload } from "../../lib/agent/types";
import { getAuth } from "../../lib/auth/session";
import { getDb } from "../../lib/db/client";
import { viewCartTool } from "../../lib/tools";

export const dynamic = "force-dynamic";

export default async function ChatPage() {
  const auth = await getAuth();
  if (!auth) redirect("/login");

  const db = getDb();
  const state = await loadChatState(db, auth.user.id);
  const cartRes = await viewCartTool({ db, userId: auth.user.id, profile: auth.profile }, {});
  const cart = cartRes.ok ? ((cartRes as { cart?: CartPayload }).cart ?? null) : null;
  const summary = [
    auth.profile.city,
    auth.profile.diet,
    auth.profile.allergens.length > 0 ? `no ${auth.profile.allergens.join(", ")}` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <Chat
      initial={state}
      initialCart={cart}
      configured={hasAgentModel()}
      user={{ email: auth.user.email }}
      profileSummary={summary}
    />
  );
}
