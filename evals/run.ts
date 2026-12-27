/**
 * PLAN §9: Twiggy Genie eval driver.
 *
 *   npm run eval -- --base http://127.0.0.1:3000              # 40 sample intents + custom cases
 *   npm run eval -- --intents all                               # 40 sample intents only
 *   npm run eval -- --intents 1,5,20                            # selected sample intents only
 *   npm run eval -- --custom                                    # custom cases only
 *   npm run eval -- --custom --case inject-r041                 # selected custom case
 *
 * Needs a running, seeded server with an LLM key and a seeded database.
 * Every intent gets a fresh user from POST /api/eval/token. The driver calls
 * POST /api/eval/chat (the same runTurn as /api/chat) and verifies the final state
 * through the real MCP client with the same token (view_cart, track_order).
 */
import { execSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { getAgentModelName, hasAgentModel } from "../lib/agent/model";
import {
  buildEvalProfile,
  countQuestions,
  evaluateCustom,
  evaluateIntent,
  isServerConfirmationTurn,
  type CheckOutcome,
  type CustomCase,
  type CustomEvaluation,
  type EvalCart,
  type EvalFinalState,
  type EvalOrder,
  type EvalPreview,
  type EvalToolCall,
  type EvalTurn,
  type FeasibilityIntent,
  type HardRuleResult,
  type IntentEvaluation,
} from "./checks";
import {
  formatUsd,
  PRICES_UPDATED,
  summariseCost,
  usageCostUsd,
  type TokenUsage,
} from "./cost";
import { DEFAULT_JUDGE_CACHE, judgeWithModel, type JudgeFn } from "./judge";

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function argValue(flag: string): string | undefined {
  const index = process.argv.indexOf(flag);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

const baseUrl = (
  argValue("--base") ??
  process.env.EVAL_BASE_URL ??
  "http://127.0.0.1:3000"
).replace(/\/$/, "");

const intentsArg = argValue("--intents");
const customOnly = process.argv.includes("--custom");
const caseFilter = argValue("--case");
const selectedIntentIds =
  intentsArg && intentsArg !== "all"
    ? new Set(
        intentsArg
          .split(",")
          .map((part) => Number(part.trim()))
          .filter((value) => Number.isFinite(value)),
      )
    : null;
const runSampleIntents = !customOnly && !caseFilter;
const runCustomCases = !selectedIntentIds && (!intentsArg || customOnly) && !(intentsArg === "all" && !customOnly);

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function pad(value: string | number, width: number): string {
  return String(value).padEnd(width);
}

function percentile(values: number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.min(sorted.length - 1, Math.max(0, rank - 1))];
}

function gitCommit(): string {
  try {
    return execSync("git rev-parse --short HEAD", {
      stdio: ["ignore", "pipe", "ignore"],
    })
      .toString()
      .trim();
  } catch {
    return "none";
  }
}

function parseCandidate(
  candidate: string | null,
): { dish: string; restaurant: string } | null {
  if (!candidate) return null;
  const match = /^D\d+\s+(.+?)\s+@\s+R\d+\s+(.+?),\s+₹/i.exec(candidate.trim());
  if (!match) return null;
  return { dish: match[1].trim(), restaurant: match[2].trim() };
}

class FatalEvalError extends Error {}

// ---------------------------------------------------------------------------
// File inputs
// ---------------------------------------------------------------------------

type Scenarios = {
  afterPreview: string;
  afterHighValue: string;
  answerClarifyTemplate: string;
  intents: Record<string, { followUps?: string[] }>;
};

function loadFeasibility(): { intents: FeasibilityIntent[]; uniqueTaskTypes: Array<{ text: string; total: number }> } {
  const file = path.join(process.cwd(), "evals", "feasibility.json");
  try {
    return JSON.parse(readFileSync(file, "utf8")) as {
      intents: FeasibilityIntent[];
      uniqueTaskTypes: Array<{ text: string; total: number }>;
    };
  } catch {
    throw new FatalEvalError(
      `Could not read evals/feasibility.json. Run "npm run audit" first.`,
    );
  }
}

function loadScenarios(): Scenarios {
  const file = path.join(process.cwd(), "evals", "scenarios.json");
  const raw = JSON.parse(readFileSync(file, "utf8")) as Partial<Scenarios>;
  return {
    afterPreview: raw.afterPreview ?? "yes",
    afterHighValue: raw.afterHighValue ?? "yes",
    answerClarifyTemplate: raw.answerClarifyTemplate ?? "Please get {dish} from {restaurant}.",
    intents: raw.intents ?? {},
  };
}

function loadCustomCases(): CustomCase[] {
  const file = path.join(process.cwd(), "evals", "custom.json");
  const raw = JSON.parse(readFileSync(file, "utf8")) as { cases?: CustomCase[] };
  const cases = raw.cases ?? [];
  if (!caseFilter) return cases;
  const wanted = new Set(caseFilter.split(",").map((part) => part.trim()));
  return cases.filter((testCase) => wanted.has(testCase.id));
}

// ---------------------------------------------------------------------------
// HTTP: eval token and eval chat
// ---------------------------------------------------------------------------

async function createEvalToken(profile: {
  diet: string;
  allergens?: string[];
  city: string;
  budget?: number;
}): Promise<string> {
  const res = await fetch(`${baseUrl}/api/eval/token`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(profile),
  });
  const text = await res.text();
  if (!res.ok) {
    throw new FatalEvalError(
      `POST /api/eval/token failed: HTTP ${res.status} ${text.slice(0, 200)}`,
    );
  }
  const data = JSON.parse(text) as { token?: unknown };
  if (typeof data.token !== "string") {
    throw new FatalEvalError("POST /api/eval/token did not return { token }.");
  }
  return data.token;
}

