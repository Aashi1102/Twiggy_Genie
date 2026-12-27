/**
 * PLAN §5/§8.5: SSE for live order tracking. The stream sends the first order
 * snapshot, then polls every 2 s, sends a `status` event on each change, sends
 * keep-alive comments, and closes after 55 s or when the order is terminal.
 * A closed stream is fine: the client reconnects and advances on read.
 */
import type { ToolEnvelope } from "./tools";

export const ORDER_STREAM_POLL_MS = 2_000;
export const ORDER_STREAM_MAX_MS = 55_000;

const TERMINAL_STATUSES = new Set(["DELIVERED", "CANCELLED"]);

export type StreamOrder = Record<string, unknown> & { id?: unknown; status?: unknown; events?: unknown };

export type OrderStreamOptions = {
  /** Load the order with the shared track_order tool (advances the simulator on read). */
  loadOrder: () => Promise<ToolEnvelope>;
  /** First snapshot, when the route already loaded it for auth and 404 checks. */
  initial?: ToolEnvelope;
  signal?: AbortSignal;
  pollMs?: number;
  maxDurationMs?: number;
};

function sseFrame(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

function orderKey(order: StreamOrder): string {
  const events = Array.isArray(order.events) ? order.events.length : 0;
  return `${String(order.status ?? "")}|${events}`;
}

function isTerminal(order: StreamOrder): boolean {
  return TERMINAL_STATUSES.has(String(order.status));
}

function wait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, Math.max(0, ms));
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export function buildOrderEventStream(options: OrderStreamOptions): ReadableStream<Uint8Array> {
  const pollMs = options.pollMs ?? ORDER_STREAM_POLL_MS;
  const maxDurationMs = options.maxDurationMs ?? ORDER_STREAM_MAX_MS;
  const { loadOrder, signal } = options;
  const encoder = new TextEncoder();
  let stopped = false;

  return new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false;
      let aborted = signal?.aborted ?? false;
      const onAbort = () => {
        aborted = true;
      };
      if (signal && !aborted) signal.addEventListener("abort", onAbort, { once: true });

      const enqueue = (text: string): void => {
        if (closed || aborted || stopped) return;
        try {
          controller.enqueue(encoder.encode(text));
        } catch {
          closed = true;
        }
      };
      const send = (event: string, data: unknown): void => enqueue(sseFrame(event, data));
      const end = (): void => {
        if (closed) return;
        closed = true;
        try {
          controller.close();
        } catch {
          // The client may have closed the stream already.
        }
      };

      try {
        if (aborted || stopped) return;
        const first = options.initial ?? (await loadOrder());
        if (!first.ok) {
          send("error", { code: first.code, message: first.message });
          return;
        }
        let current = first.order as StreamOrder | undefined;
        if (!current) {
          send("error", { code: "order_not_found", message: "Order not found." });
          return;
        }
        send("order", current);
        let lastKey = orderKey(current);
        if (isTerminal(current)) return;

        const startedAt = Date.now();
        while (!closed && !aborted && !stopped) {
          const remaining = maxDurationMs - (Date.now() - startedAt);
          if (remaining <= 0) break;
          await wait(Math.min(pollMs, remaining), signal);
          if (closed || aborted || stopped) break;

          const next = await loadOrder();
          if (!next.ok) {
            send("error", { code: next.code, message: next.message });
            return;
          }
          const order = next.order as StreamOrder | undefined;
          if (!order) {
            send("error", { code: "order_not_found", message: "Order not found." });
            return;
          }
          const key = orderKey(order);
          if (key !== lastKey) {
            lastKey = key;
            send("status", { status: order.status, order });
          } else {
            enqueue(": keep-alive\n\n");
          }
          if (isTerminal(order)) break;
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : "Tracking stream failed.";
        send("error", { code: "stream_error", message });
      } finally {
        signal?.removeEventListener("abort", onAbort);
        end();
      }
    },
    cancel() {
      stopped = true;
    },
  });
}
