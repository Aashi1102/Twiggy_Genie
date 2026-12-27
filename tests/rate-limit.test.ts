import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { POST } from "../app/api/eval/token/route";
import { sql } from "drizzle-orm";
import type { Db } from "../lib/db/client";
import { clientIp, EVAL_TOKEN_LIMITS, takeRateLimit } from "../lib/rate-limit";
import { createTestDb, type TestDb } from "./helpers/test-db";

const globalForDb = globalThis as unknown as { __twiggyDb?: Db };

describe("clientIp", () => {
  function req(headers: Record<string, string>): Request {
    return new Request("http://localhost/api/eval/token", { method: "POST", headers });
  }

  it("prefers x-real-ip, then the right-most x-forwarded-for entry, then unknown", () => {
    expect(clientIp(req({ "x-real-ip": "9.9.9.9", "x-forwarded-for": "1.1.1.1, 2.2.2.2" }))).toBe("9.9.9.9");
    expect(clientIp(req({ "x-forwarded-for": "1.1.1.1, 2.2.2.2" }))).toBe("2.2.2.2");
    expect(clientIp(req({ "x-forwarded-for": " 203.0.113.5 " }))).toBe("203.0.113.5");
    expect(clientIp(req({}))).toBe("unknown");
  });
});

describe("takeRateLimit", () => {
  let testDb: TestDb;
  let db: Db;

  beforeAll(async () => {
    testDb = await createTestDb();
    db = testDb.db;
  }, 60_000);

  afterAll(async () => {
    await testDb.close();
  });

  beforeEach(async () => {
    await testDb.reset();
  });

  it("allows up to the limit, then blocks with a retry time", async () => {
    const first = await takeRateLimit(db, "bucket-a", 2, 60);
    expect(first).toMatchObject({ allowed: true, limit: 2, remaining: 1, retryAfterSeconds: 0 });

    const second = await takeRateLimit(db, "bucket-a", 2, 60);
    expect(second).toMatchObject({ allowed: true, limit: 2, remaining: 0, retryAfterSeconds: 0 });

    const third = await takeRateLimit(db, "bucket-a", 2, 60);
    expect(third.allowed).toBe(false);
    expect(third.remaining).toBe(0);
    expect(third.retryAfterSeconds).toBeGreaterThan(0);
    expect(third.retryAfterSeconds).toBeLessThanOrEqual(60);
  });

  it("keeps separate buckets apart and resets after the window", async () => {
    await takeRateLimit(db, "bucket-b", 1, 60);
    const blocked = await takeRateLimit(db, "bucket-b", 1, 60);
    expect(blocked.allowed).toBe(false);

    const otherBucket = await takeRateLimit(db, "bucket-c", 1, 60);
    expect(otherBucket.allowed).toBe(true);

    // Move the window start into the past; the next call starts a fresh window.
    await db.execute(
      sql`update rate_limits set window_start = now() - interval '2 minutes' where bucket = 'bucket-b'`,
    );
    const afterReset = await takeRateLimit(db, "bucket-b", 1, 60);
    expect(afterReset).toMatchObject({ allowed: true, remaining: 0 });
  });

  it("exports both eval-token windows", () => {
    expect(EVAL_TOKEN_LIMITS.map((w) => w.windowSeconds)).toEqual([60, 3600]);
  });
});

describe("POST /api/eval/token rate limit", () => {
  let testDb: TestDb;
  let db: Db;

  beforeAll(async () => {
    testDb = await createTestDb();
    db = testDb.db;
  }, 60_000);

  afterAll(async () => {
    delete globalForDb.__twiggyDb;
    await testDb.close();
  });

  beforeEach(async () => {
    delete globalForDb.__twiggyDb;
    await testDb.reset();
    globalForDb.__twiggyDb = db;
  });

  function post(ip: string): Promise<Response> {
    return POST(
      new Request("http://localhost/api/eval/token", {
        method: "POST",
        headers: { "content-type": "application/json", "x-real-ip": ip },
        body: JSON.stringify({ diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 }),
      }),
    );
  }

  it("creates a token and counts the request in both windows", async () => {
    const res = await post("203.0.113.10");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { token?: string };
    expect(typeof body.token).toBe("string");
    expect((body.token ?? "").length).toBeGreaterThan(20);

    const rows = await db.execute(
      sql`select bucket, count from rate_limits where bucket like 'eval-token:203.0.113.10:%' order by bucket`,
    );
    expect(rows.rows).toEqual([
      { bucket: "eval-token:203.0.113.10:0", count: 1 },
      { bucket: "eval-token:203.0.113.10:1", count: 1 },
    ]);
  });

  it("returns 429 with Retry-After when the per-minute window is full", async () => {
    const [minute] = EVAL_TOKEN_LIMITS;
    await db.execute(
      sql`insert into rate_limits (bucket, window_start, count)
          values (${"eval-token:203.0.113.11:0"}, now(), ${minute.limit})`,
    );

    const res = await post("203.0.113.11");
    expect(res.status).toBe(429);
    expect(await res.json()).toMatchObject({ error: "rate_limited" });
    const retryAfter = Number(res.headers.get("retry-after"));
    expect(retryAfter).toBeGreaterThan(0);
    expect(retryAfter).toBeLessThanOrEqual(minute.windowSeconds);
    expect(res.headers.get("x-ratelimit-limit")).toBe(String(minute.limit));

    // No user was created for the blocked request.
    const users = await db.execute(sql`select count(*)::int as n from users`);
    expect((users.rows[0] as { n: number }).n).toBe(0);
  });

  it("returns 429 when the hourly window is full, even if the minute window is fresh", async () => {
    const [, hourly] = EVAL_TOKEN_LIMITS;
    await db.execute(
      sql`insert into rate_limits (bucket, window_start, count)
          values (${"eval-token:203.0.113.12:1"}, now(), ${hourly.limit})`,
    );

    const res = await post("203.0.113.12");
    expect(res.status).toBe(429);
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(60);
    expect(res.headers.get("x-ratelimit-limit")).toBe(String(hourly.limit));
  });

  it("still rejects bad input with 400 before the limiter or the DB", async () => {
    delete globalForDb.__twiggyDb;
    const res = await POST(
      new Request("http://localhost/api/eval/token", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ diet: "keto", city: "Pune" }),
      }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: "invalid_diet", field: "diet" });
  });
});
