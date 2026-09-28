// READ-ONLY diagnostic — dumps Rooms/ClassArchive/LiveSessions shapes for the
// reports-page bug. Writes nothing. Safe to run anytime.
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

const rooms = await db.collection("Rooms").orderBy("createdAt", "desc").limit(8).get();
console.log("=== ROOMS (latest 8) ===");
rooms.forEach((d) => {
  const x = d.data();
  console.log(
    `${d.id} | isLive=${x.isLive} | createdAt=${x.createdAt ?? "MISSING"} (${typeof x.createdAt}) | endedAt=${x.endedAt ?? "-"} | batchId=${x.batchId ?? "-"}`
  );
});

const arch = await db.collection("ClassArchive").orderBy("endedAt", "desc").limit(8).get();
console.log("=== CLASSARCHIVE (latest 8) ===");
arch.forEach((d) => {
  const x = d.data();
  console.log(
    `${d.id} | batchId=${x.batchId ?? "-"} | startedAt=${x.startedAt ?? "MISSING"} (${typeof x.startedAt}) | endedAt=${x.endedAt ?? "-"} | camStats=${Object.keys(x.camStats || {}).length} | sessions=${Object.keys(x.sessions || {}).length}`
  );
});

const live = await db.collection("Rooms").where("isLive", "==", true).get();
console.log(`=== ROOMS STUCK LIVE: ${live.size} ===`);
live.forEach((d) => console.log(`${d.id} createdAt=${d.data().createdAt ?? "-"} batch=${d.data().batchId ?? "-"}`));

const sess = await db.collection("LiveSessions").limit(5).get();
console.log(`=== LIVESESSIONS sample (query limit 5, got ${sess.size}) ===`);
sess.forEach((d) => {
  const x = d.data();
  console.log(`${d.id} | room=${x.room} | identity=${x.identity} | first_join=${x.first_join_time ?? "-"} | active=${x.active_session}`);
});

process.exit(0);
