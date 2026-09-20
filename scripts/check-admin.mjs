// READ-ONLY: run the exact same queries as GET /api/admin to see what breaks.
import { readFileSync } from "node:fs";

const env = Object.fromEntries(
  readFileSync(new URL("../.env", import.meta.url), "utf8")
    .split(/\r?\n/)
    .filter((l) => /^[A-Z_]+=/.test(l))
    .map((l) => {
      const i = l.indexOf("=");
      let v = l.slice(i + 1).trim();
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
      return [l.slice(0, i), v];
    })
);

const { initializeApp, cert } = await import("firebase-admin/app");
const { getFirestore } = await import("firebase-admin/firestore");

initializeApp({
  credential: cert({
    projectId: env.FIREBASE_PROJECT_ID,
    clientEmail: env.FIREBASE_CLIENT_EMAIL,
    privateKey: env.FIREBASE_PRIVATE_KEY.replace(/\\n/g, "\n"),
  }),
});
const db = getFirestore();

try {
  const snap = await db.collection("batches").where("isActive", "==", true).get();
  console.log("active batches:", snap.size);
  snap.forEach((d) => console.log("  ", d.id, "→", d.data().name, "|", d.data().classCode));
} catch (e) {
  console.log("activeBatches FAILED:", e.message);
}

try {
  const rooms = await db.collection("Rooms").where("isLive", "==", true).get();
  console.log("live rooms:", rooms.size);
} catch (e) {
  console.log("rooms query FAILED:", e.message);
}

// Also check the recordings dir behavior the way the API route does.
const { existsSync, readdirSync } = await import("node:fs");
console.log("recordings dir /app/recordings exists on THIS machine:", existsSync("/app/recordings"));
process.exit(0);
