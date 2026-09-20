import { NextResponse } from "next/server";
import { requireUser } from "@/lib/api-auth";
import { isHost } from "@/lib/firebase-admin";

/** GET /api/me — who is signed in and are they staff (for home routing). */
export async function GET(req: Request) {
  const user = await requireUser(req);
  if (!user) return NextResponse.json({ signedIn: false });
  const host = await isHost(user.email, user.uid);
  return NextResponse.json({ signedIn: true, email: user.email, name: user.name, staff: host });
}
