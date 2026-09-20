// READ-ONLY: dump active_sessions to diagnose the one-device lock.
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

const snap = await db.collection("active_sessions").get();
console.log("active_sessions docs:", snap.size, "| now:", new Date().toISOString());
snap.forEach((d) => {
  const v = d.data();
  const age = v.lastSeen ? Math.round((Date.now() - v.lastSeen) / 1000) : "?";
  console.log(`  ${d.id} room=${v.room} lastSeen=${age}s ago name=${v.name}`);
});
process.exit(0);
