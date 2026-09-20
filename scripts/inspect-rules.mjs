// Read-only diagnostic: what is live right now, and how does it compare
// to firestore.rules.merged and the original published rules?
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
const H = { Authorization: `Bearer ${tok.access_token}` };
const api = "https://firebaserules.googleapis.com/v1";

const rel = await (await fetch(`${api}/projects/${project}/releases/cloud.firestore`, { headers: H })).json();
console.log("release points at:", rel.rulesetName);
const rs = await (await fetch(`${api}/${rel.rulesetName}`, { headers: H })).json();
const live = rs.source.files[0].content;

const norm = (s) => s.split("\n").map((l) => l.replace(/\s+$/, "")).join("\n").trim();
const merged = norm(readFileSync("firestore.rules.merged", "utf8"));
const original = norm(readFileSync("firestore.rules.published.txt", "utf8").replace(/^\/\/ ===== published as firestore\.rules =====\n/, ""));
const liveN = norm(live);

console.log("--- first 6 lines of LIVE rules:");
console.log(live.split("\n").slice(0, 6).join("\n"));
console.log("--- last 4 lines of LIVE rules:");
console.log(live.split("\n").slice(-4).join("\n"));
console.log("live length:", live.length);
console.log("LIVE identical to merged draft:", liveN === merged);
console.log("LIVE identical to ORIGINAL published rules:", liveN === original);
console.log("LIVE contains give_vcp appended block:", live.includes("give_vcp — proctored classroom (APPENDED"));
console.log("LIVE contains room_messages rules:", live.includes("room_messages"));
console.log("LIVE contains Hosts_Admins rules:", live.includes("Hosts_Admins"));
