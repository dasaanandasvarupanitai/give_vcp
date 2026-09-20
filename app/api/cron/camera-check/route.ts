import { NextResponse } from "next/server";
import { enforceCameraRule } from "@/lib/proctor";

/**
 * GET /api/cron/camera-check?secret=CRON_SECRET (or x-cron-secret header)
 * Same work as the in-app cron; exists so an external scheduler
 * (system crontab, Hetzner cron, uptime pinger) can drive it instead.
 */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const secret =
    req.headers.get("x-cron-secret") || url.searchParams.get("secret") || "";
  if (!process.env.CRON_SECRET || secret !== process.env.CRON_SECRET) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }
  const result = await enforceCameraRule();
  return NextResponse.json(result);
}
