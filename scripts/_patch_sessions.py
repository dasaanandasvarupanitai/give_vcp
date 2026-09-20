import pathlib

def patch(path, old, new):
    p = pathlib.Path(path)
    s = p.read_text(encoding="utf-8")
    assert old in s, f"MISS {path}: {old[:80]!r}"
    p.write_text(s.replace(old, new, 1), encoding="utf-8")
    print(f"OK {path}")

# ===== room page: session fetch replaces localStorage read =====
patch("app/room/[roomName]/page.tsx",
'''import VideoRoom, { type RoomAuth } from "@/components/VideoRoom";
import { readToken } from "@/lib/client-auth";''',
'''import VideoRoom, { type RoomAuth } from "@/components/VideoRoom";
import { api } from "@/lib/client-auth";''')

patch("app/room/[roomName]/page.tsx",
"""  useEffect(() => {
    const stored = readToken<RoomAuth>(room);
    if (stored && stored.token) {
      setAuth({ ...stored, identity: stored.identity || "" });
    } else {
      router.replace(`/join?room=${encodeURIComponent(room)}&batch=${encodeURIComponent(batchId)}`);
      return;
    }
    setChecked(true);
  }, [room, batchId, router]);""",
"""  useEffect(() => {
    let cancelled = false;
    (async () => {
      // The SERVER decides entry: session cookie + readmission gate.
      const res = await api(`/api/room-session?room=${encodeURIComponent(room)}`);
      if (cancelled) return;
      const d = res.data as Record<string, unknown> | null;
      if (res.ok && d && typeof d.token === "string" && d.token) {
        setAuth({
          token: d.token as string,
          url: (d.url as string) || "",
          role: ((d.role as string) as RoomAuth["role"]) || "student",
          identity: (d.identity as string) || "",
          name: (d.name as string) || "",
          batchName: (d.batchName as string) || "",
        });
        setChecked(true);
      } else {
        router.replace(`/join?room=${encodeURIComponent(room)}&batch=${encodeURIComponent(batchId)}`);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [room, batchId, router]);""")

# ===== WaitingView: guest branch no longer stores the token =====
patch("components/WaitingView.tsx",
"""        if (data.status === "admitted" && data.token) {
          done.current = true;
          const target = encodeURIComponent(data.room || room);
          if ((data.role || "listener") === "listener") {
            // Guest: keep the handed-over listener token under the key the
            // room page actually reads (localStorage room_auth_v2_).
            storeToken(data.room || room, {
              token: data.token,
              url: data.url,
              role: "listener",
              identity: data.identity || guestId || "",
            });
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
          if ((data.role || "listener") === "listener") {
            // Guest: the server created the room session (HttpOnly cookie)
            // when it handed over the token — just walk in.
            window.location.href = `/room/${target}`;
          } else {
            // Readmitted student: their Google session mints a fresh
            // full-role token on arrival (the ticket is no longer "waiting").
            window.location.href = `/room/${target}?authtoken=1`;
          }
        } else if (data.status === "waiting") {""")

patch("components/WaitingView.tsx",
'import { storeToken } from "@/lib/client-auth";',
'import { api } from "@/lib/client-auth";')

# ===== status route: guest admission creates a server session + cookie =====
patch("app/api/waiting-room/status/route.ts",
"""import { NextResponse } from "next/server";
import { adminDb } from "@/lib/firebase-admin";
import { COL, type WaitingRoomDoc } from "@/lib/types";""",
"""import { NextResponse } from "next/server";
import { adminDb } from "@/lib/firebase-admin";
import { createSession, indexSession, SESSION_COOKIE } from "@/lib/room-sessions";
import { COL, type WaitingRoomDoc } from "@/lib/types";""")

patch("app/api/waiting-room/status/route.ts",
"""    if (data.token) {
      res.token = data.token;
      res.url = process.env.NEXT_PUBLIC_LIVEKIT_URL;
      // one-time handoff — blank the token so it can't be re-read
      await doc.ref.update({ token: "" });
    }
    return NextResponse.json(res);""",
"""    if (data.token) {
      // Server-side handoff: token goes into a Redis session + HttpOnly
      // cookie — it is never exposed to page JavaScript.
      const sid = await createSession({
        identity: data.email || data.guestId || "",
        room: data.room,
        role: (res.role as string) || "listener",
        token: data.token,
        url: process.env.NEXT_PUBLIC_LIVEKIT_URL,
        name: data.name || "",
      });
      await indexSession(data.room, data.email || data.guestId || "", sid).catch(() => {});
      res.token = ""; // legacy field — clients no longer need it
      await doc.ref.update({ token: "" });
      const out = NextResponse.json(res);
      out.cookies.set(SESSION_COOKIE, sid, {
        httpOnly: true,
        sameSite: "lax",
        path: "/",
        ...(process.env.NEXT_PUBLIC_APP_URL?.startsWith("https") ? { secure: true } : {}),
        maxAge: 6 * 60 * 60,
      });
      return out;
    }
    return NextResponse.json(res);""")

# ===== breakout: server mints + sessions the target; client just navigates =====
patch("app/api/controls/route.ts",
"""      for (const t of targets) {
        const token = await createToken({
          identity: t,
          name: t,
          room: breakout,
          role: "student",
          metadata: { batchId: roomData?.batchId || "", role: "student", breakoutOf: room },
        });
        await sendToRoom(room, { t: "breakout", room: breakout, token, batchId: roomData?.batchId || "" }, [t]);
      }
      return NextResponse.json({ ok: true, breakout });""",
"""      for (const t of targets) {
        const token = await createToken({
          identity: t,
          name: t,
          room: breakout,
          role: "student",
          metadata: { batchId: roomData?.batchId || "", role: "student", breakoutOf: room },
        });
        // Session for the breakout room so the client's /room fetch passes
        // the gate — the token itself never travels through the browser.
        const sid = await createSession({
          identity: t,
          room: breakout,
          role: "student",
          token,
          url: process.env.NEXT_PUBLIC_LIVEKIT_URL,
          name: t,
        });
        await indexSession(breakout, t, sid).catch(() => {});
        await sendToRoom(room, { t: "breakout", room: breakout, batchId: roomData?.batchId || "" }, [t]);
      }
      return NextResponse.json({ ok: true, breakout });""")

patch("app/api/controls/route.ts",
'import { wrPublish } from "@/lib/realtime";',
'import { wrPublish } from "@/lib/realtime";\nimport { createSession, indexSession } from "@/lib/room-sessions";')

# VideoRoom breakout handler: navigate only (session exists server-side)
patch("components/VideoRoom.tsx",
"""        onBreakout={async (breakoutRoom: string, breakoutToken: string) => {
          storeToken(breakoutRoom, { ...auth, token: breakoutToken, role: "student" });
          window.location.href = `/room/${encodeURIComponent(breakoutRoom)}?batch=${encodeURIComponent(
            batchId
          )}&authtoken=1`;
        }}""",
"""        onBreakout={async (breakoutRoom: string) => {
          // Session cookie for the breakout room was created server-side.
          window.location.href = `/room/${encodeURIComponent(breakoutRoom)}?batch=${encodeURIComponent(
            batchId
          )}&authtoken=1`;
        }}""")

patch("components/VideoRoom.tsx",
"""        case "breakout": {
          if (msg.token) onBreakout(msg.room, msg.token);
          break;
        }""",
"""        case "breakout": {
          onBreakout(msg.room, "");
          break;
        }""")

patch("components/VideoRoom.tsx",
'''  | { t: "breakout"; room: string; token: string; batchId: string }''',
'''  | { t: "breakout"; room: string; batchId: string }''')

print("ALL DONE")
