// Check which composite indexes exist by running the optimized queries.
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

async function test(label, q) {
  try {
    const snap = await q.limit(1).get();
    console.log(`${label}: OK (${snap.size} docs)`);
    return true;
  } catch (e) {
    const needIndex = /index|INDEX/.test(e.message);
    console.log(`${label}: ${needIndex ? "INDEX MISSING → " : "FAILED → "}${e.message.split("\n")[0].slice(0, 120)}`);
    return false;
  }
}

await test("chat (room+createdAt asc)", db.collection("room_messages").where("room", "==", "x").orderBy("createdAt", "asc"));
await test("commands (room+createdAt desc)", db.collection("room_commands").where("room", "==", "x").orderBy("createdAt", "desc"));
await test("commands cleanup (createdAt only)", db.collection("room_commands").where("createdAt", "<", Date.now() - 30 * 60 * 1000));
await test("waiting (room+status)", db.collection("WaitingRoom").where("room", "==", "x").where("status", "==", "waiting"));
await test("teachers (role)", db.collection("users").where("role", "==", "teacher"));
process.exit(0);
