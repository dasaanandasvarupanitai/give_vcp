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
const now = Math.floor(Date.now() / 1000);
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const header = { alg: "RS256", typ: "JWT" };
const claims = {
  iss: env.FIREBASE_CLIENT_EMAIL,
  scope: "https://www.googleapis.com/auth/firebase.service.admin",
  aud: "https://oauth2.googleapis.com/token",
  iat: now,
  exp: now + 3600,
};
const sign = (data) => crypto.createSign("RSA-SHA256").update(data).sign(key, "base64url");
const assertion = `${b64(header)}.${b64(claims)}.${sign(`${b64(header)}.${b64(claims)}`)}`;

const res = await fetch("https://oauth2.googleapis.com/token", {
  method: "POST",
  headers: { "Content-Type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams({
    grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
    assertion,
  }),
});
console.log("status:", res.status);
console.log(await res.text());
