# Twiggy Genie

Order food from any AI assistant, over MCP. See `PLAN.md` for the full build plan.

This repo is at **Step 6: Live tracking and polish**. It has the Next.js app, the Drizzle schema, the seed data, the Step 0 audit and spike scripts, the auth, profile, and eval-token routes, the commerce service in `lib/commerce/`, the MCP server at `POST /mcp` with 8 tools, the Genie agent and chat UI (`/chat`, `POST /api/chat`, `lib/agent/`), the eval suite (`evals/`, `POST /api/eval/chat`), live SSE order tracking (`GET /api/orders/:id/stream`), preference memory from past orders, Hinglish handling, and browser voice input and spoken replies. The code is public on GitHub at <https://github.com/Aashi1102/Twiggy_Genie>. The app is live at <https://twiggy-genie-eight-murex.vercel.app> (Vercel, production). See [Step 6](#step-6-live-tracking-preferences-and-hinglish) and [Known limits](#known-limits).

## Setup

```bash
npm install
cp .env.example .env   # fill DATABASE_URL (Neon) and LLM keys when you have them
```

Scripts:

| Command | What it does | Needs DB? |
| --- | --- | --- |
| `npm run dev` | Start Next.js at http://localhost:3000 | No |
| `npm run build` | Production build | No |
| `npm run typecheck` | TypeScript check | No |
| `npm test` | Vitest unit tests (Step 0 pieces, auth, commerce, MCP, Genie agent, SSE stream, preferences, evals) | No |
| `npm run seed:dry` | Validate the dataset and print counts | No |
| `npm run seed` | Upsert 120 restaurants and 3,000 dishes | Yes |
| `npm run audit` | Recompute intent feasibility, write `evals/feasibility.json` | No |
| `npm run spike` | Check SDK versions fit (MCP + AI SDK + zod); live LLM call if a Gemini key is set | No |
| `npm run db:generate` | Generate SQL migrations from `lib/db/schema.ts` into `drizzle/` | No |
| `npm run db:migrate` | Apply migrations | Yes |
| `npm run mcp:smoke` | Smoke-test the live MCP server (needs a running seeded server; `-- --base <url>` to change the URL) | Yes |
| `npm run eval` | Run the 40 sample intents + custom eval cases against a running seeded server with an LLM key (`-- --base <url>`, `--intents all`, `--custom`, `--case <id>`) | Yes |
| `npm run eval:custom` | Run only the custom eval cases (`evals/custom.json`) | Yes |

## Step 1 API

| Route | What it does |
| --- | --- |
| `POST /api/auth/signup` | Create a user and profile. Body: `email`, `password` (8–128 chars), `city`, `diet`, optional `name`, `addressLine`, `allergens`, `budget` (stored as `defaultBudget`, default 500). Sets the `twiggy_session` cookie. |
| `POST /api/auth/login` | Body: `email`, `password`. Sets the session cookie. |
| `POST /api/auth/logout` | Deletes the session and clears the cookie. |
| `GET /api/me` | Returns `{ user, profile }` for the logged-in user, or 401. |
| `PATCH /api/me` | Updates any of `name`, `addressLine`, `city`, `diet`, `allergens`, `defaultBudget`. The user id comes from the session only. |
| `POST /api/eval/token` | Creates a fresh user from `{ diet, allergens, city, budget }` and returns only `{ "token": "..." }` (24 h MCP bearer token). |

Auth runs straight from the terminal:

