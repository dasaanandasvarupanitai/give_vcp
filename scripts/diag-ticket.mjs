// READ-ONLY diagnostic: fetch one WaitingRoom ticket via Firestore REST.
import fs from "node:fs";
import crypto from "node:crypto";

const env = Object.fromEntries(
  fs.readFileSync(new URL("../.env", import.meta.url), "utf8")
    .split(/\r?\n/)
    .filter((l) => l.includes("=") && !l.trim().startsWith("#"))
    .map((l) => [l.slice(0, l.indexOf("=")).trim(), l.slice(l.indexOf("=") + 1).trim().replace(/^"|"$/g, "")])
);

const key = env.FIREBASE_PRIVATE_KEY.replace(/\\n/g, "\n");
const now = Math.floor(Date.now() / 1000);
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const jwt =
  b64({ alg: "RS256", typ: "JWT" }) +
  "." +
  b64({
    iss: env.FIREBASE_CLIENT_EMAIL,
    scope: "https://www.googleapis.com/auth/datastore",
    aud: "https://oauth2.googleapis.com/token",
    iat: now,
    exp: now + 3600,
  });
const signer = crypto.createSign("RSA-SHA256");
signer.update(jwt);
const assertion = jwt + "." + signer.sign(key, "base64url");

const tokRes = await fetch("https://oauth2.googleapis.com/token", {
  method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }),
});
const { access_token, error_description } = await tokRes.json();
if (!access_token) {
  console.log("TOKEN_ERR", error_description);
  process.exit(1);
}

const id = process.argv[2];
const res = await fetch(
  `https://firestore.googleapis.com/v1/projects/${env.FIREBASE_PROJECT_ID}/databases/(default)/documents/WaitingRoom/${id}`,
  { headers: { authorization: `Bearer ${access_token}` } }
);
const doc = await res.json();
if (!doc.fields) {
  console.log("DOC_ERR", JSON.stringify(doc).slice(0, 300));
  process.exit(1);
}
const f = doc.fields;
const val = (v) => (v === undefined ? undefined : v.stringValue ?? v.integerValue ?? v.booleanValue ?? v.doubleValue);
console.log(
  JSON.stringify(
    {
      status: val(f.status),
      hasToken: !!f.token,
      tokenLen: (f.token?.stringValue || "").length,
      role: val(f.role),
      email: val(f.email),
      guestId: val(f.guestId),
      room: val(f.room),
      type: val(f.type),
      reason: val(f.reason),
      cameraOn: val(f.cameraOn),
      requestedAt: val(f.requestedAt),
    },
    null,
    1
  )
);
