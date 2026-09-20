// READ-ONLY Firestore schema inspection. No writes anywhere.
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

const app = initializeApp({
  credential: cert({
    projectId: env.FIREBASE_PROJECT_ID,
    clientEmail: env.FIREBASE_CLIENT_EMAIL,
    privateKey: env.FIREBASE_PRIVATE_KEY.replace(/\\n/g, "\n"),
  }),
});
const db = getFirestore(app);

const show = (label, snap) => {
  console.log(`\n### ${label} (${snap.size} docs)`);
  snap.forEach((d) => {
    const data = d.data();
    const brief = Object.fromEntries(
      Object.entries(data).map(([k, v]) => {
        const t = v === null ? "null" : typeof v === "object" ? (v.toDate ? "timestamp" : Array.isArray(v) ? "array" : "object") : typeof v;
        const s = typeof v === "string" && v.length > 60 ? v.slice(0, 60) + "…" : String(v);
        return [`${k}:${t}`, s];
      })
    );
    console.log(`  doc "${d.id}" →`, JSON.stringify(brief));
  });
};

const cols = await db.listCollections();
console.log("TOP-LEVEL COLLECTIONS:", cols.map((c) => c.id).join(", "));

const interesting = ["batches", "users", "enrollments", "teachers", "courseGroups"];
for (const name of interesting) {
  const c = cols.find((x) => x.id === name);
  if (!c) { console.log(`\n### ${name}: NOT FOUND`); continue; }
  const snap = await c.limit(3).get();
  show(name, snap);
}

// subcollections of the first batch
const firstBatch = (await db.collection("batches").limit(1).get()).docs[0];
if (firstBatch) {
  const subs = await firstBatch.ref.listCollections();
  console.log(`\n### subcollections of batches/${firstBatch.id}:`, subs.map((s) => s.id).join(", ") || "(none)");
  for (const s of subs) {
    const snap = await s.limit(2).get();
    show(`batches/${firstBatch.id}/${s.id}`, snap);
  }
}
process.exit(0);
