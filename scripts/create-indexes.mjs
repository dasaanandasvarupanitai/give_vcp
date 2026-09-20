// One-time: create the composite indexes the optimized queries need.
// Idempotent — skips "already exists" errors.
import { readFileSync } from "node:fs";
import crypto from "node:crypto";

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

const key = env.FIREBASE_PRIVATE_KEY.replace(/\\n/g, "\n");
const project = env.FIREBASE_PROJECT_ID;
const now = Math.floor(Date.now() / 1000);
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const claims = {
  iss: env.FIREBASE_CLIENT_EMAIL,
  scope: "https://www.googleapis.com/auth/cloud-platform",
  aud: "https://oauth2.googleapis.com/token",
  iat: now,
  exp: now + 3600,
};
const unsigned = `${b64({ alg: "RS256", typ: "JWT" })}.${b64(claims)}`;
const assertion = `${unsigned}.${crypto.createSign("RSA-SHA256").update(unsigned).sign(key, "base64url")}`;

const tok = await (
  await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }),
  })
).json();
if (!tok.access_token) throw new Error("token failed");
const H = { Authorization: `Bearer ${tok.access_token}`, "Content-Type": "application/json" };

const indexes = [
  {
    // chat: room + createdAt ascending (limitToLast)
    collectionGroup: "room_messages",
    queryScope: "COLLECTION",
    fields: [
      { fieldPath: "room", order: "ASCENDING" },
      { fieldPath: "createdAt", order: "ASCENDING" },
    ],
  },
  {
    // commands cap: latest commands per room
    collectionGroup: "room_commands",
    queryScope: "COLLECTION",
    fields: [
      { fieldPath: "room", order: "ASCENDING" },
      { fieldPath: "createdAt", order: "DESCENDING" },
    ],
  },
];

for (const idx of indexes) {
  const res = await fetch(`https://firestore.googleapis.com/v1/projects/${project}/databases/(default)/collectionGroups/${idx.collectionGroup}/indexes`, {
    method: "POST",
    headers: H,
    body: JSON.stringify({ queryScope: idx.queryScope, fields: idx.fields }),
  });
  const txt = await res.text();
  console.log("HTTP", res.status, res.headers.get("content-type"));
  const j = (()=>{ try { return JSON.parse(txt); } catch { return { raw: txt.slice(0,200) }; } })();
  if (res.ok) console.log("created:", j.name);
  else if (j.error?.status === "ALREADY_EXISTS") console.log("already exists:", idx.collectionGroup);
  else if (res.ok) {}
  else console.log("response:", JSON.stringify(j).slice(0, 300));
}
