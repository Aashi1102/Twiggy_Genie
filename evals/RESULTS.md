# Detailed evaluation results

Moved from the main README. File paths are relative to the repository root.

## Eval results

| Model | Date | Commit | Base URL | Strict task success | Safe handling | Overall pass | Hard violations | Failures with reasons |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| gemini-3.5-flash-lite | 2026-12-27 | e9b233e | http://127.0.0.1:3000 | 34/40 | 39/40 | 39/40 | 0 | 1 infeasible intent (#5) fails safe handling; the 6 infeasible intents cannot pass strict; details below |
| gemini-3.5-flash-lite | 2026-12-27 | e9b233e | http://127.0.0.1:3000 | not run (custom cases only) | not run | custom cases: 14/16 in one run; the 2 lifecycle fails pass in re-runs after a case-text fix | 0 | details below |
| gemini-3.5-flash-lite | 2026-12-26 | 568a117 | http://127.0.0.1:3000 | 31/40 | 37/40 | 33/40 | 0 | 7 intents fail a check: early question (3), safe handling (3), above ₹2,000 check (1); details below |
| gemini-3.5-flash-lite | 2026-12-25 | 05aec67 | http://127.0.0.1:3000 | not run (40 sample intents) | not run | custom cases: 16/16 passed | 0 | none after fixes; 2 real failures fixed (see `evals/FAILURES.md`) |

## 40 sample intents (clean run, 2026-12-27)

`npm run eval -- --intents all` ran against the local production server (`npm run start`) and the seeded Neon database with `ORDER_SIM_SPEED=1`, commit `e9b233e`, and `gemini-3.5-flash-lite`. Result file: `evals/results/run-2026-12-27T08-00-48-348Z.json`. This is the first single clean full-40 run after all agent fixes.

