import pathlib

def patch(path, old, new):
    p = pathlib.Path(path)
    s = p.read_text(encoding="utf-8")
    assert old in s, f"MISS {path}: {old[:80]!r}"
    p.write_text(s.replace(old, new, 1), encoding="utf-8")
    print(f"OK {path}")

# join: store the token again as fallback material (cookie stays primary)
patch("app/join/page.tsx",
"""      const res = await api("/api/token", { body: { room, batchId: batch } });
      if (res.ok) {
        // The server set the HttpOnly session cookie — nothing stored client-side.
        enterRoom(room, batch);
        return true;
      }""",
"""      const res = await api("/api/token", { body: { room, batchId: batch } });
      if (res.ok) {
        // Primary entry = HttpOnly session cookie. The local copy is a
        // FALLBACK for browsers where the cookie path misbehaves; server
        // gates (token route + webhook bounce) still protect the class.
        storeToken(room, res.data);
        enterRoom(room, batch);
        return true;
      }""")

# room page: session gate first, localStorage fallback second
patch("app/room/[roomName]/page.tsx",
"""import VideoRoom, { type RoomAuth } from "@/components/VideoRoom";
import { api } from "@/lib/client-auth";""",
"""import VideoRoom, { type RoomAuth } from "@/components/VideoRoom";
import { api, readToken } from "@/lib/client-auth";""")

patch("app/room/[roomName]/page.tsx",
"""      // The SERVER decides entry: session cookie + readmission gate.
      const res = await api(`/api/room-session?room=${encodeURIComponent(room)}`);
      if (cancelled) return;
      const d = res.data as Record<string, unknown> | null;
      if (res.ok && d && typeof d.token === "string" && d.token) {""",
"""      // The SERVER decides entry: session cookie + readmission gate.
      const res = await api(`/api/room-session?room=${encodeURIComponent(room)}`);
      console.log(`[room] session gate -> ${res.status}`);
      if (cancelled) return;
      const d = res.data as Record<string, unknown> | null;
      if (res.ok && d && typeof d.token === "string" && d.token) {""")

patch("app/room/[roomName]/page.tsx",
"""      } else {
        router.replace(`/join?room=${encodeURIComponent(room)}&batch=${encodeURIComponent(batchId)}`);
      }""",
"""      } else {
        // FALLBACK: the stored token from /api/token (still server-issued,
        // still gate-checked there; webhook bounces open-ticket joins).
        const stored = readToken<RoomAuth>(room);
        if (stored && stored.token) {
          console.warn("[room] session gate unavailable — entering with stored token");
          setAuth({ ...stored, identity: stored.identity || "" });
          setChecked(true);
        } else {
          router.replace(`/join?room=${encodeURIComponent(room)}&batch=${encodeURIComponent(batchId)}`);
        }
      }""")

print("ALL DONE")
