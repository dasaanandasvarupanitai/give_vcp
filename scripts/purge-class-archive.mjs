// ONE-OFF destructive script — DELETE all ClassArchive documents.
// Authorized by user 2026-09-25 ("delete everything from the reports record").
// Touches ONLY ClassArchive. Nothing else.
import { initializeApp, cert } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { readFileSync } from "node:fs";

const env = Object.fromEntries(
  readFileSync(new URL("../.env", import.meta.url), "utf8")
    .split(/\r?\n/)
    .filter((l) => /^[A-Z_]+=/.test(l))
    .map((l) => {
      const i = l.indexOf("=");
      return [l.slice(0, i), l.slice(i + 1).replace(/^"|"$/g, "")];
    })
);

initializeApp({
  credential: cert({
    projectId: env.FIREBASE_PROJECT_ID,
    clientEmail: env.FIREBASE_CLIENT_EMAIL,
    privateKey: env.FIREBASE_PRIVATE_KEY.replace(/\\n/g, "\n"),
  }),
});
const db = getFirestore();

const snap = await db.collection("ClassArchive").get();
console.log(`ClassArchive docs found: ${snap.size}`);
let n = 0;
const batch = db.batch();
for (const d of snap.docs) {
  batch.delete(d.ref);
  n++;
  if (n === 400) {
    await batch.commit();
    console.log(`committed ${n}`);
    n = 0;
  }
}
if (n) await batch.commit();
const after = await db.collection("ClassArchive").get();
console.log(`After delete: ${after.size} docs remain`);
process.exit(0);
