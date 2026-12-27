"use client";

import { useEffect, useRef, useState } from "react";
import type {
  AgentEvent,
  CartPayload,
  ChatOrder,
  ChatPreview,
  ChatState,
  StoredMessage,
  ToolTraceEntry,
} from "../lib/agent/types";
import { CartPanel } from "./CartPanel";
import { Logo } from "./Logo";
import { OrderTracker } from "./OrderTracker";
import { PreviewCard } from "./PreviewCard";
import { ToolTrace } from "./ToolTrace";
import type { WeatherPick } from "../lib/weather";

type ChatMessage = {
  id: string;
  role: "user" | "assistant";
  text: string;
  trace: ToolTraceEntry[];
  preview: ChatPreview | null;
  order: ChatOrder | null;
};

function toView(message: StoredMessage): ChatMessage {
  return {
    id: message.id,
    role: message.role,
    text: message.text,
    trace: message.toolTrace ?? [],
    preview: message.preview,
    order: message.order,
  };
}

const TERMINAL_ORDER_STATUSES = new Set(["DELIVERED", "CANCELLED"]);

// PLAN §10.5: time-of-day greeting and meal picks from the local clock.
type MealSlot = "breakfast" | "lunch" | "evening" | "dinner";

function mealSlotForHour(hour: number): MealSlot {
  if (hour >= 5 && hour < 11) return "breakfast";
  if (hour >= 11 && hour < 16) return "lunch";
  if (hour >= 16 && hour < 19) return "evening";
  return "dinner";
}

const MEAL_GREETING: Record<MealSlot, string> = {
  breakfast: "Good morning",
  lunch: "Good afternoon",
  evening: "Good evening",
  dinner: "Good evening",
};

const MEAL_LABEL: Record<MealSlot, string> = {
  breakfast: "breakfast",
  lunch: "lunch",
  evening: "evening snack",
  dinner: "dinner",
};

type WeatherView = {
  emoji: string;
  line: string;
  pick: WeatherPick | null;
};

const DEFAULT_PICKS = [
  { emoji: "🌶️", text: "Something spicy under ₹300" },
  { emoji: "🧀", text: "Paneer curry under ₹400" },
  { emoji: "🥞", text: "Mysore Masala Dosa from Chaat Hub 1" },
];

const MEAL_PICKS: Record<MealSlot, Array<{ emoji: string; text: string }>> = {
  breakfast: [
    { emoji: "🥞", text: "Idli Sambar breakfast under ₹200" },
    { emoji: "🍳", text: "Aloo Paratha breakfast under ₹200" },
    { emoji: "🌶️", text: "Something spicy under ₹300" },
  ],
  lunch: [
    { emoji: "🍛", text: "Chole Bhature for lunch under ₹300" },
    { emoji: "🧀", text: "Kadai Paneer under ₹400" },
    { emoji: "🍜", text: "Veg Hakka Noodles under ₹300" },
  ],
  evening: [
    { emoji: "🌶️", text: "Something spicy under ₹300" },
    { emoji: "🥟", text: "Chilli Paneer evening snack under ₹300" },
    { emoji: "🍮", text: "Gulab Jamun dessert under ₹150" },
  ],
  dinner: [
    { emoji: "🧀", text: "Kadai Paneer for dinner under ₹400" },
    { emoji: "🍛", text: "Chole Bhature for dinner under ₹300" },
    { emoji: "🌶️", text: "Something spicy under ₹300" },
  ],
};

// Minimal Web Speech API types (the DOM lib does not ship SpeechRecognition yet).
type SpeechResult = { isFinal: boolean; 0?: { transcript?: string } };
type SpeechResultEvent = { resultIndex: number; results: ArrayLike<SpeechResult> };
type SpeechErrorEvent = { error: string };
type SpeechRecognitionLike = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  start: () => void;
  stop: () => void;
  abort: () => void;
  onresult: ((event: SpeechResultEvent) => void) | null;
  onerror: ((event: SpeechErrorEvent) => void) | null;
  onend: (() => void) | null;
};
type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function getSpeechRecognition(): SpeechRecognitionCtor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

// Genie is a girl. Prefer a soft female English voice from the browser's voice list.
const FEMALE_VOICE_HINTS = [
  "female",
  "woman",
  "heera",
  "neerja",
  "swara",
  "aria",
  "zira",
  "jenny",
  "samantha",
  "karen",
  "moira",
  "tessa",
  "fiona",
  "victoria",
  "serena",
  "amelie",
  "joanna",
  "salli",
  "kendra",
  "kimberly",
  "ivy",
  "ruth",
  "michelle",
  "sonia",
  "libby",
  "natasha",
  "clara",
  "emma",
  "ava",
  "danielle",
  "hazel",
  "susan",
];

