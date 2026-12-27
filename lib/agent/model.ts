import { google } from "@ai-sdk/google";
import { groq } from "@ai-sdk/groq";
import type { LanguageModel } from "ai";

export class AgentModelNotConfiguredError extends Error {
  constructor() {
    super(
      "No LLM provider key is set. Set GOOGLE_GENERATIVE_AI_API_KEY, or GROQ_API_KEY as fallback.",
    );
    this.name = "AgentModelNotConfiguredError";
  }
}

/** True when at least one provider key is present. */
export function hasAgentModel(): boolean {
  return Boolean(
    process.env.GOOGLE_GENERATIVE_AI_API_KEY?.trim() || process.env.GROQ_API_KEY?.trim(),
  );
}

/** The model id that getAgentModel() will use, for cost reporting. */
export function getAgentModelName(): string {
  if (process.env.GOOGLE_GENERATIVE_AI_API_KEY?.trim()) {
    return process.env.LLM_MODEL?.trim() || "gemini-3.5-flash-lite";
  }
  if (process.env.GROQ_API_KEY?.trim()) {
    return process.env.GROQ_MODEL?.trim() || "openai/gpt-oss-120b";
  }
  return process.env.LLM_MODEL?.trim() || "gemini-3.5-flash-lite";
}

/** Gemini is the default; Groq is the fallback. Model ids come from env (PLAN §1). */
export function getAgentModel(): LanguageModel {
  if (process.env.GOOGLE_GENERATIVE_AI_API_KEY?.trim()) {
    return google(getAgentModelName());
  }
  if (process.env.GROQ_API_KEY?.trim()) {
    return groq(getAgentModelName());
  }
  throw new AgentModelNotConfiguredError();
}
