// READ-ONLY: who does the app recognize as host, and which accounts exist for the user.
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

const hosts = await db.collection("Hosts_Admins").get();
console.log("### Hosts_Admins:", hosts.size, "docs");
hosts.forEach((d) => console.log("  ", JSON.stringify(d.data())));

const teachers = await db.collection("users").where("role", "==", "teacher").get();
console.log("\n### users with role=teacher:", teachers.size);
teachers.forEach((d) => {
  const u = d.data();
  console.log(`   uid=${d.id} email=${u.email} isActive=${u.isActive}`);
});

const arup = await db
  .collection("users")
  .where("email", "in", ["sahaarup911@gmail.com", "growwitharup@gmail.com"])
  .get();
console.log("\n### users docs for your two emails:");
arup.forEach((d) => {
  const u = d.data();
  console.log(`   ${u.email} role=${u.role} isActive=${u.isActive} uid=${d.id}`);
});
process.exit(0);
