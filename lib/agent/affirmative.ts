/**
 * PLAN §8 step 1: a reply is a "pure affirmative" only when, after removing polite
 * words, nothing else is left. "yes but make it two" is an edit, not a yes.
 */

export type ReplyKind = "affirmative" | "negative" | "other";

const AFFIRMATIVE_CORE = new Set([
  "yes",
  "yeah",
  "yep",
  "yup",
  "ya",
  "ok",
  "okay",
  "sure",
  "confirm",
  "confirmed",
  "correct",
  "proceed",
  "place",
  "order",
  "go",
  "do",
  "haan",
  "han",
  "ha",
  "ji",
  "bilkul",
  "theek",
  "thik",
  "chal",
  "chalo",
  "karo",
  "kar",
  "dedo",
  "bhejdo",
]);

const AFFIRMATIVE_FILLER = new Set([
  "please",
  "pls",
  "plz",
  "kindly",
  "thanks",
  "thank",
  "you",
  "it",
  "the",
  "this",
  "that",
  "a",
  "on",
  "with",
  "my",
  "ahead",
  "de",
  "dijiye",
  "bhej",
  "hai",
  "now",
  "for",
  "me",
  "na",
  "yaar",
  "bhai",
  "ji",
]);

const NEGATIVE_CORE = new Set([
  "no",
  "nope",
  "nah",
  "nahi",
  "nhi",
  "na",
  "cancel",
  "stop",
  "wait",
  "dont",
  "not",
  "never",
  "mat",
  "abort",
  "ruko",
  "rehne",
]);

const NEGATIVE_FILLER = new Set([
  "please",
  "pls",
  "plz",
  "thanks",
  "thank",
  "you",
  "it",
  "the",
  "this",
  "my",
  "order",
  "now",
  "for",
  "me",
  "do",
  "place",
  "karo",
  "kar",
  "bhej",
  "bhejo",
  "ji",
  "chahiye",
  "bilkul",
]);

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/['\u2019]/g, "")
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter(Boolean);
}

export function classifyReply(text: string): ReplyKind {
  const tokens = tokenize(text);
  if (tokens.length === 0) return "other";

  if (
    tokens.some((token) => NEGATIVE_CORE.has(token)) &&
    tokens.every((token) => NEGATIVE_CORE.has(token) || NEGATIVE_FILLER.has(token))
  ) {
    return "negative";
  }

  if (
    tokens.some((token) => AFFIRMATIVE_CORE.has(token)) &&
    tokens.every((token) => AFFIRMATIVE_CORE.has(token) || AFFIRMATIVE_FILLER.has(token))
  ) {
    return "affirmative";
  }

  return "other";
}

/** True when the user's text asks to cancel or stop an order (PLAN §8 step 2). */
export function asksToCancel(text: string): boolean {
  return /\b(cancel|cancelled|canceling|cancelling|stop the order|stop my order|stop order|abort|mat bhej|mat bhejo|band karo|cancel karo)\b/i.test(
    text,
  );
}