const MALE_VOICE_HINTS = [
  "male",
  "david",
  "mark",
  "ravi",
  "prabhat",
  "george",
  "guy",
  "daniel",
  "alex",
  "fred",
  "thomas",
  "james",
  "ryan",
  "oliver",
  "hemant",
  "madhur",
  "matthew",
  "brian",
  "christopher",
  "eric",
  "roger",
  "tony",
  "william",
  "liam",
];

function isMaleVoice(voice: SpeechSynthesisVoice): boolean {
  const name = voice.name.toLowerCase();
  if (name.includes("female")) return false;
  return MALE_VOICE_HINTS.some((hint) => name.includes(hint));
}

function pickSoftFemaleVoice(voices: SpeechSynthesisVoice[]): SpeechSynthesisVoice | undefined {
  const english = voices.filter((v) => v.lang.toLowerCase().startsWith("en"));
  const female = english.filter(
    (v) => FEMALE_VOICE_HINTS.some((hint) => v.name.toLowerCase().includes(hint)) && !isMaleVoice(v),
  );
  const pool = female.length > 0 ? female : english.filter((v) => !isMaleVoice(v));
  return (
    pool.find((v) => /^en[-_]in\b/i.test(v.lang)) ??
    pool.find((v) => /natural|neural|online/i.test(v.name) && /^en[-_](in|gb|us|au)\b/i.test(v.lang)) ??
    pool.find((v) => /^en[-_](gb|us|au)\b/i.test(v.lang)) ??
    pool[0]
  );
}

const STATUS_MESSAGE: Record<string, string> = {
  PLACED: "Your order is placed.",
  ACCEPTED: "The restaurant accepted your order.",
  PREPARING: "Your order is being prepared.",
  OUT_FOR_DELIVERY: "Your order is out for delivery.",
  DELIVERED: "Your order was delivered. Enjoy!",
  CANCELLED: "Your order was cancelled.",
};

/** The latest tracked order in the chat, if it is still active. */
function latestLiveOrderId(messages: StoredMessage[]): string | null {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const order = messages[i].order;
    if (!order) continue;
    return TERMINAL_ORDER_STATUSES.has(order.status) ? null : order.id;
  }
  return null;
}

function statusByOrderId(messages: StoredMessage[]): Record<string, string> {
  const map: Record<string, string> = {};
  for (const message of messages) {
    if (message.order) map[message.order.id] = message.order.status;
  }
  return map;
}

