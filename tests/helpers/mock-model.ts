import type { LanguageModel } from "ai";
import { MockLanguageModelV4, convertArrayToReadableStream } from "ai/test";

export type ScriptStep =
  | { type: "text"; text: string }
  | { type: "tool"; name: string; input: Record<string, unknown> };

const USAGE = {
  inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 5, text: 5, reasoning: 0 },
};

export type ScriptedModelOptions = {
  /** Observes every model call, for example to read the system prompt. */
  onCall?: (call: { prompt: unknown }) => void;
};

/** A mock model that replays the scripted steps in order (one step per call). */
export function scriptedModel(steps: ScriptStep[], options: ScriptedModelOptions = {}): LanguageModel {
  let index = 0;
  let callCounter = 0;
  const model = new MockLanguageModelV4({
    doStream: async (callOptions: any): Promise<any> => {
      options.onCall?.({ prompt: callOptions?.prompt });
      const step = steps[Math.min(index, steps.length - 1)];
      index += 1;
      const parts: any[] =
        step.type === "text"
          ? [
              { type: "text-start", id: "t1" },
              { type: "text-delta", id: "t1", delta: step.text },
              { type: "text-end", id: "t1" },
              {
                type: "finish",
                finishReason: { unified: "stop", raw: "stop" },
                usage: USAGE,
              },
            ]
          : [
              {
                type: "tool-call",
                toolCallId: `call_${++callCounter}`,
                toolName: step.name,
                input: JSON.stringify(step.input),
              },
              {
                type: "finish",
                finishReason: { unified: "tool-calls", raw: "tool-calls" },
                usage: USAGE,
              },
            ];
      return { stream: convertArrayToReadableStream(parts) };
    },
  });
  return model as unknown as LanguageModel;
}

/** A model that fails if it is called. Used to prove the server answered without the model. */
export function modelThatMustNotBeCalled(): LanguageModel {
  const model = new MockLanguageModelV4({
    doStream: async (): Promise<any> => {
      throw new Error("The model must not be called on this turn.");
    },
  });
  return model as unknown as LanguageModel;
}
