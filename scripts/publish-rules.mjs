// Publish the merged Firestore rules — WITH SAFETY GATES.
// Gate 1: re-fetch the LIVE rules and verify the merged draft's old section
//         still matches byte-for-byte (trailing whitespace ignored).
// Gate 2: server-side compile via ruleset creation (errors = abort).
// Only then: PATCH the cloud.firestore release to the new ruleset, verify.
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
const api = "https://firebaserules.googleapis.com/v1";

// ---- Gate 1: live rules still contained in merged draft ----
const liveRelease = await (await fetch(`${api}/projects/${project}/releases/cloud.firestore`, { headers: H })).json();
const liveRuleset = await (await fetch(`${api}/${liveRelease.rulesetName}`, { headers: H })).json();
const published = liveRuleset.source.files[0].content;

const merged = readFileSync("firestore.rules.merged", "utf8");
const marker = "    // give_vcp — proctored classroom (APPENDED 2026-09-17)";
const markerIdx = merged.indexOf(marker);
if (markerIdx === -1) throw new Error("merged draft marker not found — aborting");
const oldSection = merged.slice(merged.indexOf("rules_version = '2';"), markerIdx);

const norm = (s) => s.split("\n").map((l) => l.replace(/\s+$/, "")).join("\n").trim();
// The merged old section lacks the final closing braces of the published file
// (they close after the appended block) — strip them from the published copy.
const pubLines = norm(published).split("\n");
while (pubLines.length && (pubLines[pubLines.length - 1] === "}" || pubLines[pubLines.length - 1] === "")) pubLines.pop();
const pubCore = pubLines.join("\n");
const oldCore = norm(oldSection).split("\n");
while (oldCore.length && (oldCore[oldCore.length - 1] === "}" || oldCore[oldCore.length - 1] === "")) oldCore.pop();
const oldCoreText = oldCore.join("\n");

if (pubCore !== oldCoreText) {
  // Detailed first-diff for safety
  const a = pubCore.split("\n"), b = oldCoreText.split("\n");
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if (a[i] !== b[i]) {
      console.log(`MISMATCH at line ${i + 1}:\n  live:   ${JSON.stringify(a[i])}\n  merged: ${JSON.stringify(b[i])}`);
      process.exit(1);
    }
  }
}
console.log("GATE 1 PASS: live rules are contained in the merged draft, unchanged.");
console.log("live ruleset:", liveRelease.rulesetName);

// ---- Gate 2: server-side compile (creates an UNREFERENCED ruleset) ----
const createRes = await fetch(`${api}/projects/${project}/rulesets`, {
  method: "POST",
  headers: H,
  body: JSON.stringify({ source: { files: [{ name: "firestore.rules", content: merged }] } }),
});
const newRuleset = await createRes.json();
if (!createRes.ok) throw new Error("compile failed: " + JSON.stringify(newRuleset));
console.log("GATE 2 PASS: compiled. new ruleset:", newRuleset.name);

// ---- Publish ----
const patchRes = await fetch(`${api}/projects/${project}/releases/cloud.firestore`, {
  method: "PATCH",
  headers: H,
  body: JSON.stringify({ rulesetName: newRuleset.name }),
});
const patched = await patchRes.json();
if (!patchRes.ok) throw new Error("publish failed: " + JSON.stringify(patched));

// ---- Verify ----
const verify = await (await fetch(`${api}/projects/${project}/releases/cloud.firestore`, { headers: H })).json();
const ok = verify.rulesetName === newRuleset.name;
console.log("PUBLISHED:", ok ? "verified — live release now points at the new ruleset" : "MISMATCH: " + JSON.stringify(verify));
console.log("old ruleset (kept in history):", liveRelease.rulesetName);
console.log("new ruleset (live now):", newRuleset.name);
