/**
 * Order status simulator (PLAN §4).
 * Statuses advance with elapsed time. No timer or worker: status is derived on read.
 * ORDER_SIM_SPEED=1 is real demo timing; 0.05 is 20x faster for evals.
 */

export const ORDER_STATUSES = [
  "PLACED",
  "ACCEPTED",
  "PREPARING",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
  "CANCELLED",
] as const;

export type OrderStatus = (typeof ORDER_STATUSES)[number];
export type TimelineStatus = Exclude<OrderStatus, "CANCELLED">;

/** Seconds after placement, at speed 1. Real time offset = offsetSeconds * speed. */
export const ORDER_TIMELINE: ReadonlyArray<{ status: TimelineStatus; offsetSeconds: number }> = [
  { status: "PLACED", offsetSeconds: 0 },
  { status: "ACCEPTED", offsetSeconds: 20 },
  { status: "PREPARING", offsetSeconds: 60 },
  { status: "OUT_FOR_DELIVERY", offsetSeconds: 180 },
  { status: "DELIVERED", offsetSeconds: 360 },
];

export const DEFAULT_SIM_SPEED = 1;
const MAX_SIM_SPEED = 1000;

/** Parse a sim speed value. Bad or missing values fall back to 1. */
export function parseSimSpeed(raw: string | undefined | null): number {
  if (raw === undefined || raw === null || raw.trim() === "") return DEFAULT_SIM_SPEED;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) return DEFAULT_SIM_SPEED;
  return Math.min(value, MAX_SIM_SPEED);
}

export function currentSimSpeed(): number {
  return parseSimSpeed(process.env.ORDER_SIM_SPEED);
}

export function statusIndex(status: OrderStatus): number {
  if (status === "CANCELLED") return -1;
  return ORDER_TIMELINE.findIndex((step) => step.status === status);
}

/** Status reached at `now` for an order placed at `placedAt`. Never returns CANCELLED. */
export function deriveStatus(
  placedAt: Date,
  now: Date,
  speed: number = currentSimSpeed(),
): TimelineStatus {
  const effectiveSpeed = parseSimSpeed(String(speed));
  const elapsedSeconds = Math.max(0, (now.getTime() - placedAt.getTime()) / 1000);
  const scaled = elapsedSeconds / effectiveSpeed;
  let reached: TimelineStatus = ORDER_TIMELINE[0].status;
  for (const step of ORDER_TIMELINE) {
    if (scaled >= step.offsetSeconds) reached = step.status;
  }
  return reached;
}

/**
 * Statuses strictly after `current` up to and including `derived`.
 * Empty when nothing new was reached, when `derived` is not ahead, or for a cancelled order.
 */
export function nextStatuses(current: OrderStatus, derived: TimelineStatus): TimelineStatus[] {
  if (current === "CANCELLED") return [];
  const from = statusIndex(current);
  const to = statusIndex(derived);
  if (to <= from) return [];
  return ORDER_TIMELINE.slice(from + 1, to + 1).map((step) => step.status);
}

export function canCancelStatus(status: OrderStatus): boolean {
  return status === "PLACED" || status === "ACCEPTED";
}

/** Real time at which a status is reached (capped to the timeline). */
export function statusReachedAt(
  placedAt: Date,
  status: TimelineStatus,
  speed: number = currentSimSpeed(),
): Date {
  const effectiveSpeed = parseSimSpeed(String(speed));
  const step = ORDER_TIMELINE.find((item) => item.status === status) ?? ORDER_TIMELINE[0];
  return new Date(placedAt.getTime() + step.offsetSeconds * effectiveSpeed * 1000);
}

/** Display timestamp for the promised delivery ETA. Not scaled by sim speed. */
export function promisedEtaAt(placedAt: Date, etaMinutes: number): Date {
  return new Date(placedAt.getTime() + Math.max(0, etaMinutes) * 60_000);
}
