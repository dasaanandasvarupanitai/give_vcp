import { cert, getApps, getApp, initializeApp, type App } from "firebase-admin/app";
import { Firestore, getFirestore } from "firebase-admin/firestore";
import { COL } from "./types";
import { kvWrap } from "./kv";

/**
 * Lazy singletons so importing this module never initializes at build time.
 * All Firestore writes go through the Admin SDK — client security rules
 * deny every write (see firestore.rules).
 *
 * Firestore uses preferRest (HTTPS) instead of gRPC: inside this Docker
 * network the gRPC channel intermittently stalls for its full 60s deadline
 * (DEADLINE_EXCEEDED), which froze admin/token/heartbeat calls. REST is the
 * proven-reliable path here.
 */

let firestoreInst: Firestore | null = null;

export function adminDb(): Firestore {
  if (!firestoreInst) {
    firestoreInst = new Firestore({
      projectId: process.env.FIREBASE_PROJECT_ID,
      credentials: {
        client_email: process.env.FIREBASE_CLIENT_EMAIL || "",
        private_key: (process.env.FIREBASE_PRIVATE_KEY || "").replace(/\\n/g, "\n"),
      },
      preferRest: true,
    });
  }
  return firestoreInst;
}

function serviceAccount() {
  const json = process.env.FIREBASE_SERVICE_ACCOUNT_KEY;
  if (json) {
    return JSON.parse(json);
  }
  const privateKey = (process.env.FIREBASE_PRIVATE_KEY || "").replace(/\\n/g, "\n");
  return {
    projectId: process.env.FIREBASE_PROJECT_ID,
    clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
    privateKey,
  };
}

export function getAdminApp(): App {
  return getApps().length
    ? getApp()
    : initializeApp({ credential: cert(serviceAccount()) });
}

/**
 * Host = a portal teacher (users/{uid}.role == "teacher"). The legacy
 * Hosts_Admins list stays honored so already-seated hosts never lock out.
 */
export async function isHost(email: string, uid?: string): Promise<boolean> {
  if (!email) return false;
  // Redis-cached (60s) — this fires on EVERY api call; uncached it costs
  // 1-2 Firestore reads each and made joins crawl.
  return kvWrap(`host:${email.toLowerCase()}`, 60, async () => {
    const db = adminDb();
    if (uid) {
      const u = await db.collection(COL.portalUsers).doc(uid).get();
      if (u.exists && (u.data() as { role?: string }).role === "teacher") return true;
    }
    const snap = await db
      .collection(COL.hosts)
      .where("email", "==", email.toLowerCase())
      .where("canAdmin", "==", true)
      .limit(1)
      .get();
    return !snap.empty;
  });
}
