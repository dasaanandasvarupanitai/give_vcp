import pathlib

def patch(path, old, new):
    p = pathlib.Path(path)
    s = p.read_text(encoding="utf-8")
    assert old in s, f"MISS {path}: {old[:80]!r}"
    p.write_text(s.replace(old, new, 1), encoding="utf-8")
    print(f"OK {path}")

# 1. Students + guests ALWAYS join muted (staff keep their mic).
patch("app/api/token/route.ts",
"  const startMuted = !isStaffRole && roomData?.autoMute === true;",
"""  // Students and guests ALWAYS join muted (staff unaffected). The host's
  // old autoMute checkbox is superseded by this default.
  const startMuted = !isStaffRole;""")

# 2. startMuted students must NOT auto-publish the mic at connect — audio=true
# publishes live even when the UI shows muted (silent mic leak). They publish
# on first unmute instead.
patch("components/VideoRoom.tsx",
'      audio={auth.role !== "listener"}',
'      audio={auth.role !== "listener" && !auth.startMuted}')

# 3. Auto-readmission path (camera back on): the session snapshot must carry
# startMuted so the returning student also joins muted.
patch("app/api/waiting-room/camera/route.ts",
"""  const token = await createToken({
    identity: user.email,
    name: data.name || user.name,
    room: data.room,
    role: "student",
    metadata: { batchId: data.batchId || "", role: "student", email: user.email },
  });""",
"""  const token = await createToken({
    identity: user.email,
    name: data.name || user.name,
    room: data.room,
    role: "student",
    metadata: { batchId: data.batchId || "", role: "student", email: user.email },
  });
  const sid = await createSession({
    identity: user.email,
    room: data.room,
    role: "student",
    token,
    url: process.env.NEXT_PUBLIC_LIVEKIT_URL,
    name: data.name || user.name,
    snapshot: { batchId: data.batchId || "", startMuted: true },
  });
  await indexSession(data.room, user.email, sid).catch(() => {});""")

patch("app/api/waiting-room/camera/route.ts",
"""  await ref.update({ status: "admitted", token, role: "student", cameraOn: true });
  wrPublish(`wr:${reqId}`, "changed");
  console.log(`[waiting-room] auto-readmitted ${user.email} to ${data.room} (camera back on)`);
  return NextResponse.json({ ok: true });""",
"""  await ref.update({ status: "admitted", token, role: "student", cameraOn: true });
  wrPublish(`wr:${reqId}`, "changed");
  console.log(`[waiting-room] auto-readmitted ${user.email} to ${data.room} (camera back on)`);
  const out = NextResponse.json({ ok: true });
  out.cookies.set(SESSION_COOKIE, sid, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    ...(process.env.NEXT_PUBLIC_APP_URL?.startsWith("https") ? { secure: true } : {}),
    maxAge: 6 * 60 * 60,
  });
  return out;""")

patch("app/api/waiting-room/camera/route.ts",
'import { wrPublish } from "@/lib/realtime";',
'import { wrPublish } from "@/lib/realtime";\nimport { createSession, indexSession, SESSION_COOKIE } from "@/lib/room-sessions";')

print("ALL DONE")
