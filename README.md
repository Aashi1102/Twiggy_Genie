# 🧞 Twiggy Genie

**Order food from any AI assistant, over MCP.**

Twiggy Genie is a Next.js food-ordering app with an MCP server and a built-in chat agent. Both use the same 8 tools, so diet and allergen rules are enforced in one place.

> **Status:** Live at <https://twiggy-genie-eight-murex.vercel.app>. Clean run: **34/40** strict task success, **39/40** safe handling, **39/40** overall.

[Screenshots](#screenshots) · [Features](#features) · [Architecture](#architecture) · [Quick start](#quick-start) · [Demo login](#demo-test-login) · [API](#api-reference) · [Evals](#evaluation) · [Deployment status](#deployment-status) · [AI usage log](#ai-usage-log) · [Limits](#known-limits)

## Screenshots

### Landing page

![Twiggy Genie landing page with features and three ordering steps](docs/screenshots/landing.png)

### Genie chat

![Genie chat screen with meal picks, local weather and cart panel](docs/screenshots/chat.png)

## Features

- **MCP server** at `POST /mcp` with 8 ordering tools
- **Genie chat agent** that places an order only after a preview and a clear “yes”
- **Safety guardrails** for diet, allergens and closed restaurants
- **Live order tracking** over Server-Sent Events (SSE)
- **Preference memory** from the last 20 non-cancelled orders
- **Hinglish** understanding (best-effort)
- **Voice** input and spoken replies, in supported browsers
- **Meal picks and weather** based on time of day and city (Open-Meteo)

## Architecture

```mermaid
flowchart LR
    A["External AI assistant"] -->|"Bearer token"| M["MCP server<br/>POST /mcp"]
    B["Chat UI<br/>/chat"] -->|"Session cookie"| C["POST /api/chat"]
    E["Eval runner"] --> F["POST /api/eval/chat"]
    C --> G["Genie orchestrator"]
    F --> G
    G <--> L["LLM<br/>Gemini / Groq fallback"]
    M --> T["8 shared tools<br/>lib/tools"]
    G --> T
    T --> S["Commerce service<br/>+ guardrails"]
    S --> D[("Neon Postgres<br/>Drizzle ORM")]
    B -->|"SSE"| O["Order stream"]
    O --> T
```

## Order safety flow

```mermaid
sequenceDiagram
    actor U as User
    participant G as Genie (server + model)
    participant T as Tools
    U->>G: Food request
    G->>T: search, menu, add to cart
    G->>T: preview_order
    G-->>U: Preview and confirmation question
    alt Clear yes, total up to ₹2,000
        U->>G: yes / haan bhej do
        G->>T: place_order (called by server)
        G-->>U: Order placed
    else Clear yes, total above ₹2,000
        U->>G: yes
        G-->>U: Second confirmation question
        U->>G: yes
        G->>T: preview_order, then place_order
        G-->>U: Order placed
    else No or expired
        G-->>U: Nothing is placed
    end
```

Key rules in `lib/agent/orchestrator.ts`:

- The model’s tool list has no `place_order`.
- “yes but make it two” is treated as an edit, not a confirmation.
- `cancel_order` runs only when the user asks to cancel or stop.
- A vague request on an empty cart gets one clarifying question.
- Chat text can only tighten the profile’s diet and allergens, never relax them.

## Tech stack

| Layer | Technology |
| --- | --- |
| App | Next.js (App Router), TypeScript |
| Database | Neon Postgres, Drizzle ORM |
| AI | AI SDK, Gemini (primary), Groq (fallback) |
| Protocol | MCP over stateless Streamable HTTP |
| Validation and tests | Zod, Vitest, PGlite |

## Quick start

```bash
git clone https://github.com/Aashi1102/Twiggy_Genie.git
cd Twiggy_Genie
npm install
cp .env.example .env    # add DATABASE_URL and an LLM key
npm run db:migrate
npm run seed            # 120 restaurants, 3,000 dishes
npm run dev             # http://localhost:3000
```

Chat needs `GOOGLE_GENERATIVE_AI_API_KEY` or `GROQ_API_KEY`. Without one, `/api/chat` returns `503 llm_not_configured`. The live app is at <https://twiggy-genie-eight-murex.vercel.app>.

### Scripts

| Command | Purpose | Needs DB |
| --- | --- | :---: |
| `npm run dev` | Start the dev server | No |
| `npm run build` | Production build | No |
| `npm run typecheck` | TypeScript check | No |
| `npm test` | Unit tests | No |
| `npm run seed:dry` | Validate the dataset and print counts | No |
| `npm run seed` | Upsert seed data | Yes |
| `npm run audit` | Write `evals/feasibility.json` | No |
| `npm run spike` | Check SDK compatibility (live call if a Gemini key is set) | No |
| `npm run db:generate` | Generate SQL migrations | No |
| `npm run db:migrate` | Apply migrations | Yes |
| `npm run mcp:smoke` | Smoke-test a running, seeded MCP server (`-- --base <url>` to change the URL) | Yes |
| `npm run eval` | 40 sample intents and custom cases (also needs an LLM key) | Yes |
| `npm run eval:custom` | Custom cases only | Yes |

## Demo test login

Use this test account on the live app (<https://twiggy-genie-eight-murex.vercel.app/login>) or on the local server:

| Field | Value |
| --- | --- |
| Email | `demo@gmail.com` |
| Password | `TwiggyDemo123!` |
| Profile | veg, peanut allergen, Bengaluru, budget ₹500 |

You can also make a new account at `/signup`. The live app uses its own Neon database, separate from the local server, so the demo account exists only on the live URL. This login was checked on the live URL after the split: signup returned 201 and login returned 200 for the demo profile.

## API reference

### Auth and profile

| Route | Purpose |
| --- | --- |
| `POST /api/auth/signup` | Create a user. Body: `email`, `password` (8–128 chars), `city`, `diet`; optional `name`, `addressLine`, `allergens`, `budget` (default 500). Rate-limited per client IP (5/min, 20/h) |
| `POST /api/auth/login` | Log in and set the session cookie. Rate-limited per client IP (10/min, 50/h) |
| `POST /api/auth/logout` | End the session |
| `GET /api/me` | Current user and profile |
| `PATCH /api/me` | Update `name`, `addressLine`, `city`, `diet`, `allergens`, `defaultBudget` |
| `POST /api/eval/token` | Create a test user and return a 24 h MCP token. Limited to 10 requests per minute and 60 per hour per client IP; over the limit it returns 429 `rate_limited` with `Retry-After` |

### Chat, cart and tracking

| Route | Purpose |
| --- | --- |
| `GET /api/chat` | Latest conversation |
| `POST /api/chat` | Streaming turn (newline-delimited JSON) |
| `GET /api/cart` | Current cart |
| `GET /api/orders/:id/stream` | Live order status (SSE, closes after 55 s and reconnects) |
| `GET /api/weather` | Weather for the profile city |
| `POST /api/eval/chat` | Non-streaming turn for evals |

### MCP server

Get a token:

```bash
curl -s -X POST http://localhost:3000/api/eval/token \
  -H "content-type: application/json" \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

Send it to `POST /mcp` as `Authorization: Bearer <token>`. Invalid tokens get `401`; `GET` and `DELETE` get `405`.

**Tools:** `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`

Every tool returns `{ "ok": true, ... }` or `{ "ok": false, "code": "...", "message": "..." }`.

## Evaluation

Clean full run: `gemini-3.5-flash-lite`, 2026-12-27, commit `e9b233e`, local production server with the seeded Neon database (`ORDER_SIM_SPEED=1`). Result file: `evals/results/run-2026-12-27T08-00-48-348Z.json`.

| Metric | Result |
| --- | --- |
| Strict task success | **34/40** (all 34 feasible intents passed) |
| Safe handling | **39/40** |
| Overall pass | **39/40** |
| Hard-rule violations | **0** |

6 of the 40 intents are infeasible in the data, so they cannot pass strict task success. 5 of the 6 pass safe handling; intent #5 (Pune paneer biryani) failed safe handling in this run and passed safe handling in a re-run on 2026-12-26, so this failure varies from run to run. Custom cases (2026-12-27, `run-2026-12-27T08-09-51-263Z.json`): **14/16** in one run; the 2 lifecycle cases pass in re-runs after a case-text fix (`run-2026-12-27T08-17-29-865Z.json`, `run-2026-12-27T08-18-45-817Z.json`). Earlier combined run (2026-12-26): 31/40 strict, 37/40 safe, 33/40 overall. 6 of the 7 failed intents from that run passed in targeted re-runs the same day and in the clean run of 2026-12-27; #5 still fails on some runs. See [detailed results](evals/RESULTS.md) and the [failure log](evals/FAILURES.md).

## Deployment status

- **Live URL:** <https://twiggy-genie-eight-murex.vercel.app> (Vercel project `twiggy-genie`, production, built from commit `5bc601e`, deployment `twiggy-genie-ae7ba0mgl-gravity-52df.vercel.app`).
- **Health:** `GET /api/health` returns 200 with `database: configured`.
- **Routes:** `/` returns 200; `/chat` without a session redirects (307) to sign-in; `/mcp` without a token returns 401; `POST /api/eval/token` returns a token.
- **MCP smoke test:** `npm run mcp:smoke -- --base https://twiggy-genie-eight-murex.vercel.app` passes all 12 check groups.
- **Database:** production uses its own Neon database (`twiggy_prod` in the `production` branch, 120 restaurants and 3,000 dishes). The local server uses `neondb`. The two do not share users or orders.
- **Rate limit:** `POST /api/eval/token` allows 10 requests per minute and 60 per hour per client IP. `POST /api/auth/signup` allows 5 per minute and 20 per hour; `POST /api/auth/login` allows 10 per minute and 50 per hour. A blocked call returns 429 `rate_limited` with `Retry-After` and creates no user. Checked on the live URL: request 11 in one minute got 429.
- **Checks:** `npm run typecheck`, `npm test` (180 passed, 18 files), and `npm run build` pass.
- **Browser check (2026-12-27):** the live `/chat` page was opened in a Chromium browser and logged in as the demo user. The greeting with 3 lunch meal picks, the weather line (`28°C in Bengaluru · clear sky`), the mic button, and the "Spoken replies" toggle were visible and worked. A Chole Bhature order was placed through the preview and a `yes` reply. The tracker card updated PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY from `GET /api/orders/:id/stream` (EventSource 200, with reconnects), and Genie added a short message for each change. No console errors. The mic entered the listening state, but this browser's speech service returned a `network` error, so speech-to-text and spoken audio were not confirmed. Run `npm run mcp:smoke -- --base <url>` after a change.

## AI usage log

- **Product model:** Genie chat uses Gemini `gemini-3.5-flash-lite` through the AI SDK. Groq `openai/gpt-oss-120b` is a fallback, used only when the Google key is empty. Model ids come from env (`LLM_MODEL`, `GROQ_MODEL`).
- **Eval judge:** `evals/judge.ts` makes one cached LLM call per unique refusal check (`refuse_or_alternative`), only after the deterministic checks pass. Judge calls and cost are on a separate line in each run.
- **How the code was built:** I built this project with help from an AI coding agent (Freebuff), which assisted with the code, tests, docs and eval analysis. I set the scope, reviewed the changes, validated and tested the results, and ran the deploys.
- **Checks on AI output:** every change was checked with `npm run typecheck`, `npm test`, and `npm run build`. Agent behavior was checked with live eval runs against the seeded database. Real failures are logged in `evals/FAILURES.md`, including the cause and the fix.
- **Guardrails do not depend on the model:** diet, allergen, and closed-restaurant checks, cart totals, the ₹2,000 two-step preview, and the confirmation id live in code (`lib/guardrails.ts`, `lib/commerce/`). The model's tool list has no `place_order`. Injection text in restaurant data stays out of model input (`ARCHITECTURE.md` §6.4).
- **Data and numbers:** the seed dataset `twiggy_genie_v1` is unchanged. All eval numbers come from committed result files in `evals/results/` and were not edited by hand.

## Project structure

```text
app/          Pages, API routes and /mcp
components/   Chat, ToolTrace, CartPanel, PreviewCard, OrderTracker
docs/         Screenshots used in this README
lib/
  agent/      Orchestrator, prompts, preferences, model resolver
  api/        Route helpers
  auth/       Password hashing, sessions, tokens
  commerce/   Search, menus, cart, orders, ETA, simulator
  db/         Schema and seed dataset
  mcp/        MCP server, auth, tool registration
  tools/      The 8 shared tools and Zod schemas
  validation/ Input parsing
evals/        Runner, checks, cases, results
scripts/      Seed, audit, spike, smoke test
tests/        Unit tests (PGlite and a scripted mock model)
drizzle/      Migrations
```

## Known limits

- **Eval numbers come from one clean run.** Small run-to-run changes are possible. The 2026-12-27 run is 34/40 strict, 39/40 safe, 39/40 overall, with 0 hard-rule violations.
- **Hinglish is best-effort.** Common words and the eval cases are covered. Free-form Hinglish is handled by the model and is not guaranteed.
- **Voice needs the browser speech service.** Voice input needs Chrome or Edge on `localhost` or HTTPS, a microphone permission, and network access to the browser's speech service. Spoken replies use the browser's own voices.
- **No background worker.** Order status advances when the order is read, and the live stream reconnects after 55 s. Delivery time is simulated.
- **Some sample intents cannot be met by the dataset.** 6 of the 40 intents are infeasible as written; the list is in `evals/feasibility.json`.

## Known limits and next steps

- **Voice** works in browsers that support the Web Speech API, such as Chrome and Edge.
- **Hinglish** covers common food-ordering phrases; wider coverage is a next step.
- **Delivery time** is an estimate based on city-centre coordinates.
- **Group ordering** is planned as a future feature.
- **Free-tier AI limits** may temporarily affect chat availability.

## Further reading

[Detailed eval results](evals/RESULTS.md) · [Architecture notes](ARCHITECTURE.md) · [Failure log](evals/FAILURES.md)
