import { describe, expect, it } from "vitest";
import {
  canCancelStatus,
  deriveStatus,
  nextStatuses,
  parseSimSpeed,
  promisedEtaAt,
  statusReachedAt,
  type OrderStatus,
} from "../lib/commerce/simulator";

const T0 = new Date("2026-01-01T10:00:00.000Z");
const at = (seconds: number) => new Date(T0.getTime() + seconds * 1000);

describe("simulator speed parsing", () => {
  it("defaults bad or missing values to 1 and clamps very large values", () => {
    expect(parseSimSpeed(undefined)).toBe(1);
    expect(parseSimSpeed(null)).toBe(1);
    expect(parseSimSpeed("")).toBe(1);
    expect(parseSimSpeed("abc")).toBe(1);
    expect(parseSimSpeed("0")).toBe(1);
    expect(parseSimSpeed("-2")).toBe(1);
    expect(parseSimSpeed("0.05")).toBe(0.05);
    expect(parseSimSpeed("2")).toBe(2);
    expect(parseSimSpeed("99999")).toBe(1000);
  });
});

describe("deriveStatus", () => {
  it("follows PLACED -> ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED at speed 1", () => {
    expect(deriveStatus(T0, T0, 1)).toBe("PLACED");
    expect(deriveStatus(T0, at(19.999), 1)).toBe("PLACED");
    expect(deriveStatus(T0, at(20), 1)).toBe("ACCEPTED");
    expect(deriveStatus(T0, at(59), 1)).toBe("ACCEPTED");
    expect(deriveStatus(T0, at(60), 1)).toBe("PREPARING");
    expect(deriveStatus(T0, at(179), 1)).toBe("PREPARING");
    expect(deriveStatus(T0, at(180), 1)).toBe("OUT_FOR_DELIVERY");
    expect(deriveStatus(T0, at(359), 1)).toBe("OUT_FOR_DELIVERY");
    expect(deriveStatus(T0, at(360), 1)).toBe("DELIVERED");
    expect(deriveStatus(T0, at(9999), 1)).toBe("DELIVERED");
  });

  it("treats a clock before placed_at as PLACED", () => {
    expect(deriveStatus(T0, at(-30), 1)).toBe("PLACED");
  });

  it("runs 20x faster at speed 0.05", () => {
    expect(deriveStatus(T0, at(0.9), 0.05)).toBe("PLACED");
    expect(deriveStatus(T0, at(1), 0.05)).toBe("ACCEPTED");
    expect(deriveStatus(T0, at(3), 0.05)).toBe("PREPARING");
    expect(deriveStatus(T0, at(9), 0.05)).toBe("OUT_FOR_DELIVERY");
    expect(deriveStatus(T0, at(18), 0.05)).toBe("DELIVERED");
  });
});

describe("nextStatuses", () => {
  it("returns only the statuses that were newly reached, in order", () => {
    expect(nextStatuses("PLACED", "PLACED")).toEqual([]);
    expect(nextStatuses("PLACED", "ACCEPTED")).toEqual(["ACCEPTED"]);
    expect(nextStatuses("PLACED", "DELIVERED")).toEqual([
      "ACCEPTED",
      "PREPARING",
      "OUT_FOR_DELIVERY",
      "DELIVERED",
    ]);
    expect(nextStatuses("PREPARING", "OUT_FOR_DELIVERY")).toEqual(["OUT_FOR_DELIVERY"]);
    expect(nextStatuses("PREPARING", "ACCEPTED")).toEqual([]);
    expect(nextStatuses("DELIVERED", "DELIVERED")).toEqual([]);
  });

  it("never advances a cancelled order", () => {
    expect(nextStatuses("CANCELLED", "ACCEPTED")).toEqual([]);
    expect(nextStatuses("CANCELLED", "DELIVERED")).toEqual([]);
  });
});

describe("canCancelStatus", () => {
  it("allows only PLACED and ACCEPTED", () => {
    const allowed: OrderStatus[] = ["PLACED", "ACCEPTED"];
    const blocked: OrderStatus[] = ["PREPARING", "OUT_FOR_DELIVERY", "DELIVERED", "CANCELLED"];
    for (const status of allowed) expect(canCancelStatus(status), status).toBe(true);
    for (const status of blocked) expect(canCancelStatus(status), status).toBe(false);
  });
});

describe("statusReachedAt and promisedEtaAt", () => {
  it("computes real timestamps for statuses at speed 1 and speed 0.05", () => {
    expect(statusReachedAt(T0, "ACCEPTED", 1).toISOString()).toBe(at(20).toISOString());
    expect(statusReachedAt(T0, "DELIVERED", 1).toISOString()).toBe(at(360).toISOString());
    expect(statusReachedAt(T0, "ACCEPTED", 0.05).toISOString()).toBe(at(1).toISOString());
    expect(statusReachedAt(T0, "PREPARING", 0.05).toISOString()).toBe(at(3).toISOString());
    expect(statusReachedAt(T0, "OUT_FOR_DELIVERY", 0.05).toISOString()).toBe(at(9).toISOString());
    expect(statusReachedAt(T0, "DELIVERED", 0.05).toISOString()).toBe(at(18).toISOString());
  });

  it("adds ETA minutes to placed_at for the promised time", () => {
    expect(promisedEtaAt(T0, 30).toISOString()).toBe(at(30 * 60).toISOString());
    expect(promisedEtaAt(T0, 0).toISOString()).toBe(T0.toISOString());
  });
});
