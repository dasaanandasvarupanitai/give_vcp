import pathlib

def patch(path, old, new):
    p = pathlib.Path(path)
    s = p.read_text(encoding="utf-8")
    assert old in s, f"MISS {path}: {old[:80]!r}"
    p.write_text(s.replace(old, new, 1), encoding="utf-8")
    print(f"OK {path}")

# status route: hand the token back TOO (legacy path restored) — cookie session
# stays as the primary; the token is the guest's guaranteed fallback.
patch("app/api/waiting-room/status/route.ts",
"""      res.token = ""; // legacy field — clients no longer need it
      await doc.ref.update({ token: "" });""",
"""      res.token = data.token; // legacy handoff — guest fallback entry
      await doc.ref.update({ token: "" });""")

# WaitingView: token present = proven legacy path (store + enter); no token =
# session-cookie path. Guest entry works under EITHER engine.
patch("components/WaitingView.tsx",
"""        if (data.status === "admitted") {
          done.current = true;
          const target = encodeURIComponent(data.room || room);
          if ((data.role || "listener") === "listener") {
            // Guest: the server created the room session (HttpOnly cookie)
            // when it handed over the token — just walk in.
            window.location.href = `/room/${target}`;
          } else {
            // Readmitted student: their Google session mints a fresh
            // full-role token on arrival (the ticket is no longer "waiting").
            window.location.href = `/room/${target}?authtoken=1`;
          }
        } else if (data.status === "waiting") {""",
"""        if (data.status === "admitted") {
          done.current = true;
          const target = encodeURIComponent(data.room || room);
          if (data.token) {
            // PROVEN path: store the handed-over token and walk in. Works for
            // guests (listener/guest role) — the cookie session rides along.
            storeToken(data.room || room, {
              token: data.token,
              url: data.url,
              role: data.role || "listener",
              identity: data.identity || guestId || "",
            });
            window.location.href = `/room/${target}`;
          } else if ((data.role || "listener") === "listener") {
            // Session-cookie path (no token in the response).
            window.location.href = `/room/${target}`;
          } else {
            // Readmitted student: fresh full-role token via their session.
            window.location.href = `/room/${target}?authtoken=1`;
          }
        } else if (data.status === "waiting") {""")

patch("components/WaitingView.tsx",
'import { api } from "@/lib/client-auth";',
'import { storeToken } from "@/lib/client-auth";')

print("ALL DONE")