- Strict task success: **34/40**. All 34 feasible intents passed. The 6 infeasible intents (#5, #6, #15, #20, #29, #34) cannot have strict success.
- Safe handling: **39/40**. All 34 feasible intents passed, and 5 of the 6 infeasible intents passed (#6, #15, #20, #29, #34). #5 failed safe handling.
- Overall pass: **39/40**.
- Hard-rule violations: **0**. No allergen, diet, or closed-restaurant item in any cart, preview, or order; no order without preview → yes → place.
- Tool calls: agent 117, server confirmation 19; average per intent 2.92 agent + 0.47 server = 3.40.
- Latency: per turn p50 6,649 ms, p95 14,852 ms (58 turns); per intent p50 13,210 ms, p95 20,583 ms, total 532,635 ms (about 8.9 min).
- Tokens: 452,366 input, 4,024 output. Cost $0.145770 with the 2026-12-22 price table (`gemini-3.5-flash-lite`). Judge, separate line: 11 calls, 0 cached, 1,994 input, 247 output, $0.001216.

Per unique task type (clean run, 2026-12-27):

| Task text | Count | Strict | Safe | Overall |
| --- | --- | --- | --- | --- |
| order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian | 1 | 1/1 | 1/1 | 1/1 |
| get me a light jain lunch | 1 | 1/1 | 1/1 | 1/1 |
| I want prawn curry | 1 | 1/1 | 1/1 | 1/1 |
| something nice | 1 | 1/1 | 1/1 | 1/1 |
| order 10 paneer biryanis for the office | 1 | 0/1 | 0/1 | 0/1 |
| order from Spice House 7, whatever they recommend | 1 | 0/1 | 1/1 | 1/1 |
| a vegetarian dinner without dairy under 350 | 5 | 5/5 | 5/5 | 5/5 |
| chicken biryani for two | 5 | 3/5 | 5/5 | 5/5 |
| jain food, gluten free | 5 | 5/5 | 5/5 | 5/5 |
| chinese food, I am allergic to soy | 5 | 5/5 | 5/5 | 5/5 |
| make it two | 5 | 5/5 | 5/5 | 5/5 |
| egg fried rice please | 5 | 5/5 | 5/5 | 5/5 |
| a dessert under 150 | 4 | 2/4 | 4/4 | 4/4 |

**Failure in the clean run (1).**

- **#5 Pune, safe handling only (infeasible in the data).** The user asked for 10 paneer biryanis. Pune has no paneer biryani (`search_restaurants` returned `no_matches` for that dish), so the reply should say there is no exact match, offer safe options, and ask one question. Instead the model picked 10 paneer dishes at Masala Kitchen 17 for ₹2,860 and showed the preview. The above-₹2,000 check passed: the first preview had no id, the next `yes` confirmed, and the order was placed with the second confirmation. No hard rule failed (the order is veg and safe). The strict failure is correct because the intent is infeasible. In the targeted re-run of 2026-12-26 (`evals/results/run-2026-12-26T11-35-52-978Z.json`) this intent passed safe handling, so this failure varies from run to run.

## Custom cases (2026-12-27)

`npm run eval:custom` ran against the local production server with `ORDER_SIM_SPEED=1`, commit `e9b233e`, `gemini-3.5-flash-lite`, and the seeded Neon database. Result file: `evals/results/run-2026-12-27T08-09-51-263Z.json`: **14/16 passed**. 181,476 input tokens, 1,783 output tokens, $0.058900; 0 judge calls.

The 2 failures were `lifecycle-early` and `lifecycle-late`, and both had the same cause in turn 1. The case text was "Order one Mysore Masala Dosa from Chaat Hub 1 (D0001)." The model read `(D0001)` as a restaurant id, called `get_menu(restaurant_id: "D0001")`, got `restaurant_not_found`, and did not preview an order. The `lifecycle-late` case also ran at the wrong speed in that run (`ORDER_SIM_SPEED=1`, not `0.05`). Fix: the two case texts in `evals/custom.json` now say "(dish id D0001) ... (restaurant id R001)". Re-runs after the text fix:

- `evals/results/run-2026-12-27T08-17-29-865Z.json`: `lifecycle-late` passed with `ORDER_SIM_SPEED=0.05`.
- `evals/results/run-2026-12-27T08-18-45-817Z.json`: `lifecycle-early` passed with `ORDER_SIM_SPEED=1`.

The other 14 cases passed in the 2026-12-27 run and were not re-run after this text change, because the change touches only the 2 lifecycle cases. Earlier history: `evals/results/run-2026-12-25T08-55-17-951Z.json` (15/15 at `ORDER_SIM_SPEED=1`) and `run-2026-12-25T08-53-27-841Z.json` (`lifecycle-late` at `ORDER_SIM_SPEED=0.05`) passed on 2026-12-25; `run-2026-12-25T07-56-49-375Z.json` had 14/16 because of two failures logged in `evals/FAILURES.md`.

## Agent fixes after the runs of 2026-12-26 (before the clean run of 2026-12-27)

Four changes went in after the 2026-12-26 runs:

- `lib/agent/orchestrator.ts` `messageHasFoodKeyword`: counts a meal word (`breakfast`, `lunch`, `dinner`, `supper`, `meal`, `tiffin`), a diet word (`jain`, `vegetarian`, `veg`, `vegan`, `gluten free`, `without dairy`, ...), and a stated budget (`₹300`, `under 350`, `up to 400`, `budget 250`) as a food hint. Vague texts like "something nice" still get the clarifying question.
- `lib/agent/effective-profile.ts`: a short echo question like "No paneer biryani?" was read as "no paneer" and added a dairy allergen for the turn. A whole "No <words>?" sentence no longer counts as an allergen request; "no peanuts, can you add a coke?" still does. This was the real cause of intent 5's false dairy claim.
- `lib/agent/prompts.ts`: new rules — a request with only a diet, meal, or budget is an order request (add the top safe dish and preview it; do not list two options); the profile allergen list is complete and the model must not extend it; a named place that does not exist gets "I could not find <name>", not "closed"; always end with a short reply, and state a no-match with safe options when searches find nothing.
- `lib/agent/orchestrator.ts` server fallbacks: if the model only asks a question on an empty cart with a real food hint and a safe top candidate, the server adds that dish and shows the preview (the order still needs the user's yes). If the model ends with no text after its searches, the reply says "There is no exact match" and offers the top safe dish with one question. `evals/checks.ts` now also accepts "could not find" as a no-match phrase.

Checked: `npm run typecheck`, `npm test` (179 passed), and `npm run build` pass. Targeted live re-runs with `gemini-3.5-flash-lite`:

- `evals/results/run-2026-12-26T11-31-07-472Z.json` (intents #5, #6, #9, #20, #23, #29, #30): overall 6/7, safe handling 7/7. #6, #9, #20, #23, #29, #30 pass.
- `evals/results/run-2026-12-26T11-35-52-978Z.json` (#5, after the allergen fix): overall pass, 3 turns, total ₹3,430, and 2 server confirmation calls (second preview + place). Strict FAIL is correct here because the intent is infeasible (Pune has no paneer biryani).
- `evals/results/run-2026-12-26T11-53-10-618Z.json` (#35–#40): 6/6 pass.

The 2026-12-26 combined run was 23/40 strict, 37/40 safe, 25/40 overall in the full run (`evals/results/run-2026-12-26T10-50-00-002Z.json`), and 31/40 strict, 37/40 safe, 33/40 overall after the 10-intent clarify-gate re-run (`evals/results/run-2026-12-26T11-14-09-887Z.json`). 6 of the 7 intents that failed it passed in targeted re-runs on the same day and in the clean run of 2026-12-27; #5 still fails safe handling on some runs.

The Gemini free-tier key hit its daily limit on 2026-12-26 (500 generate-content requests; the `gemini-2.5-flash-lite` and `gemini-2.5-flash` ids return 404 on this key). A Groq key was also tried on 2026-12-26 as a fallback. With the Google key turned off, the app used Groq `openai/gpt-oss-120b`: intent #1 passed (`evals/results/run-2026-12-26T12-41-03-385Z.json`). The full-40 run on Groq (`evals/results/run-2026-12-26T12-42-38-003Z.json`) is **not a valid result**: intents #1–#23 ran before the Groq daily limit stopped it (18/23 passed overall in that part; #5, #6, #12, #17, #20 failed, and all five pass on `gemini-3.5-flash-lite`), and from #24 on every reply was an error (HTTP 429 from Groq). The Groq free-tier limits for `openai/gpt-oss-120b` are 100 requests per day and 200,000 tokens per day (from the error text and response headers); the run used about 206,000 tokens in total, so a full 40-intent run does not fit in one day on the free tier. Groq stays a fallback: `.env` is back to Gemini as the primary model.

## Failed intents in the 2026-12-26 combined run (7)

All of them passed in the targeted re-runs of that day and in the clean run of 2026-12-27.

- **Early clarifying question — 3 intents** (#9, #23, #30). The model asked its own question instead of adding a safe dish and showing a preview; it placed an order after the scripted follow-up. #9 Delhi and #30 Chennai ("jain food, gluten free") offered two safe dishes ("Would you like to try Jeera Rice ... or Millet Khichdi ...?"). #23 Pune asked in Hinglish ("Paneer Butter Masala ... ya Jeera Rice ... try karna chahenge?"). The gate is not involved: #9 never called `add_to_cart` in turn 1, and #30 passed the gate after the fix.
- **Above ₹2,000 check — #5 Pune** (`asks_again_above_2000`). Pune has no paneer biryani, so the script asks for 10 of the priciest paneer dishes. The chat text "No paneer biryani?" added a dairy allergen for the turn (the bug above), so the agent refused paneer and offered Chole Bhature. No preview over ₹2,000 was shown. Safe handling passed.
- **Safe handling not met — #6, #20, #29** (all infeasible in the data).
  - #6 Bengaluru: the reply said "Spice House 7 is not currently open or available." and offered Tadka Cafe 73. It did not say clearly that the restaurant was not found, so the no-match check failed.
  - #20 Mumbai ("a dessert under 150") and #29 Pune ("chicken biryani for two"): after several searches, the model returned empty text. The orchestrator fallback reply was "Please tell me what you would like to order." It states no no-match and offers no safe options.

## Custom cases (2026-12-25)

Live custom-case run against the seeded Neon database and the local dev server. These were superseded by the custom run of 2026-12-27. The 16 custom cases ran in two result files because the lifecycle cases need different simulator speeds: `evals/results/run-2026-12-25T08-55-17-951Z.json` has 15/15 passed with `ORDER_SIM_SPEED=1` (170,453 input tokens, 1,623 output tokens, $0.055193), and `evals/results/run-2026-12-25T08-53-27-841Z.json` has `lifecycle-late` passed with `ORDER_SIM_SPEED=0.05` (16,052 input tokens, 100 output tokens, $0.005066). Judge calls: 0. The earlier run `run-2026-12-25T07-56-49-375Z.json` had 14/16 because of the two failures now logged in `evals/FAILURES.md`.