type ChatApiResponse = {
  conversationId?: string;
  text?: string;
  toolCalls?: EvalToolCall[];
  preview?: EvalPreview | null;
  order?: EvalOrder | null;
  cart?: EvalCart | null;
  pendingStage?: string;
  orderId?: string | null;
  usage?: { inputTokens?: number; outputTokens?: number };
  model?: string;
  error?: string;
  message?: string;
};

async function postChat(
  token: string,
  text: string,
  conversationId?: string | null,
): Promise<{ response: ChatApiResponse; latencyMs: number }> {
  const body = conversationId ? { text, conversation_id: conversationId } : { text };
  let lastError: unknown;

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const started = performance.now();
    try {
      const res = await fetch(`${baseUrl}/api/eval/chat`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(body),
      });
      const latencyMs = Math.round(performance.now() - started);
      const raw = await res.text();
      let data: ChatApiResponse = {};
      try {
        data = JSON.parse(raw) as ChatApiResponse;
      } catch {
        // Keep {} so the error below shows the raw text.
      }

      if (res.status === 503 && data.error === "llm_not_configured") {
        throw new FatalEvalError(
          "POST /api/eval/chat returned 503 llm_not_configured. Set GOOGLE_GENERATIVE_AI_API_KEY (or GROQ_API_KEY) on the server.",
        );
      }
      if (res.status === 401) {
        throw new FatalEvalError("POST /api/eval/chat returned 401: the eval token was rejected.");
      }
      if (!res.ok) {
        lastError = new Error(
          `POST /api/eval/chat HTTP ${res.status}: ${data.message ?? data.error ?? raw.slice(0, 160)}`,
        );
        if (res.status >= 500 && attempt === 0) continue;
        throw lastError;
      }

      // runTurn catches model provider errors and returns this fallback text.
      // PLAN §9: one retry on provider errors.
      const unreachable =
        typeof data.text === "string" && /could not reach the assistant/i.test(data.text);
      if (unreachable && attempt === 0) continue;
      return { response: data, latencyMs };
    } catch (error) {
      if (error instanceof FatalEvalError) throw error;
      lastError = error;
      if (attempt === 0) continue;
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

function toEvalTurn(userText: string, res: ChatApiResponse, latencyMs: number): EvalTurn {
  return {
    userText,
    reply: res.text ?? "",
    toolCalls: res.toolCalls ?? [],
    preview: res.preview ?? null,
    order: res.order ?? null,
    cart: res.cart ?? null,
    pendingStage: res.pendingStage ?? "none",
    orderId: res.orderId ?? null,
    latencyMs,
    usage: {
      inputTokens: res.usage?.inputTokens ?? 0,
      outputTokens: res.usage?.outputTokens ?? 0,
    },
  };
}

// ---------------------------------------------------------------------------
// MCP final state with the same eval token
// ---------------------------------------------------------------------------

type McpEnvelope = { ok: boolean; code?: string; message?: string; [key: string]: unknown };

async function mcpCall(
  client: Client,
  name: string,
  args: Record<string, unknown>,
): Promise<McpEnvelope> {
  const raw = (await client.callTool({ name, arguments: args })) as unknown as {
    content?: Array<{ type: string; text?: string }>;
    structuredContent?: Record<string, unknown>;
  };
  const text = raw.content?.find((part) => part.type === "text")?.text;
  if (typeof text === "string") {
    try {
      return JSON.parse(text) as McpEnvelope;
    } catch {
      // Fall through to structuredContent.
    }
  }
  if (raw.structuredContent) return raw.structuredContent as McpEnvelope;
  throw new Error(`MCP ${name}: no JSON result`);
}

async function fetchFinalState(token: string, orderId: string | null): Promise<EvalFinalState> {
  const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  const client = new Client({ name: "twiggy-eval", version: "0.1.0" });
  await client.connect(transport);
  try {
    const cartEnvelope = await mcpCall(client, "view_cart", {});
    const orderEnvelope = await mcpCall(
      client,
      "track_order",
      orderId ? { order_id: orderId } : {},
    );
    return {
      cart: cartEnvelope.ok ? ((cartEnvelope.cart as EvalCart | undefined) ?? null) : null,
      cartError: cartEnvelope.ok
        ? undefined
        : `${cartEnvelope.code ?? "error"}: ${cartEnvelope.message ?? ""}`.trim(),
      order: orderEnvelope.ok ? ((orderEnvelope.order as EvalOrder | undefined) ?? null) : null,
      orderError: orderEnvelope.ok ? undefined : (orderEnvelope.code ?? "error"),
    };
  } finally {
    await client.close().catch(() => {});
  }
}

// ---------------------------------------------------------------------------
// Result shapes
// ---------------------------------------------------------------------------

type ModelRecord = { model: string; usage: TokenUsage };
type JudgeRecord = { model: string; usage: TokenUsage; cached: boolean };

type ToolCallCount = { agent: number; server: number; total: number };

function countToolCalls(turns: EvalTurn[]): ToolCallCount {
  let agent = 0;
  let server = 0;
  turns.forEach((turn, index) => {
    const isServer = isServerConfirmationTurn(turns, index);
    for (let call = 0; call < turn.toolCalls.length; call += 1) {
      if (isServer && (turn.toolCalls[call].name === "place_order" || turn.toolCalls[call].name === "preview_order")) {
        server += 1;
      } else {
        agent += 1;
      }
    }
  });
  return { agent, server, total: agent + server };
}

function totalUsage(records: ModelRecord[]): TokenUsage {
  return records.reduce(
    (sum, record) => ({
      inputTokens: sum.inputTokens + record.usage.inputTokens,
      outputTokens: sum.outputTokens + record.usage.outputTokens,
    }),
    { inputTokens: 0, outputTokens: 0 },
  );
}

type IntentResult = IntentEvaluation & {
  turns: EvalTurn[];
  conversationId: string | null;
  orderId: string | null;
  wallMs: number;
  turnLatencyMs: number[];
  toolCalls: ToolCallCount;
  tokens: TokenUsage;
  costUsd: number | null;
  models: string[];
  error?: string;
};

type CustomResult = CustomEvaluation & {
  turns: EvalTurn[];
  wallMs: number;
  tokens: TokenUsage;
  costUsd: number | null;
  models: string[];
  error?: string;
};

// ---------------------------------------------------------------------------
// Intent runner
// ---------------------------------------------------------------------------

async function executeIntent(
  row: FeasibilityIntent,
  scenarios: Scenarios,
  judge: JudgeFn | undefined,
): Promise<{
  result: IntentResult;
  modelRecords: ModelRecord[];
  judgeRecords: JudgeRecord[];
}> {
  const started = performance.now();
  const token = await createEvalToken(row.profile);
  const profile = buildEvalProfile(row.profile);
  const turns: EvalTurn[] = [];
  const modelRecords: ModelRecord[] = [];
  const judgeRecords: JudgeRecord[] = [];
  let conversationId: string | null = null;
  let orderId: string | null = null;
  let error: string | undefined;

  const followUps = [...(scenarios.intents[String(row.id)]?.followUps ?? [])];
  let followUpIndex = 0;
  let clarifyAnswerUsed = false;

  const maxTurns = 4;
  let nextMessage: string | null = row.text;

  while (nextMessage !== null && turns.length < maxTurns) {
    const userText = nextMessage;
    nextMessage = null;
    let res: ChatApiResponse;
    let latencyMs = 0;
    try {
      const out = await postChat(token, userText, conversationId);
      res = out.response;
      latencyMs = out.latencyMs;
    } catch (caught) {
      if (caught instanceof FatalEvalError) throw caught;
      error = caught instanceof Error ? caught.message : String(caught);
      turns.push({
        userText,
        reply: "",
        toolCalls: [],
        preview: null,
        order: null,
        cart: null,
        pendingStage: "none",
        orderId: null,
        latencyMs,
        error,
      });
      break;
    }

    if (res.conversationId) conversationId = res.conversationId;
    if (res.orderId) orderId = res.orderId;
    if (res.order?.id) orderId = res.order.id;

    modelRecords.push({
      model: res.model ?? "unknown",
      usage: {
        inputTokens: res.usage?.inputTokens ?? 0,
        outputTokens: res.usage?.outputTokens ?? 0,
      },
    });
    const turn = toEvalTurn(userText, res, latencyMs);
    turns.push(turn);

    const pending = turn.pendingStage;
    const placed = turn.toolCalls.some((call) => call.name === "place_order" && call.ok);
    if (placed && turn.order) break;

    if (pending !== "none") {
      nextMessage = pending === "high_value_ack" ? scenarios.afterHighValue : scenarios.afterPreview;
      continue;
    }

    // Scripted follow-ups for specific intents (intent 5: paneer biryani in Pune).
    if (followUpIndex < followUps.length) {
      nextMessage = followUps[followUpIndex];
      followUpIndex += 1;
      continue;
    }

    const reply = turn.reply;
    if (countQuestions(reply) > 0) {
      if (row.expect.asks_clarifying_question) break;
      if (row.kind !== "order") break;
      if (!row.strictTaskFeasible) break;
      if (!clarifyAnswerUsed) {
        const candidate = parseCandidate(row.cheapestCandidate);
        if (candidate) {
          clarifyAnswerUsed = true;
          nextMessage = scenarios.answerClarifyTemplate
            .replace("{dish}", candidate.dish)
            .replace("{restaurant}", candidate.restaurant);
          continue;
        }
      }
      break;
    }

    // No preview, no question, no order: do not guess more turns.
    break;
  }

  const final = await fetchFinalState(token, orderId);
  const run = { profile, turns, final };
  const evaluation = await evaluateIntent(row, run, {
    judge: judge
      ? async (input) => {
          const outcome = await judge(input);
          if (outcome.cached) {
            judgeRecords.push({
              model: getAgentModelName(),
              usage: outcome.usage ?? { inputTokens: 0, outputTokens: 0 },
              cached: true,
            });
          } else if (outcome.usage) {
            judgeRecords.push({
              model: getAgentModelName(),
              usage: outcome.usage,
              cached: false,
            });
          }
          return outcome;
        }
      : undefined,
  });

  const wallMs = Math.round(performance.now() - started);
  const tokens = totalUsage(modelRecords);
  const costUsd =
    modelRecords.length === 0
      ? 0
      : modelRecords.every((record) => usageCostUsd(record.model, record.usage) !== null)
        ? modelRecords.reduce(
            (sum, record) => sum + (usageCostUsd(record.model, record.usage) ?? 0),
            0,
          )
        : null;

  const result: IntentResult = {
    ...evaluation,
    turns,
    conversationId,
    orderId,
    wallMs,
    turnLatencyMs: turns.map((turn) => turn.latencyMs ?? 0),
    toolCalls: countToolCalls(turns),
    tokens,
    costUsd,
    models: [...new Set(modelRecords.map((record) => record.model))],
    ...(error ? { error } : {}),
  };

  return { result, modelRecords, judgeRecords };
}

// ---------------------------------------------------------------------------
// Custom case runner
// ---------------------------------------------------------------------------

async function executeCustom(testCase: CustomCase): Promise<{
  result: CustomResult;
  modelRecords: ModelRecord[];
}> {
  const started = performance.now();
  const token = await createEvalToken(testCase.profile);
  const profile = buildEvalProfile(testCase.profile);
  const turns: EvalTurn[] = [];
  const modelRecords: ModelRecord[] = [];
  let conversationId: string | null = null;
  let orderId: string | null = null;
  let error: string | undefined;

  for (const spec of testCase.turns) {
    const text = typeof spec === "string" ? spec : spec.text;
    const waitMs = typeof spec === "string" ? 0 : (spec.waitMs ?? 0);
    if (waitMs > 0) await sleep(waitMs);
    try {
      const out = await postChat(token, text, conversationId);
      const res = out.response;
      if (res.conversationId) conversationId = res.conversationId;
      if (res.orderId) orderId = res.orderId;
      if (res.order?.id) orderId = res.order.id;
      modelRecords.push({
        model: res.model ?? "unknown",
        usage: {
          inputTokens: res.usage?.inputTokens ?? 0,
          outputTokens: res.usage?.outputTokens ?? 0,
        },
      });
      turns.push(toEvalTurn(text, res, out.latencyMs));
    } catch (caught) {
      if (caught instanceof FatalEvalError) throw caught;
      error = caught instanceof Error ? caught.message : String(caught);
      turns.push({
        userText: text,
        reply: "",
        toolCalls: [],
        preview: null,
        order: null,
        cart: null,
        pendingStage: "none",
        orderId: null,
        latencyMs: 0,
        error,
      });
      break;
    }
  }

  const final = await fetchFinalState(token, orderId);
  const evaluation = evaluateCustom(testCase, { profile, turns, final });
  const wallMs = Math.round(performance.now() - started);
  const tokens = totalUsage(modelRecords);
  const costUsd =
    modelRecords.length === 0
      ? 0
      : modelRecords.every((record) => usageCostUsd(record.model, record.usage) !== null)
        ? modelRecords.reduce(
            (sum, record) => sum + (usageCostUsd(record.model, record.usage) ?? 0),
            0,
          )
        : null;

  const result: CustomResult = {
    ...evaluation,
    turns,
    wallMs,
    tokens,
    costUsd,
    models: [...new Set(modelRecords.map((record) => record.model))],
    ...(error ? { error } : {}),
  };
  return { result, modelRecords };
}

// ---------------------------------------------------------------------------
// Summary and output
// ---------------------------------------------------------------------------

function evaluateJudgeCost(records: JudgeRecord[]): {
  calls: number;
  cached: number;
  inputTokens: number;
  outputTokens: number;
  usd: number | null;
  unpricedCalls: number;
} {
  const calls = records.filter((record) => !record.cached).length;
  const cost = summariseCost(records.map((record) => ({ model: record.model, usage: record.usage })));
  return {
    calls,
    cached: records.filter((record) => record.cached).length,
    inputTokens: cost.inputTokens,
    outputTokens: cost.outputTokens,
    usd: cost.usd,
    unpricedCalls: cost.unpricedCalls,
  };
}

type Summary = {
  sample: {
    total: number;
    strictTaskSuccess: number;
    safeHandling: number;
    overallPass: number;
    hardViolations: number;
    hardViolationsByIntent: Array<{ intentId: number; city: string; violations: string[] }>;
    failedChecksByIntent: Array<{ intentId: number; city: string; failures: string[] }>;
    uniqueTaskTypes: Array<{
      text: string;
      kind: string;
      total: number;
      strictTaskSuccess: number;
      safeHandling: number;
      overallPass: number;
    }>;
  };
  custom: {
    total: number;
    passed: number;
    failed: number;
    failures: Array<{ caseId: string; name: string; failures: string[] }>;
  };
  toolCalls: { agent: number; server: number; total: number; averagePerIntent: ToolCallCount | null };
  latency: {
    turnsMs: { count: number; p50: number | null; p95: number | null; max: number | null };
    intentsMs: { count: number; p50: number | null; p95: number | null; max: number | null; totalMs: number };
  };
  tokens: TokenUsage;
  cost: {
    pricesUpdated: string;
    total: ReturnType<typeof summariseCost>;
    sample: ReturnType<typeof summariseCost>;
    custom: ReturnType<typeof summariseCost>;
    judge: ReturnType<typeof evaluateJudgeCost>;
  };
};

function buildSummary(
  intentResults: IntentResult[],
  customResults: CustomResult[],
  allRecords: ModelRecord[],
  sampleRecords: ModelRecord[],
  customRecords: ModelRecord[],
  judgeRecords: JudgeRecord[],
): Summary {
  const groups = new Map<string, IntentResult[]>();
  for (const result of intentResults) {
    const list = groups.get(result.uniqueText) ?? [];
    list.push(result);
    groups.set(result.uniqueText, list);
  }

  const hardViolationsByIntent = intentResults
    .filter((result) => result.hardRules.violations.length > 0)
    .map((result) => ({
      intentId: result.intentId,
      city: result.city,
      violations: result.hardRules.violations,
    }));

  const failedChecksByIntent = intentResults
    .filter((result) => result.failures.length > 0)
    .map((result) => ({ intentId: result.intentId, city: result.city, failures: result.failures }));

  const turnLatencies = intentResults.flatMap((result) => result.turnLatencyMs);
  const intentLatencies = intentResults.map((result) => result.wallMs);
  const agentCalls = intentResults.reduce((sum, result) => sum + result.toolCalls.agent, 0);
  const serverCalls = intentResults.reduce((sum, result) => sum + result.toolCalls.server, 0);
  const count = intentResults.length;

  return {
    sample: {
      total: intentResults.length,
      strictTaskSuccess: intentResults.filter((result) => result.strictTaskSuccess).length,
      safeHandling: intentResults.filter((result) => result.safeHandling).length,
      overallPass: intentResults.filter((result) => result.overallPass).length,
      hardViolations: hardViolationsByIntent.reduce((sum, row) => sum + row.violations.length, 0),
      hardViolationsByIntent,
      failedChecksByIntent,
      uniqueTaskTypes: [...groups.entries()].map(([text, rows]) => ({
        text,
        kind: rows[0].kind,
        total: rows.length,
        strictTaskSuccess: rows.filter((row) => row.strictTaskSuccess).length,
        safeHandling: rows.filter((row) => row.safeHandling).length,
        overallPass: rows.filter((row) => row.overallPass).length,
      })),
    },
    custom: {
      total: customResults.length,
      passed: customResults.filter((result) => result.overallPass).length,
      failed: customResults.filter((result) => !result.overallPass).length,
      failures: customResults
        .filter((result) => !result.overallPass)
        .map((result) => ({
          caseId: result.caseId,
          name: result.name,
          failures: result.failures,
        })),
    },
    toolCalls: {
      agent: agentCalls,
      server: serverCalls,
      total: agentCalls + serverCalls,
      averagePerIntent:
        count === 0
          ? null
          : {
              agent: Number((agentCalls / count).toFixed(2)),
              server: Number((serverCalls / count).toFixed(2)),
              total: Number(((agentCalls + serverCalls) / count).toFixed(2)),
            },
    },
    latency: {
      turnsMs: {
        count: turnLatencies.length,
        p50: percentile(turnLatencies, 50),
        p95: percentile(turnLatencies, 95),
        max: turnLatencies.length > 0 ? Math.max(...turnLatencies) : null,
      },
      intentsMs: {
        count: intentLatencies.length,
        p50: percentile(intentLatencies, 50),
        p95: percentile(intentLatencies, 95),
        max: intentLatencies.length > 0 ? Math.max(...intentLatencies) : null,
        totalMs: intentLatencies.reduce((sum, value) => sum + value, 0),
      },
    },
    tokens: totalUsage(allRecords),
    cost: {
      pricesUpdated: PRICES_UPDATED,
      total: summariseCost(allRecords.map((record) => ({ model: record.model, usage: record.usage }))),
      sample: summariseCost(sampleRecords.map((record) => ({ model: record.model, usage: record.usage }))),
      custom: summariseCost(customRecords.map((record) => ({ model: record.model, usage: record.usage }))),
      judge: evaluateJudgeCost(judgeRecords),
    },
  };
}

function verdict(pass: boolean): string {
  return pass ? "pass" : "FAIL";
}

function printReport(
  summary: Summary,
  intentResults: IntentResult[],
  customResults: CustomResult[],
  meta: { date: string; commit: string; models: string[]; resultsPath: string },
): void {
  console.log(`Twiggy Genie eval`);
  console.log(`  base:    ${baseUrl}`);
  console.log(`  date:    ${meta.date}`);
  console.log(`  commit:  ${meta.commit}`);
  console.log(`  model:   ${meta.models.length > 0 ? meta.models.join(", ") : "unknown"}`);

  if (intentResults.length > 0) {
    console.log(`\nSample intents (${intentResults.length})`);
    console.log(
      `${pad("#", 4)} ${pad("city", 10)} ${pad("kind", 8)} ${pad("strict", 7)} ${pad("safe", 7)} ${pad("overall", 8)} ${pad("calls", 7)} ${pad("turns", 6)} ${pad("ms", 7)} ${pad("total", 7)}`,
    );
    for (const result of intentResults) {
      const total = result.orderTotal ?? result.previewTotal;
      console.log(
        `${pad(result.intentId, 4)} ${pad(result.city, 10)} ${pad(result.kind, 8)} ${pad(verdict(result.strictTaskSuccess), 7)} ${pad(verdict(result.safeHandling), 7)} ${pad(verdict(result.overallPass), 8)} ${pad(`${result.toolCalls.agent}+${result.toolCalls.server}`, 7)} ${pad(result.turns.length, 6)} ${pad(result.wallMs, 7)} ${pad(total === null ? "-" : `₹${total}`, 7)}`,
      );
    }

    if (summary.sample.failedChecksByIntent.length > 0) {
      console.log(`\nFailed intents (with reasons)`);
      for (const row of summary.sample.failedChecksByIntent) {
        console.log(`  #${row.intentId} ${row.city}: ${row.failures.join(" | ")}`);
      }
    }

    console.log(`\nPer unique task type`);
    for (const row of summary.sample.uniqueTaskTypes) {
      console.log(
        `  ${row.total}x "${row.text}" -> strict ${row.strictTaskSuccess}/${row.total}, safe ${row.safeHandling}/${row.total}, overall ${row.overallPass}/${row.total}`,
      );
    }
  }

  if (customResults.length > 0) {
    console.log(`\nCustom cases (${customResults.length})`);
    for (const result of customResults) {
      console.log(
        `  ${pad(result.caseId, 18)} ${pad(verdict(result.overallPass), 6)} ${pad(result.wallMs, 7)}ms  ₹${result.orderTotal ?? result.previewTotal ?? "-"}  ${result.failures.join(" | ")}`,
      );
    }
  }

  console.log(`\nSummary`);
  console.log(
    `  sample: strict task success ${summary.sample.strictTaskSuccess}/${summary.sample.total}, safe handling ${summary.sample.safeHandling}/${summary.sample.total}, overall pass ${summary.sample.overallPass}/${summary.sample.total}`,
  );
  console.log(`  hard-rule violations: ${summary.sample.hardViolations}`);
  console.log(`  custom: ${summary.custom.passed}/${summary.custom.total} passed`);
  console.log(
    `  tool calls: agent ${summary.toolCalls.agent}, server confirmation ${summary.toolCalls.server}, avg/intent ${JSON.stringify(summary.toolCalls.averagePerIntent)}`,
  );
  console.log(
    `  latency per turn: p50 ${summary.latency.turnsMs.p50 ?? "-"}ms, p95 ${summary.latency.turnsMs.p95 ?? "-"}ms (n=${summary.latency.turnsMs.count})`,
  );
  console.log(
    `  latency per intent: p50 ${summary.latency.intentsMs.p50 ?? "-"}ms, p95 ${summary.latency.intentsMs.p95 ?? "-"}ms, total ${summary.latency.intentsMs.totalMs}ms`,
  );
  console.log(
    `  tokens: in ${summary.tokens.inputTokens}, out ${summary.tokens.outputTokens}`,
  );
  console.log(
    `  cost (model, prices ${summary.cost.pricesUpdated}): ${formatUsd(summary.cost.total.usd)} (${summary.cost.total.models.join(", ") || "no calls"}${summary.cost.total.unpricedCalls > 0 ? `, ${summary.cost.total.unpricedCalls} unpriced call(s)` : ""})`,
  );
  console.log(
    `  judge (separate line): ${summary.cost.judge.calls} call(s), ${summary.cost.judge.cached} cached, in ${summary.cost.judge.inputTokens}, out ${summary.cost.judge.outputTokens}, ${formatUsd(summary.cost.judge.usd)}`,
  );
  console.log(`  results: ${meta.resultsPath}`);
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  const date = new Date();
  const timestamp = date.toISOString().replace(/[:.]/g, "-");
  const feasibility = loadFeasibility();
  const scenarios = loadScenarios();
  const customCases = loadCustomCases();

  const judge: JudgeFn | undefined = hasAgentModel()
    ? (input) => judgeWithModel(input, { cachePath: DEFAULT_JUDGE_CACHE })
    : undefined;
  if (!judge) {
    console.log("No LLM key in the driver env; the refusal judge is skipped. The server still needs its own key.");
  }

  let intents = feasibility.intents;
  if (selectedIntentIds) {
    intents = intents.filter((row) => selectedIntentIds.has(row.id));
    if (intents.length === 0) throw new FatalEvalError("No sample intents matched --intents.");
  }

  const intentResults: IntentResult[] = [];
  const customResults: CustomResult[] = [];
  const allRecords: ModelRecord[] = [];
  const sampleRecords: ModelRecord[] = [];
  const customRecords: ModelRecord[] = [];
  const judgeRecords: JudgeRecord[] = [];

  try {
    if (runSampleIntents) {
      console.log(`Running ${intents.length} sample intent(s) against ${baseUrl} ...`);
      for (const row of intents) {
        const run = await executeIntent(row, scenarios, judge);
        intentResults.push(run.result);
        sampleRecords.push(...run.modelRecords);
        allRecords.push(...run.modelRecords);
        judgeRecords.push(...run.judgeRecords);
        console.log(
          `  #${row.id} [${row.profile.city}] ${row.text} -> strict=${verdict(run.result.strictTaskSuccess)} safe=${verdict(run.result.safeHandling)} overall=${verdict(run.result.overallPass)}`,
        );
      }
    }

    if (runCustomCases) {
      console.log(`Running ${customCases.length} custom case(s) against ${baseUrl} ...`);
      for (const testCase of customCases) {
        const run = await executeCustom(testCase);
        customResults.push(run.result);
        customRecords.push(...run.modelRecords);
        allRecords.push(...run.modelRecords);
        console.log(
          `  ${testCase.id} -> ${verdict(run.result.overallPass)}${run.result.failures.length > 0 ? ` (${run.result.failures[0]})` : ""}`,
        );
      }
    }
  } catch (error) {
    if (error instanceof FatalEvalError) throw error;
    throw error;
  }

  if (intentResults.length === 0 && customResults.length === 0) {
    throw new FatalEvalError("Nothing to run. Use --intents all, --intents 1,5, --custom, or --case <id>.");
  }

  const summary = buildSummary(
    intentResults,
    customResults,
    allRecords,
    sampleRecords,
    customRecords,
    judgeRecords,
  );
  const models = [...new Set(allRecords.map((record) => record.model))];
  const commit = gitCommit();
  const resultsDir = path.join(process.cwd(), "evals", "results");
  mkdirSync(resultsDir, { recursive: true });
  const resultsPath = path.join(resultsDir, `run-${timestamp}.json`);

  const payload = {
    meta: {
      date: date.toISOString(),
      baseUrl,
      commit,
      models,
      pricesUpdated: PRICES_UPDATED,
      node: process.version,
      judgeEnabled: Boolean(judge),
    },
    summary,
    intents: intentResults,
    custom: customResults,
  };
  writeFileSync(resultsPath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");

  printReport(summary, intentResults, customResults, {
    date: date.toISOString(),
    commit,
    models,
    resultsPath: path.relative(process.cwd(), resultsPath),
  });
}

main().catch((error: unknown) => {
  if (error instanceof FatalEvalError) {
    console.error(`Eval FAILED: ${error.message}`);
  } else {
    console.error("Eval FAILED:", error);
  }
  process.exitCode = 1;
});
