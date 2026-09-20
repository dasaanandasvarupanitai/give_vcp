// Syntax-validate the merged rules against Google's Rules parser.
// Creates an UNREFERENCED ruleset only — never patches the cloud.firestore release,
// so the live rules are untouched. Unreferenced rulesets are auto-cleaned by Firebase.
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
if (!tok.access_token) throw new Error("token failed: " + JSON.stringify(tok));

const content = readFileSync("firestore.rules.merged", "utf8");
const res = await fetch(`https://firebaserules.googleapis.com/v1/projects/${project}/rulesets`, {
  method: "POST",
  headers: { Authorization: `Bearer ${tok.access_token}`, "Content-Type": "application/json" },
  body: JSON.stringify({ source: { files: [{ name: "firestore.rules", content }] } }),
});
const json = await res.json();
if (res.ok) {
  console.log("COMPILE OK — merged rules parse cleanly server-side.");
  console.log("unreferenced ruleset created (not published):", json.name);
} else {
  console.log("COMPILE FAILED:");
  console.log(JSON.stringify(json, null, 2));
  process.exit(1);
}
