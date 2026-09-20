// One-time + self-heal helper: set the canAdmin custom claim on every portal
// teacher. The Firestore rules' isHost() requires this claim for staff reads
// (waiting room, live sessions, active sessions). Auth claims are NOT billed
// as Firestore reads.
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
const { getAuth } = await import("firebase-admin/auth");

initializeApp({
  credential: cert({
    projectId: env.FIREBASE_PROJECT_ID,
    clientEmail: env.FIREBASE_CLIENT_EMAIL,
    privateKey: env.FIREBASE_PRIVATE_KEY.replace(/\\n/g, "\n"),
  }),
});
const db = getFirestore();
const auth = getAuth();

const teachers = await db.collection("users").where("role", "==", "teacher").get();
let set = 0;
for (const d of teachers.docs) {
  const u = d.data();
  const current = (await auth.getUser(d.id)).customClaims || {};
  if (current.canAdmin === true) {
    console.log("  already has claim:", u.email);
    continue;
  }
  await auth.setCustomUserClaims(d.id, { ...current, canAdmin: true });
  set++;
  console.log("  claim set:", u.email);
}
console.log(`done — ${set} claim(s) set, ${teachers.size} teacher(s) total`);
process.exit(0);
