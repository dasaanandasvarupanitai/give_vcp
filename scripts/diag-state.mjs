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

const rooms = await db.collection("Rooms").orderBy("createdAt", "desc").limit(5).get();
console.log("=== ROOMS (latest 5) ===");
rooms.forEach((d) => {
  const x = d.data();
  console.log(`${d.id} isLive=${x.isLive} host=${x.hostEmail || "-"} ended=${x.endedAt || "-"}`);
});

const waiting = await db.collection("WaitingRoom").orderBy("requestedAt", "desc").limit(10).get();
console.log("=== WAITING ROOM (latest 10) ===");
waiting.forEach((d) => {
  const x = d.data();
  console.log(`${d.id} email=${x.email || x.guestId} type=${x.type} reason=${x.reason} status=${x.status} room=${x.room} cameraOn=${x.cameraOn ?? "-"}`);
});

const sessions = await db.collection("LiveSessions").where("active_session", "==", true).get();
console.log("=== ACTIVE LIVE SESSIONS ===");
sessions.forEach((d) => console.log(`${d.id} room=${d.data().room}`));
if (sessions.empty) console.log("(none)");
process.exit(0);
