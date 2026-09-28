import { NextResponse } from "next/server";

/**
 * GET /api/health — public liveness probe for the blue/green deploy script.
 * No auth by design: returns nothing but "ok" + a timestamp.
 */
export function GET() {
  return NextResponse.json({ ok: true, at: Date.now() });
}
