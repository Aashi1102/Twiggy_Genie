import { describe, expect, it } from "vitest";
import { asksToCancel, classifyReply } from "../lib/agent/affirmative";

describe("classifyReply (pure affirmative / negative / other)", () => {
  it("treats plain and polite yes phrases as affirmative", () => {
    for (const text of [
      "yes",
      "Yes, please place it.",
      "ok go ahead",
      "confirm",
      "haan",
      "haan place karo",
      "haan bhej do",
      "haan bilkul",
      "chal bhej de",
      "theek hai, place the order",
      "sure, thanks",
    ]) {
      expect(classifyReply(text), text).toBe("affirmative");
    }
  });

  it("treats edits and vague messages as other, not yes", () => {
    for (const text of [
      "yes but make it two",
      "yes, make it two",
      "make it two",
      "please",
      "",
      "no peanuts",
      "wait, add a drink",
      "yes and swap the paneer",
    ]) {
      expect(classifyReply(text), text).toBe("other");
    }
  });

  it("treats plain no phrases as negative", () => {
    for (const text of [
      "no",
      "No thanks",
      "cancel",
      "nahi",
      "wait",
      "don't place it",
      "nahi cancel karo",
      "nahi chahiye",
      "rehne do",
      "nahi rehne do",
      "bilkul nahi",
    ]) {
      expect(classifyReply(text), text).toBe("negative");
    }
  });
});

describe("asksToCancel", () => {
  it("detects explicit cancel or stop requests", () => {
    expect(asksToCancel("cancel my order")).toBe(true);
    expect(asksToCancel("stop the order please")).toBe(true);
    expect(asksToCancel("nahi, cancel karo")).toBe(true);
    expect(asksToCancel("order mat bhej")).toBe(true);
  });

  it("does not fire on unrelated text", () => {
    expect(asksToCancel("what is on the menu?")).toBe(false);
    expect(asksToCancel("track my order")).toBe(false);
    expect(asksToCancel("something spicy under 300")).toBe(false);
  });
});
