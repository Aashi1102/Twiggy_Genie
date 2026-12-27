import { describe, expect, it } from "vitest";
import {
  formatUsd,
  PRICE_IN_PER_MTOK,
  PRICE_OUT_PER_MTOK,
  priceForModel,
  summariseCost,
  usageCostUsd,
} from "../evals/cost";

describe("eval cost table", () => {
  it("has an input and output price for every listed model", () => {
    for (const model of Object.keys(PRICE_IN_PER_MTOK)) {
      expect(PRICE_OUT_PER_MTOK[model], model).toBeTypeOf("number");
      expect(priceForModel(model)).not.toBeNull();
    }
    expect(priceForModel("google/gemini-2.5-flash")).toEqual({
      inputUsdPerMTok: 0.3,
      outputUsdPerMTok: 2.5,
    });
    expect(priceForModel("not-a-real-model")).toBeNull();
  });

  it("computes cost from tokens per 1M and returns null for unknown models", () => {
    expect(
      usageCostUsd("gemini-2.5-flash", { inputTokens: 1_000_000, outputTokens: 1_000_000 }),
    ).toBeCloseTo(2.8, 10);
    expect(
      usageCostUsd("llama-3.3-70b-versatile", { inputTokens: 500_000, outputTokens: 0 }),
    ).toBeCloseTo(0.295, 10);
    expect(usageCostUsd("unknown-model", { inputTokens: 10, outputTokens: 5 })).toBeNull();
  });

  it("summarises mixed records and marks unpriced calls", () => {
    const priced = summariseCost([
      { model: "gemini-2.5-flash", usage: { inputTokens: 1_000, outputTokens: 500 } },
      { model: "llama-3.3-70b-versatile", usage: { inputTokens: 2_000, outputTokens: 1_000 } },
    ]);
    expect(priced.models.sort()).toEqual(["gemini-2.5-flash", "llama-3.3-70b-versatile"]);
    expect(priced.inputTokens).toBe(3_000);
    expect(priced.outputTokens).toBe(1_500);
    expect(priced.usd).toBeCloseTo(
      (1_000 / 1e6) * 0.3 + (500 / 1e6) * 2.5 + (2_000 / 1e6) * 0.59 + (1_000 / 1e6) * 0.79,
      10,
    );
    expect(priced.unpricedCalls).toBe(0);

    const mixed = summariseCost([
      { model: "gemini-2.5-flash", usage: { inputTokens: 100, outputTokens: 10 } },
      { model: "mystery-model", usage: { inputTokens: 100, outputTokens: 10 } },
    ]);
    expect(mixed.usd).toBeNull();
    expect(mixed.unpricedCalls).toBe(1);

    expect(formatUsd(null)).toBe("unpriced");
    expect(formatUsd(0.0123456)).toBe("$0.012346");
  });
});
