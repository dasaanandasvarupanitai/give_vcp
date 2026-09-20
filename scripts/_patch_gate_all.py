import pathlib

def patch(path, old, new):
    p = pathlib.Path(path)
    s = p.read_text(encoding="utf-8")
    assert old in s, f"MISS {path}: {old[:80]!r}"
    p.write_text(s.replace(old, new, 1), encoding="utf-8")
    print(f"OK {path}")

# Room page: EVERY entry passes a server gate. Session gate first; fallback =
# /api/token (which itself carries the readmission check). The ungated
# readToken path is GONE — that was the back-button bypass.
patch("app/room/[roomName]/page.tsx",
"""import VideoRoom, { type RoomAuth } from "@/components/VideoRoom";
import { api, readToken } from "@/lib/client-auth";""",
"""import VideoRoom, { type RoomAuth } from "@/components/VideoRoom";
import { api, storeToken } from "@/lib/client-auth";""")

patch("app/room/[roomName]/page.tsx",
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
      }""",
"""      } else {
        // FALLBACK: re-ask via /api/token — that route IS a server gate
        // (open readmission ticket = 403, never enters). No ungated path.
        const t = await api("/api/token", { body: { room, batchId } });
        if (cancelled) return;
        if (t.ok && t.data && typeof t.data.token === "string") {
          console.log("[room] session gate unavailable — entered via token gate");
          storeToken(room, t.data);
          setAuth({ ...(t.data as RoomAuth), identity: ((t.data as Record<string, unknown>).identity as string) || "" });
          setChecked(true);
        } else {
          router.replace(`/join?room=${encodeURIComponent(room)}&batch=${encodeURIComponent(batchId)}`);
        }
      }""")

# bfcache guard: the back button must not resurrect a stale connected page.
patch("app/room/[roomName]/page.tsx",
"""  if (!checked || !auth) {
    return <div className="p-6 text-center text-slate-400">Connecting…</div>;
  }""",
"""  // Back/forward cache must never resurrect a half-dead class page.
  useEffect(() => {
    const onPageShow = (e: PageTransitionEvent) => {
      if (e.persisted) window.location.reload();
    };
    window.addEventListener("pageshow", onPageShow);
    return () => window.removeEventListener("pageshow", onPageShow);
  }, []);

  if (!checked || !auth) {
    return <div className="p-6 text-center text-slate-400">Connecting…</div>;
  }""")

print("ALL DONE")
