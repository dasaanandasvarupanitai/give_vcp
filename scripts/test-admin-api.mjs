// Diagnostic: mint a real Firebase ID token for the host account and call
// GET /api/admin on the running container — see the exact response.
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
const app = initializeApp({
  credential: cert({
    projectId: env.FIREBASE_PROJECT_ID,
    clientEmail: env.FIREBASE_CLIENT_EMAIL,
    privateKey: env.FIREBASE_PRIVATE_KEY.replace(/\\n/g, "\n"),
  }),
});
const { getAuth } = await import("firebase-admin/auth");
// growwitharup@gmail.com's real auth uid (users doc id) → role teacher → host.
const HOST_UID = "0HsYyVwKT8OdnCTfIkmPABuHBG02";
const custom = await getAuth(app).createCustomToken(HOST_UID, { email: "growwitharup@gmail.com" });

// Exchange custom token → ID token via Identity Toolkit (needs web API key).
const apiKey = env.NEXT_PUBLIC_FIREBASE_API_KEY;
const ex = await (
  await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=${apiKey}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token: custom, returnSecureToken: true }),
  })
).json();
if (!ex.idToken) throw new Error("exchange failed: " + JSON.stringify(ex).slice(0, 200));

const res = await fetch("http://localhost:3000/api/admin", {
  method: "GET",
  headers: { Authorization: `Bearer ${ex.idToken}` },
});
console.log("status:", res.status);
const text = await res.text();
console.log("body:", text.slice(0, 600));
