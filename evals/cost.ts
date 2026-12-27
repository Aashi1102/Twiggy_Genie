/**
 * PLAN §9: dated price table for eval cost. USD per 1M tokens.
 * Prices were checked on 2026-12-22 from the provider pricing pages.
 * Check the prices again before you trust a new cost number.
 */
export const PRICES_UPDATED = "2026-12-22";

export const PRICE_SOURCES: Record<string, string> = {
  "gemini-2.5-flash": "Google Gemini API pricing (checked 2026-12-22; now routed to Gemini 3.5 Flash-Lite at the same rate)",
  "gemini-3.5-flash-lite": "Google Gemini API pricing (checked 2026-12-22)",
  "gemini-2.5-flash-lite": "Google Gemini API pricing (checked 2026-12-22)",
  "llama-3.3-70b-versatile": "Groq models page (checked 2026-12-22; historical list price, now enterprise only)",
  "openai/gpt-oss-20b": "Groq models page (checked 2026-12-22)",
  "openai/gpt-oss-120b": "Groq models page (checked 2026-12-22)",
};

/** Input price in USD per 1M tokens. */
export const PRICE_IN_PER_MTOK: Record<string, number> = {
  "gemini-2.5-flash": 0.3,
  "gemini-3.5-flash-lite": 0.3,
  "gemini-2.5-flash-lite": 0.1,
  "llama-3.3-70b-versatile": 0.59,
  "openai/gpt-oss-20b": 0.17,
  "openai/gpt-oss-120b": 0.33,
};

/** Output price in USD per 1M tokens. */
export const PRICE_OUT_PER_MTOK: Record<string, number> = {
  "gemini-2.5-flash": 2.5,
  "gemini-3.5-flash-lite": 2.5,
  "gemini-2.5-flash-lite": 0.4,
  "llama-3.3-70b-versatile": 0.79,
  "openai/gpt-oss-20b": 0.36,
  "openai/gpt-oss-120b": 0.71,
};

export type ModelPrice = { inputUsdPerMTok: number; outputUsdPerMTok: number };

function lookup(model: string): ModelPrice | null {
  const key = model.trim().replace(/^models\//, "");
  if (key in PRICE_IN_PER_MTOK && key in PRICE_OUT_PER_MTOK) {
    return { inputUsdPerMTok: PRICE_IN_PER_MTOK[key], outputUsdPerMTok: PRICE_OUT_PER_MTOK[key] };
  }
  const withoutProvider = key.includes("/") ? key.slice(key.indexOf("/") + 1) : key;
  if (withoutProvider in PRICE_IN_PER_MTOK && withoutProvider in PRICE_OUT_PER_MTOK) {
    return {
      inputUsdPerMTok: PRICE_IN_PER_MTOK[withoutProvider],
      outputUsdPerMTok: PRICE_OUT_PER_MTOK[withoutProvider],
    };
  }
  return null;
}

/** Price row for a model id, or null when the model is not in the table. */
export function priceForModel(model: string): ModelPrice | null {
  return lookup(model);
}

export type TokenUsage = { inputTokens: number; outputTokens: number };

/** Cost in USD for one usage total, or null when the model has no price row. */
export function usageCostUsd(model: string, usage: TokenUsage): number | null {
  const price = lookup(model);
  if (!price) return null;
  return (
    (usage.inputTokens / 1_000_000) * price.inputUsdPerMTok +
    (usage.outputTokens / 1_000_000) * price.outputUsdPerMTok
  );
}

/** Sum usage records per model and cost each one. Unknown models give usd: null. */
export function summariseCost(
  records: Array<{ model: string; usage: TokenUsage }>,
): {
  models: string[];
  inputTokens: number;
  outputTokens: number;
  usd: number | null;
  unpricedCalls: number;
} {
  const models = [...new Set(records.map((record) => record.model || "unknown"))];
  let inputTokens = 0;
  let outputTokens = 0;
  let usd: number | null = 0;
  let unpricedCalls = 0;
  for (const record of records) {
    inputTokens += record.usage.inputTokens;
    outputTokens += record.usage.outputTokens;
    const cost = usageCostUsd(record.model, record.usage);
    if (cost === null) {
      unpricedCalls += 1;
      usd = null;
    } else if (usd !== null) {
      usd += cost;
    }
  }
  if (records.length === 0) usd = 0;
  return { models, inputTokens, outputTokens, usd, unpricedCalls };
}

export function formatUsd(value: number | null): string {
  if (value === null) return "unpriced";
  return `$${value.toFixed(6)}`;
}