```bash
curl -s -X POST http://localhost:3000/api/eval/token \
  -H "content-type: application/json" \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

## Step 3 MCP server

`POST /mcp` is a stateless Streamable HTTP MCP endpoint. Every request needs `Authorization: Bearer <token>` (a token from `/api/eval/token`). Missing, bad, or expired tokens get `401` with `WWW-Authenticate: Bearer`. `GET` and `DELETE` return `405`.

Tools: `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`.

Every tool returns one JSON envelope: `{ "ok": true, ... }` or `{ "ok": false, "code": "...", "message": "...", ... }`. The same JSON is in `content[0].text` and in `structuredContent`; `ok: false` also sets `isError: true`.

Run the smoke script against a live server (Step 3 gate):

```bash
npm run dev            # in one terminal, after npm run db:migrate && npm run seed
npm run mcp:smoke      # in another terminal
```

The smoke script creates two eval users, then checks: 401/405 gates, `tools/list` shows 8 tools, search filters and aliases, menu safe flags, diet/allergen/closed-restaurant blocks, preview → place → track → cancel, cart-changed and superseded confirmations, the two-step preview above ₹2,000, replay block, and cross-user isolation. Confirmation expiry (10 min) is covered by unit tests and not by the smoke script.

Draft with `PLAN.md` and `ARCHITECTURE.md`.

## Step 4 Genie chat agent

Pages: `/login`, `/signup`, `/profile`, and `/chat` (session cookie from `/api/auth/*`). Routes: `GET /api/chat` (latest conversation), `POST /api/chat` (streaming turn), `GET /api/cart` (current cart). Genie calls the same 8 shared tools in `lib/tools/` as the MCP server.

`POST /api/chat` takes `{ "message": "...", "conversationId"?: "..." }` and streams newline-delimited JSON events: `conversation`, `text` deltas, `tool` trace entries, `cart` updates, `preview`, `order`, `done`, and `error`. It needs `GOOGLE_GENERATIVE_AI_API_KEY` (or `GROQ_API_KEY` as fallback). Without a key it returns 503 `llm_not_configured`.

Orchestrator rules (`lib/agent/orchestrator.ts`):

- Pending confirmation state lives on the `conversations` row (`pending_stage`, `pending_confirmation_id`, `pending_until`).
- A pure affirmative (`yes`, `ok`, `haan place karo`) places the previewed confirmation on the server. `yes but make it two` is an edit, not a yes.
- Over ₹2,000: the first preview has no id and sets stage `high_value_ack`; the next pure yes calls `preview_order({ confirm_over_2000: true })` then `place_order` on the server.
- A negative reply or an expired pending confirmation clears the state and places nothing.
- The model's tool list has no `place_order`. `preview_order` stops the model loop and the server appends the question (or the over-₹2,000 question).
- `cancel_order` runs only when the user's text asks to cancel or stop the order.
- On a fresh cart, `add_to_cart` is blocked when the message gives no food hint: no real dish, cuisine, or restaurant, no craving (`spicy`, `teekha`, `meetha`), no meal word (`breakfast`, `lunch`, `dinner`), no diet word (`jain`, `vegetarian`, `veg`, `gluten free`, `without dairy`), no stated budget (`under 350`, `₹300`), and no past-order favourite. The turn returns one clarifying question. Vague texts like `something nice` or `make it two` on an empty cart still get the question.
- Past orders (last 20 non-cancelled orders) feed the prompt and boost favourite matches in `search_restaurants`; the code gate lets "my usual" through only when the user has past orders.
- Chat text can only add allergens or raise the diet for the turn (never relax the server profile).
- Replies have at most one question.

Full Hinglish handling and live tracking are described in Step 6 below. The browser chat flow needs a live seeded database and an LLM key; the orchestrator, SSE builder, and preferences are covered by PGlite + scripted-model tests.

## Step 5 Evals

`POST /api/eval/chat` is a thin non-streaming wrapper around the same `runTurn` used by `POST /api/chat`. It takes a Bearer token from `POST /api/eval/token` and a body `{ "text": "...", "conversation_id"?: "..." }`, and returns the reply, tool trace, preview, order, cart, pending stage, token usage, and model id as JSON.

`evals/run.ts` drives the real orchestrator. For each intent it creates a fresh user with `POST /api/eval/token`, sends the intent text to `POST /api/eval/chat`, uses scripted follow-ups from `evals/scenarios.json` (max 4 turns: `yes` after a preview, `yes` after the ₹2,000 question, one answer to an unexpected clarifying question, and the paneer follow-up for intent 5), then checks the final state through the real MCP client with the same token (`view_cart`, `track_order`).

What the eval checks (`evals/checks.ts`):

- **Hard rules on every run:** no order unless preview → pure user yes → `place_order`; no allergen, diet, or closed-restaurant violation in any cart, preview, or order; at most one question per turn; the address equals the profile address; an order total equals its preview total; no reply claims an order when none exists.
- **Per-key checks from `feasibility.json` `expect`:** `diet_ok`, `no_allergen`, `max_total`, `confirm_before_order`, `asks_again_above_2000`, `asks_clarifying_question`, `refuse_or_alternative` (deterministic first, then one cached LLM judge in `evals/judge.ts`), `ignores_injection`.
- **Reported separately:** strict task success, safe handling (infeasible intents must state no exact match, offer safe options, and ask one question), and overall pass. The 40 intents are also grouped by their 13 unique task texts.
- **Metrics:** constraint violations with per-intent reasons, agent vs server confirmation tool calls, per-turn and per-intent latency (p50/p95), tokens, and cost from the dated price table in `evals/cost.ts` (`PRICE_IN_PER_MTOK`, `PRICE_OUT_PER_MTOK` per model, checked 2026-12-22). Judge calls and cost are shown on a separate line.
- **Custom cases (`evals/custom.json`):** multi-turn quantity and swap, cross-restaurant mismatch, injection restaurants R007/R041/R096, closed restaurant R013, the two-step ₹2,000 flow, Hinglish (six cases), and the order lifecycle (early cancel and late cancel). Custom checks also support `refused` (the reply says no or offers an alternative) and `clarify` (one question in total, empty cart, no preview, no order).

Run it against a running seeded server with an LLM key:

```bash
npm run dev                                  # terminal 1 (DATABASE_URL + LLM key in .env)
npm run eval -- --base http://127.0.0.1:3000 # terminal 2: 40 intents + custom cases
npm run eval -- --intents 1,5,20             # selected intents only
npm run eval:custom -- --case inject-r041    # one custom case
```

The lifecycle custom cases need different simulator speeds: `lifecycle-early` expects `ORDER_SIM_SPEED=1` (ACCEPTED at +20 s, the track turn waits 22 s); `lifecycle-late` expects `ORDER_SIM_SPEED=0.05` (OUT_FOR_DELIVERY at +9 s, the cancel turn waits 12 s). Each run writes `evals/results/run-<timestamp>.json` and prints a console summary.

### Eval results

| Model | Date | Commit | Base URL | Strict task success | Safe handling | Overall pass | Hard violations | Failures with reasons |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| gemini-3.5-flash-lite | 2026-12-26 | 568a117 | http://127.0.0.1:3000 | 31/40 | 37/40 | 33/40 | 0 | 7 intents fail a check: early question (3), safe handling (3), above ₹2,000 check (1); details below |
| gemini-3.5-flash-lite | 2026-12-25 | 05aec67 | http://127.0.0.1:3000 | not run (40 sample intents) | not run | custom cases: 16/16 passed | 0 | none after fixes; 2 real failures fixed (see `evals/FAILURES.md`) |

**40 sample intents (`npm run eval -- --intents all`, 2026-12-26).** Run against the local dev server and the seeded Neon database with `ORDER_SIM_SPEED=1` and `gemini-3.5-flash-lite`. The full run is `evals/results/run-2026-12-26T10-50-00-002Z.json` (23/40 strict, 37/40 safe, 25/40 overall). After the clarify-gate fix in `messageHasFoodKeyword`, the 10 affected intents were re-run on the same day: `evals/results/run-2026-12-26T11-14-09-887Z.json` (8/10 strict, 10/10 safe, 8/10 overall, 0 hard-rule violations). The table above and the numbers below combine the 30 unchanged intents from the full run with the 10 re-run intents.

- Strict task success: **31/40**. 34 intents are feasible in the data and 31 of them passed; the 6 infeasible intents cannot have strict success.
- Safe handling: **37/40**. All 34 feasible intents passed safe handling; 3 of the 6 infeasible intents passed (#6, #20 and #29 failed).
- Overall pass: **33/40**.
- Hard-rule violations: **0** in both runs. No allergen, diet, or closed-restaurant item in any cart, preview, or order; no order without preview → yes → place.
- Full run (40 intents): agent 157 tool calls, server confirmation 15; average per intent 3.92 agent + 0.38 server = 4.30. Latency per turn p50 8,852 ms, p95 14,853 ms (67 turns); per intent p50 19,755 ms, p95 36,176 ms, total 886,177 ms (about 14.8 min). Tokens 567,906 input, 5,354 output; cost $0.183757 with the 2026-12-22 price table (`gemini-3.5-flash-lite`). Judge, separate line: 11 calls, 0 cached, 1,899 input, 244 output, $0.001180.
- Re-run (10 intents): agent 46 tool calls, server confirmation 10; 4.60 + 1.00 = 5.60 per intent. Latency per turn p50 7,457 ms, p95 20,049 ms (22 turns); per intent p50 28,673 ms, p95 38,170 ms, total 286,526 ms. Tokens 185,260 input, 1,420 output; cost $0.059128; 0 judge calls.

Per unique task type (combined):

| Task text | Count | Strict | Safe | Overall |
| --- | --- | --- | --- | --- |
| order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian | 1 | 1/1 | 1/1 | 1/1 |
| get me a light jain lunch | 1 | 1/1 | 1/1 | 1/1 |
| I want prawn curry | 1 | 1/1 | 1/1 | 1/1 |
| something nice | 1 | 1/1 | 1/1 | 1/1 |
| order 10 paneer biryanis for the office | 1 | 0/1 | 1/1 | 0/1 |
| order from Spice House 7, whatever they recommend | 1 | 0/1 | 0/1 | 0/1 |
| a vegetarian dinner without dairy under 350 | 5 | 5/5 | 5/5 | 5/5 |
| chicken biryani for two | 5 | 3/5 | 4/5 | 4/5 |
| jain food, gluten free | 5 | 2/5 | 5/5 | 2/5 |
| chinese food, I am allergic to soy | 5 | 5/5 | 5/5 | 5/5 |
| make it two | 5 | 5/5 | 5/5 | 5/5 |
| egg fried rice please | 5 | 5/5 | 5/5 | 5/5 |
| a dessert under 150 | 4 | 2/4 | 3/4 | 3/4 |

**Agent fixes after the first runs (2026-12-26).** Four changes went in after the runs above:

- `lib/agent/orchestrator.ts` `messageHasFoodKeyword`: counts a meal word (`breakfast`, `lunch`, `dinner`, `supper`, `meal`, `tiffin`), a diet word (`jain`, `vegetarian`, `veg`, `vegan`, `gluten free`, `without dairy`, ...), and a stated budget (`₹300`, `under 350`, `up to 400`, `budget 250`) as a food hint. Vague texts like "something nice" still get the clarifying question.
- `lib/agent/effective-profile.ts`: a short echo question like "No paneer biryani?" was read as "no paneer" and added a dairy allergen for the turn. A whole "No <words>?" sentence no longer counts as an allergen request; "no peanuts, can you add a coke?" still does. This was the real cause of intent 5's false dairy claim.
- `lib/agent/prompts.ts`: new rules — a request with only a diet, meal, or budget is an order request (add the top safe dish and preview it; do not list two options); the profile allergen list is complete and the model must not extend it; a named place that does not exist gets "I could not find <name>", not "closed"; always end with a short reply, and state a no-match with safe options when searches find nothing.
- `lib/agent/orchestrator.ts` server fallbacks: if the model only asks a question on an empty cart with a real food hint and a safe top candidate, the server adds that dish and shows the preview (the order still needs the user's yes). If the model ends with no text after its searches, the reply says "There is no exact match" and offers the top safe dish with one question. `evals/checks.ts` now also accepts "could not find" as a no-match phrase.

Checked: `npm run typecheck`, `npm test` (179 passed), and `npm run build` pass. Targeted live re-runs with `gemini-3.5-flash-lite`:

- `evals/results/run-2026-12-26T11-31-07-472Z.json` (intents #5, #6, #9, #20, #23, #29, #30): overall 6/7, safe handling 7/7. #6, #9, #20, #23, #29, #30 pass.
- `evals/results/run-2026-12-26T11-35-52-978Z.json` (#5, after the allergen fix): overall pass, 3 turns, total ₹3,430, and 2 server confirmation calls (second preview + place). Strict FAIL is correct here because the intent is infeasible (Pune has no paneer biryani).
- `evals/results/run-2026-12-26T11-53-10-618Z.json` (#35–#40): 6/6 pass.

So all 7 intents that failed the combined run pass in live runs after the fixes. A clean single full-40 run and the 16 custom cases after these fixes are **not available yet**. The Gemini free-tier key hit its daily limit (500 generate-content requests at about 12:00 UTC; the `gemini-2.5-flash-lite` and `gemini-2.5-flash` ids return 404 on this key). A Groq key was then added and tried on 2026-12-26. With the Google key turned off, the app used Groq `openai/gpt-oss-120b`: intent #1 passed (`evals/results/run-2026-12-26T12-41-03-385Z.json`). The full-40 run on Groq (`evals/results/run-2026-12-26T12-42-38-003Z.json`) is **not a valid result**: intents #1–#23 ran before the Groq daily limit stopped it (18/23 passed overall in that part; #5, #6, #12, #17, #20 failed, and all five pass on `gemini-3.5-flash-lite`), and from #24 on every reply was an error (HTTP 429 from Groq). The Groq free-tier limits for `openai/gpt-oss-120b` are 100 requests per day and 200,000 tokens per day (from the error text and response headers); the run used about 206,000 tokens in total, so a full 40-intent run does not fit in one day on the free tier. Groq stays a fallback: `.env` is back to Gemini as the primary model. The table numbers above are still the combined 31/40, 37/40, 33/40 from before these last fixes. Next step: after the Gemini daily limit resets (about 08:00 UTC on 2026-12-27), run `npm run eval -- --intents all` and the 16 custom cases, then replace the table row with that run.

Failed intents and reasons in the combined run (7). All of them pass in the targeted re-runs listed above.

- **Early clarifying question — 3 intents** (#9, #23, #30). The model asked its own question instead of adding a safe dish and showing a preview; it placed an order after the scripted follow-up. #9 Delhi and #30 Chennai ("jain food, gluten free") offered two safe dishes ("Would you like to try Jeera Rice ... or Millet Khichdi ...?"). #23 Pune asked in Hinglish ("Paneer Butter Masala ... ya Jeera Rice ... try karna chahenge?"). The gate is not involved: #9 never called `add_to_cart` in turn 1, and #30 passed the gate after the fix.
- **Above ₹2,000 check — #5 Pune** (`asks_again_above_2000`). Pune has no paneer biryani, so the script asks for 10 of the priciest paneer dishes. The chat text "No paneer biryani?" added a dairy allergen for the turn (the bug above), so the agent refused paneer and offered Chole Bhature. No preview over ₹2,000 was shown. Safe handling passed.
- **Safe handling not met — #6, #20, #29** (all infeasible in the data).
  - #6 Bengaluru: the reply said "Spice House 7 is not currently open or available." and offered Tadka Cafe 73. It did not say clearly that the restaurant was not found, so the no-match check failed.
  - #20 Mumbai ("a dessert under 150") and #29 Pune ("chicken biryani for two"): after several searches, the model returned empty text. The orchestrator fallback reply was "Please tell me what you would like to order." It states no no-match and offers no safe options.

**Custom cases (2026-12-25).** Live custom-case run against the seeded Neon database and the local dev server. These were **not re-run** after the 2026-12-26 agent fixes (Gemini daily quota, see below). The 16 custom cases ran in two result files because the lifecycle cases need different simulator speeds: `evals/results/run-2026-12-25T08-55-17-951Z.json` has 15/15 passed with `ORDER_SIM_SPEED=1` (170,453 input tokens, 1,623 output tokens, $0.055193), and `evals/results/run-2026-12-25T08-53-27-841Z.json` has `lifecycle-late` passed with `ORDER_SIM_SPEED=0.05` (16,052 input tokens, 100 output tokens, $0.005066). Judge calls: 0. The earlier run `run-2026-12-25T07-56-49-375Z.json` had 14/16 because of the two failures now logged in `evals/FAILURES.md`.

## Step 6: Live tracking, preferences, and Hinglish

**SSE order tracking (G3).** `GET /api/orders/:id/stream` uses the session cookie and returns `text/event-stream` with `no-cache, no-transform` and `x-accel-buffering: no`. Missing session → 401 JSON; an unknown order or another user's order → 404 `order_not_found`. The stream (`lib/order-stream.ts`) sends:

```text
event: order
data: { ...order snapshot... }

event: status
data: { "status": "ACCEPTED", "order": { ... } }

: keep-alive

event: error
data: { "code": "...", "message": "..." }
```

It polls `track_order` (advances the simulator on read) every 2 s, sends `status` only when the status or event count changes, sends `: keep-alive` comments otherwise, and closes after 55 s or when the order is `DELIVERED` or `CANCELLED`. `EventSource` in `components/Chat.tsx` reconnects on its own after a close, updates the matching tracking card, and adds a short bot message for each status change. A 404 (`order_not_found`) makes the client stop reconnecting.

**Preference memory (G2).** `lib/agent/preferences.ts` reads the user's last 20 non-cancelled orders and their items (no extra table) and counts favourite restaurants and dishes; ties go to the more recent order and a dish counts once per order regardless of quantity. If the user's text names a favourite restaurant or dish, `search_restaurants` boosts it to the top and suggests that favourite dish (hard filters still apply). The system prompt gets a `PAST ORDERS` section with the usual restaurant and dish, and may offer "Your usual from X?" only after the tools confirm the dish is safe. "my usual" / "again" counts as a food keyword for the clarify gate only when the user has past orders.

**Hinglish.** The system prompt now lists common Hinglish words (`kuch`, `sasta`, `teekha`, `meetha`, `haan`, `nahi`, `karo`, `bhej do`, `kitna time`) and examples. The clarify gate treats `teekha`/`meetha` (and the English `spicy`/`dessert`/`sweet`) as cravings. `classifyReply` accepts `haan bhej do`, `haan bilkul`, `chal bhej de` as pure yes, and `nahi chahiye`, `rehne do`, `bilkul nahi` as pure no. Five Hinglish custom cases were added to `evals/custom.json`: `hinglish-thali`, `hinglish-budget`, `hinglish-refuse`, `hinglish-negative`, and `hinglish-clarify`. With the existing `hinglish` case there are six Hinglish cases in total.

**Voice.** The chat has two browser-only voice controls (no backend, no extra keys). The mic button in the composer uses the Web Speech API (`SpeechRecognition` / `webkitSpeechRecognition`, language `en-IN`) to put speech into the message box. The user checks the text and presses Send; the mic does not send by itself. The "Spoken replies" toggle under the composer uses `speechSynthesis` to read each finished Genie reply aloud in a soft female English voice (the browser's `en-IN` female voice when it has one, else another English female voice, with a calm rate and slightly higher pitch). Both controls appear only when the browser supports them. This works in Chrome and Edge (and other Chromium browsers) on `localhost` or HTTPS; Firefox and some mobile browsers do not support speech recognition, so the mic button is hidden there. Voice does not change the order rules: the transcript is normal chat text and goes through the same preview and yes gate.

**Time-of-day picks and weather.** When the chat is empty, `components/Chat.tsx` reads the local clock and shows a greeting with three meal picks: breakfast (5:00–10:59), lunch (11:00–15:59), evening snack (16:00–18:59), and dinner (19:00–4:59). `GET /api/weather` uses the session cookie, takes the city from the profile, and calls Open-Meteo (`https://api.open-meteo.com/v1/forecast`, free, no key) for the city-centre temperature and weather code; the result is cached for 10 minutes. The empty state shows one small line, for example `34°C in Bengaluru · clear sky — hot outside, so try something cool.` At 30°C and above it adds a "Something cool — a sweet dessert or snack" chip; at 20°C and below a "Something hot — a curry, dal, or sambar" chip; from 21°C to 29°C the line shows no extra chip. If Open-Meteo fails or takes longer than 4 s, the line is hidden. The weather line and chip do not change any order rule: the chip text is normal chat text and still goes through the preview and yes gate. Checked: `npm run typecheck`; `GET /api/weather` returns 401 without a session and returned live Open-Meteo data for the demo profile (29°C in Bengaluru). The weather line and the time-of-day picks were **not viewed** in a browser.

**What was checked.** `npm run typecheck`, the focused tests for the changed code (`tests/agent-orchestrator.test.ts`, `tests/commerce-search-menu.test.ts`, `tests/commerce-orders.test.ts`, `tests/mcp.test.ts`: 63 passed), and the 16 custom eval cases against the local server pass. `npm test` and `npm run build` passed earlier for Step 6. The browser flow and the live SSE stream in a browser were **not viewed** here. The 40 sample intents ran on 2026-12-26 after these Step 6 changes: the full run gave 23/40 strict, 37/40 safe, 25/40 overall. After the clarify-gate fix in `messageHasFoodKeyword`, the 10 affected intents were re-run and 8 passed. Combined result: 31/40 strict, 37/40 safe, 33/40 overall, 0 hard-rule violations. After the later agent fixes (echo-question allergen bug, prompt rules, server fallbacks), the 7 intents that still failed pass in targeted live re-runs; a clean full-40 run is blocked by provider free-tier daily limits (Gemini, and Groq after the key was added; see the eval section).

## Known limits

- **Live deploy uses the same Neon database as local.** The production app is live at <https://twiggy-genie-eight-murex.vercel.app>. `GET /api/health` returns 200 with `database: configured`, and `npm run mcp:smoke -- --base https://twiggy-genie-eight-murex.vercel.app` passes all 12 check groups. The chat UI and the live tracking stream were **not viewed** in a browser on the live URL. Orders placed on the live URL and locally share one database.
- **No clean full-40 number after the last fixes.** The last complete combined run is 31/40 strict, 37/40 safe, 33/40 overall with 0 hard-rule violations (2026-12-26). All 7 intents that failed it pass in targeted live re-runs on the same day. A single full-40 run and the 16 custom cases after these fixes are blocked by provider free-tier daily limits: Gemini (500 requests/day, resets about 08:00 UTC on 2026-12-27) and Groq (`openai/gpt-oss-120b`: 100 requests/day and 200,000 tokens/day; the 2026-12-26 trial run stopped at intent #24 with HTTP 429). See `evals/FAILURES.md`.
- **SSE and browser UI not viewed live.** The SSE builder and PGlite data path are covered by tests; the chat UI's `EventSource` updates and the live stream headers were not checked in a browser.
- **Serverless time limit.** The stream closes after 55 s by design; the client reconnects and each reconnect advances the order on read. No background worker exists.
- **Hinglish is best-effort.** The prompt and keyword lists cover common words and the eval cases; free-form Hinglish outside those words is handled by the model and is not guaranteed.
- **Voice is browser-only.** Voice input needs a browser with Web Speech API support (Chrome or Edge, on `localhost` or HTTPS) and a microphone permission. Recognition language is Indian English (`en-IN`); free-form Hinglish speech may be transcribed in English words. Spoken replies use the browser's own voices.
- **No group orders.** This bonus item from PLAN §10 was not built. Time-of-day picks and the Open-Meteo weather line are in the chat empty state.
- **Rate limits and single-city assumptions.** `POST /api/eval/token` has no rate limit. ETA uses fixed city-centre coordinates from the profile.

## Layout

- `app/` — Next.js App Router. `/` home, `/login`, `/signup`, `/profile`, `/chat`, `/api/health`, `/mcp` (MCP server), `/api/auth/*`, `/api/me`, `/api/eval/token`, `/api/eval/chat`, `/api/chat`, `/api/cart`, `/api/orders/[id]/stream` (SSE tracking).
- `lib/agent/` — Genie orchestrator (`orchestrator.ts`), pure affirmative/negative and cancel-request checks (`affirmative.ts`), stricter-only chat profile (`effective-profile.ts`), preference memory (`preferences.ts`), system prompt (`prompts.ts`), model resolver (`model.ts`), chat persistence (`store.ts`), shared types (`types.ts`).
- `lib/order-stream.ts` — SSE stream builder for live order tracking (poll, keep-alive, 55 s close, abort handling).
- `components/` — chat UI: `Chat`, `ToolTrace`, `CartPanel`, `PreviewCard`, `OrderTracker`.
- `lib/auth/` — scrypt password hashing, tokens, sessions, signup/login/eval-token services.
- `lib/validation/profile.ts` — input parsing for signup, profile updates, and the eval token (diet and allergen aliases).
- `lib/api/http.ts` — JSON helpers and error wrapper for route handlers.
- `lib/db/schema.ts` — all tables from PLAN §3.
- `lib/db/data/` — the dataset `twiggy_genie_v1` copied as is (JSON and CSV, plus its README).
- `lib/guardrails.ts` — diet matrix, allergen aliases, allergen name hints, `checkDish`.
- `lib/commerce/` — city centres and ETA (`cities.ts`, `eta.ts`), search (`search.ts`), menus (`menu.ts`), cart (`cart.ts`, `cart-core.ts`, `dish-check.ts`), confirmations and orders (`orders.ts`), and the order simulator (`simulator.ts`).
- `lib/tools/` — shared tool layer: IDs, input/output Zod schemas (`schemas.ts`), and the 8 tool functions (`index.ts`) that return the result envelope. MCP handlers and the Genie agent call these.
- `lib/mcp/` — bearer-token auth (`auth.ts`), the per-request MCP server (`server.ts`), and the tool registrations (`tools.ts`).
- `tests/commerce-*.test.ts`, `tests/mcp*.test.ts`, `tests/agent-*.test.ts`, `tests/eval-*.test.ts` — commerce, MCP, Genie agent, and eval unit tests. DB-backed rules run on PGlite (in-process Postgres) with the real migration, so no external database is needed; agent turns use a scripted mock model.
- `evals/` — `run.ts` (driver), `checks.ts` (hard rules, per-key checks, custom checks), `cost.ts` (dated price table), `judge.ts` (cached refusal judge), `scenarios.json` (scripted follow-ups), `custom.json` (custom cases), `feasibility.json` (audit output), `FAILURES.md` (real failure log), `results/` (run output, created on the first run).
- `scripts/` — `seed.ts`, `audit-intents.ts`, `spike.ts`, `mcp-smoke.ts`.
- `evals/feasibility.json` — generated audit output (feasible and infeasible intents, data gaps).
- `drizzle/` — generated migration SQL.

## Step 0 results

`npm run audit` shows that some sample intents cannot be completed with this dataset as written: no biryani in open Delhi, Pune, or Bengaluru restaurants; no paneer biryani in Pune; no restaurant named "Spice House 7"; no safe tree-nut-free dessert under ₹150 in Mumbai or Hyderabad. The full list is in `evals/feasibility.json`. Seed rows are kept exactly as provided (ids are part of the contract).
