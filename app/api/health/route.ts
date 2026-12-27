import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json({
    ok: true,
    service: "twiggy-genie",
    version: "0.1.0",
    database: process.env.DATABASE_URL ? "configured" : "not_configured",
  });
}
