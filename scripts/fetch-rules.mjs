import { readFileSync, writeFileSync } from "node:fs";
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

const tokRes = await fetch("https://oauth2.googleapis.com/token", {
  method: "POST",
  headers: { "Content-Type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }),
});
const tok = await tokRes.json();
const bearer = tok.access_token || tok.id_token;
if (!bearer) throw new Error("token exchange failed: " + JSON.stringify(tok));

const api = "https://firebaserules.googleapis.com/v1";
const headers = { Authorization: `Bearer ${bearer}` };

const relRes = await fetch(`${api}/projects/${project}/releases`, { headers });
const relJson = await relRes.json();
if (!relJson.releases?.length) throw new Error("no releases: " + JSON.stringify(relJson));
const release =
  relJson.releases.find((r) => r.name.endsWith("/releases/cloud.firestore")) || relJson.releases[0];
console.log("release:", release.name, "->", release.rulesetName);

const rsRes = await fetch(`${api}/${release.rulesetName}`, { headers });
const rsJson = await rsRes.json();
if (!rsJson.source?.files) throw new Error("no ruleset: " + JSON.stringify(rsJson));

for (const f of rsJson.source.files) console.log("--- file:", f.name, `(${f.content.length} chars)`);
writeFileSync(
  "firestore.rules.published.txt",
  rsJson.source.files.map((f) => `// ===== published as ${f.name} =====\n${f.content}`).join("\n\n")
);
console.log("saved to firestore.rules.published.txt");