export function Chat({
  initial,
  initialCart,
  configured,
  user,
  profileSummary,
}: {
  initial: ChatState;
  initialCart: CartPayload | null;
  configured: boolean;
  user: { email: string };
  profileSummary: string;
}) {
  const [conversationId, setConversationId] = useState<string | null>(initial.conversationId);
  const [messages, setMessages] = useState<ChatMessage[]>(() => initial.messages.map(toView));
  const [cart, setCart] = useState<CartPayload | null>(initialCart);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [liveOrderId, setLiveOrderId] = useState<string | null>(() =>
    latestLiveOrderId(initial.messages),
  );
  const statusRef = useRef<Record<string, string>>(statusByOrderId(initial.messages));
  const listRef = useRef<HTMLDivElement>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const voicesRef = useRef<SpeechSynthesisVoice[]>([]);
  const [speechSupported, setSpeechSupported] = useState(false);
  const [ttsSupported, setTtsSupported] = useState(false);
  const [listening, setListening] = useState(false);
  const [speakReplies, setSpeakReplies] = useState(false);
  // Read the clock after mount so server and browser HTML match on first render.
  const [mealSlot, setMealSlot] = useState<MealSlot | null>(null);
  const [weather, setWeather] = useState<WeatherView | null>(null);

  useEffect(() => {
    setMealSlot(mealSlotForHour(new Date().getHours()));
  }, []);

  // Weather line for the empty state: the profile city comes from /api/weather (Open-Meteo).
  useEffect(() => {
    let cancelled = false;
    fetch("/api/weather")
      .then(async (res) =>
        res.ok ? ((await res.json()) as { ok?: boolean; weather?: WeatherView }) : null,
      )
      .then((data) => {
        if (!cancelled && data?.ok && data.weather) setWeather(data.weather);
      })
      .catch(() => {
        // Hide the weather line when the service is down.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
  }, [messages, busy]);

  // Voice input and spoken replies run only in the browser (Web Speech API).
  useEffect(() => {
    setSpeechSupported(getSpeechRecognition() !== null);
    setTtsSupported(
      typeof window !== "undefined" &&
        "speechSynthesis" in window &&
        typeof SpeechSynthesisUtterance !== "undefined",
    );
    const synth = typeof window !== "undefined" && "speechSynthesis" in window ? window.speechSynthesis : null;
    const loadVoices = () => {
      voicesRef.current = synth?.getVoices() ?? [];
    };
    loadVoices();
    synth?.addEventListener("voiceschanged", loadVoices);
    return () => {
      synth?.removeEventListener("voiceschanged", loadVoices);
      recognitionRef.current?.abort();
      synth?.cancel();
    };
  }, []);

  function speak(text: string) {
    const clean = text.trim();
    if (!clean || !("speechSynthesis" in window) || typeof SpeechSynthesisUtterance === "undefined") {
      return;
    }
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(clean);
    const voices = voicesRef.current.length
      ? voicesRef.current
      : window.speechSynthesis.getVoices();
    const voice = pickSoftFemaleVoice(voices);
    if (voice) {
      utterance.voice = voice;
      utterance.lang = voice.lang;
    } else {
      utterance.lang = "en-IN";
    }
    // Soft and calm: a little slower, a little higher, slightly quieter.
    utterance.pitch = 1.08;
    utterance.rate = 0.95;
    utterance.volume = 0.95;
    window.speechSynthesis.speak(utterance);
  }

  function stopListening() {
    recognitionRef.current?.stop();
    setListening(false);
  }

  function startListening() {
    const Recognition = getSpeechRecognition();
    if (!Recognition || busy || listening) return;
    if ("speechSynthesis" in window) window.speechSynthesis.cancel();

    const recognition = new Recognition();
    recognition.lang = "en-IN";
    recognition.continuous = false;
    recognition.interimResults = true;
    const base = input.trim() ? `${input.trimEnd()} ` : "";
    let finalText = "";

    recognition.onresult = (event) => {
      let interim = "";
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const result = event.results[i];
        const text = result[0]?.transcript ?? "";
        if (result.isFinal) finalText += text;
        else interim += text;
      }
      setInput(base + finalText + interim);
    };
    recognition.onerror = (event) => {
      setListening(false);
      if (event.error === "not-allowed" || event.error === "service-not-allowed") {
        setError("Microphone access is blocked. Allow it in the browser settings and try again.");
      } else if (event.error === "no-speech") {
        setError("I did not hear anything. Try the mic again.");
      } else if (event.error !== "aborted") {
        setError("Voice input stopped. Try the mic again.");
      }
    };
    recognition.onend = () => {
      setListening(false);
      recognitionRef.current = null;
    };

    try {
      setError(null);
      recognitionRef.current = recognition;
      recognition.start();
      setListening(true);
    } catch {
      recognitionRef.current = null;
      setListening(false);
      setError("Voice input could not start. Try the mic again.");
    }
  }

  function toggleSpeakReplies() {
    const next = !speakReplies;
    setSpeakReplies(next);
    if (!next && "speechSynthesis" in window) window.speechSynthesis.cancel();
  }

  function trackLiveOrder(order: ChatOrder | null) {
    if (!order) return;
    statusRef.current[order.id] = order.status;
    if (TERMINAL_ORDER_STATUSES.has(order.status)) {
      setLiveOrderId((current) => (current === order.id ? null : current));
    } else {
      setLiveOrderId(order.id);
    }
  }

  // PLAN §8.5 (G3): live status updates over SSE while an order is active.
  useEffect(() => {
    if (!liveOrderId) return;
    const source = new EventSource(`/api/orders/${encodeURIComponent(liveOrderId)}/stream`);

    const applyOrder = (order: ChatOrder, announce: boolean) => {
      const previous = statusRef.current[order.id] ?? "";
      statusRef.current[order.id] = order.status;
      setMessages((prev) =>
        prev.map((msg) => (msg.order && msg.order.id === order.id ? { ...msg, order } : msg)),
      );
      if (announce && order.status !== previous) {
        const text = STATUS_MESSAGE[order.status] ?? `Your order is now ${order.status}.`;
        setMessages((prev) => [
          ...prev,
          {
            id: `o-${order.id}-${order.status}-${Date.now()}`,
            role: "assistant",
            text,
            trace: [],
            preview: null,
            order: null,
          },
        ]);
      }
      if (TERMINAL_ORDER_STATUSES.has(order.status)) {
        source.close();
        setLiveOrderId((current) => (current === order.id ? null : current));
      }
    };

    source.addEventListener("order", (event) => {
      try {
        applyOrder(JSON.parse((event as MessageEvent).data) as ChatOrder, false);
      } catch {
        // Ignore a malformed frame; the next poll will send a fresh one.
      }
    });
    source.addEventListener("status", (event) => {
      try {
        const data = JSON.parse((event as MessageEvent).data) as { order?: ChatOrder };
        if (data.order) applyOrder(data.order, true);
      } catch {
        // Ignore a malformed frame.
      }
    });
    source.addEventListener("error", (event) => {
      const data = (event as MessageEvent).data;
      if (typeof data === "string" && data.includes("order_not_found")) {
        source.close();
        setLiveOrderId((current) => (current === liveOrderId ? null : current));
      }
      // Other errors are network drops: EventSource reconnects on its own.
    });

    return () => source.close();
  }, [liveOrderId]);

  async function send(text: string) {
    const message = text.trim();
    if (!message || busy) return;

    if (recognitionRef.current) {
      recognitionRef.current.stop();
      recognitionRef.current = null;
      setListening(false);
    }
    setError(null);
    setInput("");
    setBusy(true);

    const stamp = Date.now();
    const assistantId = `a-${stamp}`;
    setMessages((prev) => [
      ...prev,
      { id: `u-${stamp}`, role: "user", text: message, trace: [], preview: null, order: null },
      { id: assistantId, role: "assistant", text: "", trace: [], preview: null, order: null },
    ]);

    const patchAssistant = (update: (msg: ChatMessage) => ChatMessage) => {
      setMessages((prev) => prev.map((msg) => (msg.id === assistantId ? update(msg) : msg)));
    };

    const handleEvent = (event: AgentEvent) => {
      switch (event.type) {
        case "conversation":
          setConversationId(event.conversationId);
          break;
        case "text":
          patchAssistant((msg) => ({ ...msg, text: msg.text + event.delta }));
          break;
        case "tool":
          patchAssistant((msg) => ({ ...msg, trace: [...msg.trace, event.entry] }));
          break;
        case "cart":
          setCart(event.cart);
          break;
        case "preview":
          patchAssistant((msg) => ({ ...msg, preview: event.preview }));
          break;
        case "order":
          patchAssistant((msg) => ({ ...msg, order: event.order }));
          trackLiveOrder(event.order);
          break;
        case "done":
          patchAssistant((msg) => ({
            ...msg,
            text: event.result.reply,
            trace: event.result.trace,
            preview: event.result.preview,
            order: event.result.order ?? msg.order,
          }));
          setCart(event.result.cart);
          if (event.result.order) trackLiveOrder(event.result.order);
          if (speakReplies) speak(event.result.reply);
          break;
        case "error":
          setError(event.message);
          break;
      }
    };

    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ message, conversationId }),
      });
      if (!res.ok || !res.body) {
        const data = (await res.json().catch(() => null)) as { message?: string } | null;
        throw new Error(data?.message ?? "The chat request failed.");
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let newline = buffer.indexOf("\n");
        while (newline >= 0) {
          const line = buffer.slice(0, newline).trim();
          buffer = buffer.slice(newline + 1);
          if (line) handleEvent(JSON.parse(line) as AgentEvent);
          newline = buffer.indexOf("\n");
        }
      }
      if (buffer.trim()) handleEvent(JSON.parse(buffer) as AgentEvent);
    } catch (err) {
      const messageText = err instanceof Error ? err.message : "Something went wrong.";
      setError(messageText);
      patchAssistant((msg) =>
        msg.text
          ? msg
          : { ...msg, text: "I could not answer that just now. Please try again." },
      );
    } finally {
      setBusy(false);
    }
  }

  async function logout() {
    await fetch("/api/auth/logout", { method: "POST" });
    window.location.href = "/login";
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <a className="brand" href="/chat">
          <Logo size={28} />
          Twiggy Genie
        </a>
        <div className="topbar-right">
          <span className="profile-pill" title={profileSummary}>
            {profileSummary}
          </span>
          <a href="/profile" className="topbar-link">
            Profile
          </a>
          <button type="button" className="link-button" onClick={logout}>
            Log out
          </button>
        </div>
      </header>

      <div className="chat-layout">
        <main className="chat-main">
          <div className="messages" ref={listRef}>
            {messages.length === 0 && (
              <div className="empty-state">
                <div className="empty-emoji" aria-hidden="true">
                  <span>🍛</span>
                  <span>🥗</span>
                  <span>🍜</span>
                  <span>🍕</span>
                </div>
                <h1>
                  {mealSlot ? `${MEAL_GREETING[mealSlot]}! ` : ""}What are you in the mood for?
                </h1>
                {mealSlot && (
                  <p className="meal-hint">It is {MEAL_LABEL[mealSlot]} time. Here are some picks.</p>
                )}
                {weather && (
                  <p className="weather-line">
                    <span aria-hidden="true">{weather.emoji}</span> {weather.line}{" "}
                    <a href="https://open-meteo.com/" target="_blank" rel="noreferrer">
                      Open-Meteo
                    </a>
                  </p>
                )}
                <p className="muted">Signed in as {user.email}.</p>
                <p>
                  Tell Genie what you feel like eating. It checks your diet and allergens, shows
                  a preview, and places the order only after you say yes.
                </p>
                <div className="suggestions">
                  {[
                    ...(mealSlot ? MEAL_PICKS[mealSlot] : DEFAULT_PICKS),
                    ...(weather?.pick ? [weather.pick] : []),
                  ].map(({ emoji, text }) => (
                    <button
                      key={text}
                      type="button"
                      className="suggestion"
                      disabled={busy || !configured}
                      onClick={() => void send(text)}
                    >
                      <span aria-hidden="true">{emoji}</span> {text}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {messages.map((msg) => (
              <article key={msg.id} className={`bubble ${msg.role}`}>
                {msg.role === "assistant" && (
                  <span className="bubble-author">
                    <Logo size={16} />
                    Genie
                  </span>
                )}
                {msg.text && <p className="bubble-text">{msg.text}</p>}
                {msg.role === "assistant" && msg.trace.length > 0 && (
                  <ToolTrace entries={msg.trace} />
                )}
                {msg.preview && <PreviewCard preview={msg.preview} />}
                {msg.order && <OrderTracker order={msg.order} />}
                {msg.role === "assistant" &&
                  busy &&
                  !msg.text &&
                  msg.trace.length === 0 &&
                  !msg.preview &&
                  !msg.order && <p className="muted">Thinking…</p>}
              </article>
            ))}
          </div>

          {error && <p className="error banner">{error}</p>}
          {!configured && (
            <p className="warning banner">
              The LLM key is not set. Add GOOGLE_GENERATIVE_AI_API_KEY (or GROQ_API_KEY) to .env
              and restart.
            </p>
          )}

          <div className="composer-wrap">
            <form
              className="composer"
              onSubmit={(event) => {
                event.preventDefault();
                void send(input);
              }}
            >
              <textarea
                value={input}
                onChange={(event) => setInput(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.shiftKey) {
                    event.preventDefault();
                    void send(input);
                  }
                }}
                placeholder='Say what you want to eat — for example "something spicy under ₹300"'
                rows={2}
                disabled={busy || !configured}
              />
              {speechSupported && (
                <button
                  type="button"
                  className={`mic-button${listening ? " listening" : ""}`}
                  onClick={listening ? stopListening : startListening}
                  disabled={busy || !configured}
                  aria-label={listening ? "Stop voice input" : "Start voice input"}
                  aria-pressed={listening}
                  title={listening ? "Stop voice input" : "Speak your order"}
                >
                  <svg
                    width="18"
                    height="18"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <rect x="9" y="2" width="6" height="12" rx="3" />
                    <path d="M5 10a7 7 0 0 0 14 0" />
                    <path d="M12 17v5" />
                  </svg>
                </button>
              )}
              <button type="submit" disabled={busy || !configured || !input.trim()}>
                {busy ? "…" : "Send"}
              </button>
            </form>
            <div className="composer-hint">
              {listening ? (
                <span className="listening-note">Listening… speak now</span>
              ) : (
                <span>Enter to send · Shift+Enter for a new line</span>
              )}
              {ttsSupported && (
                <button
                  type="button"
                  className={`voice-toggle${speakReplies ? " on" : ""}`}
                  onClick={toggleSpeakReplies}
                  aria-pressed={speakReplies}
                  title="Read Genie replies aloud"
                >
                  <svg
                    width="14"
                    height="14"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M11 5 6 9H2v6h4l5 4V5Z" />
                    <path d="M15.5 8.5a5 5 0 0 1 0 7" />
                    <path d="M19 5a9 9 0 0 1 0 14" />
                  </svg>
                  {speakReplies ? "Spoken replies on" : "Spoken replies off"}
                </button>
              )}
            </div>
          </div>
        </main>

        <aside className="chat-side">
          <CartPanel cart={cart} />
        </aside>
      </div>
    </div>
  );
}
