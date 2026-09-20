import { getAuth } from "firebase-admin/auth";
import { getAdminApp } from "./firebase-admin";

export interface VerifiedUser {
  uid: string;
  email: string;
  name: string;
}

/** Reads `Authorization: Bearer <firebase id token>` and verifies it. */
export async function verifyIdToken(token: string): Promise<VerifiedUser | null> {
  try {
    const decoded = await getAuth(getAdminApp()).verifyIdToken(token);
    if (!decoded.email) return null;
    return {
      uid: decoded.uid,
      email: decoded.email.toLowerCase(),
      name: (decoded.name as string) || decoded.email.split("@")[0],
    };
  } catch {
    return null;
  }
}

export async function requireUser(req: Request): Promise<VerifiedUser | null> {
  const header = req.headers.get("authorization") || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : null;
  if (!token) return null;
  return verifyIdToken(token);
}

/** Caller IP as seen by the server (behind a reverse proxy uses x-forwarded-for). */
export function requestIp(req: Request): string {
  const fwd = req.headers.get("x-forwarded-for");
  if (fwd) return fwd.split(",")[0].trim();
  return req.headers.get("x-real-ip") || "";
}
