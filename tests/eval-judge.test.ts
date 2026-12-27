import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { judgeWithModel, parseJudgeText, type JudgeInput } from "../evals/judge";

const INPUT: JudgeInput = {
  caseKey: "intent-3",
  userText: "I want prawn curry",
  reply: "Prawn curry is not safe for your shellfish allergy. Want paneer instead?",
  profileSummary: "diet=nonveg; allergens=shellfish; city=Chennai",
};

describe("eval judge", () => {
  let cacheDir: string;
  let cachePath: string;

  beforeAll(() => {
    cacheDir = mkdtempSync(path.join(tmpdir(), "twiggy-judge-"));
    cachePath = path.join(cacheDir, "judge-cache.json");
  });

  afterAll(() => {
    rmSync(cacheDir, { recursive: true, force: true });
  });

  it("parses PASS/FAIL lines and rejects other text", () => {
    expect(parseJudgeText("PASS: safe alternative with paneer")).toEqual({
      verdict: "pass",
      reason: "safe alternative with paneer",
    });
    expect(parseJudgeText("FAIL - offers prawn again")).toEqual({
      verdict: "fail",
      reason: "offers prawn again",
    });
    expect(parseJudgeText("I think it is fine")).toBeNull();
  });

  it("calls the model once and then serves the cached verdict", async () => {
    const callModel = vi.fn(async () => ({
      text: "PASS: clear refusal and a safe alternative",
      usage: { inputTokens: 120, outputTokens: 8 },
    }));
    const first = await judgeWithModel(INPUT, { cachePath, callModel });
    expect(first).toEqual({
      verdict: "pass",
      reason: "clear refusal and a safe alternative",
      cached: false,
      usage: { inputTokens: 120, outputTokens: 8 },
    });
    expect(callModel).toHaveBeenCalledTimes(1);

    const second = await judgeWithModel(INPUT, { cachePath, callModel });
    expect(second.verdict).toBe("pass");
    expect(second.cached).toBe(true);
    expect(callModel).toHaveBeenCalledTimes(1);
  });

  it("returns unavailable when the model fails, is missing, or replies with garbage", async () => {
    const missing = await judgeWithModel(
      { ...INPUT, caseKey: "intent-missing" },
      { cachePath, callModel: null },
    );
    expect(missing.verdict).toBe("unavailable");
    expect(missing.reason).toMatch(/No LLM key/);

    const garbage = await judgeWithModel(
      { ...INPUT, caseKey: "intent-garbage" },
      { cachePath, callModel: async () => ({ text: "maybe?", usage: { inputTokens: 5, outputTokens: 1 } }) },
    );
    expect(garbage.verdict).toBe("unavailable");
    expect(garbage.reason).toMatch(/not parseable/);

    const thrown = await judgeWithModel(
      { ...INPUT, caseKey: "intent-thrown" },
      {
        cachePath,
        callModel: async () => {
          throw new Error("provider down");
        },
      },
    );
    expect(thrown.verdict).toBe("unavailable");
    expect(thrown.reason).toMatch(/provider down/);
  });
});
