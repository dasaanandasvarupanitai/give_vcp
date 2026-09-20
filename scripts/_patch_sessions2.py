import pathlib

def patch(path, old, new):
    p = pathlib.Path(path)
    s = p.read_text(encoding="utf-8")
    assert old in s, f"MISS {path}: {old[:80]!r}"
    p.write_text(s.replace(old, new, 1), encoding="utf-8")
    print(f"OK {path}")

# room-session returns the full RoomAuth snapshot so late joiners init like before
patch("lib/room-sessions.ts",
"""export interface RoomSession {
  identity: string;
  room: string;
  role: string;
  token: string;
  url?: string;
  name?: string;
}""",
"""export interface RoomSession {
  identity: string;
  room: string;
  role: string;
  token: string;
  url?: string;
  name?: string;
  /** RoomAuth snapshot (batchName, flags, hostEmail, ...) for client init. */
  snapshot?: Record<string, unknown>;
}""")

patch("app/api/room-session/route.ts",
"""  return NextResponse.json({
    ok: true,
    token: session.token,
    url: session.url,
    role: session.role,
    identity: session.identity,
    name: session.name || "",
  });""",
"""  return NextResponse.json({
    ok: true,
    token: session.token,
    url: session.url,
    role: session.role,
    identity: session.identity,
    name: session.name || "",
    ...(session.snapshot || {}),
  });""")

# token route: store the snapshot in the session
patch("app/api/token/route.ts",
"""  const sid = await createSession({
    identity: user.email,
    room,
    role,
    token,
    url: process.env.NEXT_PUBLIC_LIVEKIT_URL,
    name: user.name,
  });
  await indexSession(room, user.email, sid);""",
"""  const sid = await createSession({
    identity: user.email,
    room,
    role,
    token,
    url: process.env.NEXT_PUBLIC_LIVEKIT_URL,
    name: user.name,
    snapshot: {
      batchName,
      classCode,
      canShare,
      startMuted,
      hostEmail: roomData?.hostEmail || "",
      subhosts: roomData?.subhosts || [],
      guests: roomData?.guests || [],
      shareOk: roomData?.shareOk || [],
      spotlight: roomData?.pinned_speakers || [],
      recordingActive: roomData?.recording?.active || false,
      flags: {
        autoMute: roomData?.autoMute === true,
        allowUnmute: roomData?.allowUnmute !== false,
        allowShare: roomData?.allowShare === true,
      },
    },
  });
  await indexSession(room, user.email, sid);""")

# room page: name not in RoomAuth — drop it from setAuth
patch("app/room/[roomName]/page.tsx",
"""        setAuth({
          token: d.token as string,
          url: (d.url as string) || "",
          role: ((d.role as string) as RoomAuth["role"]) || "student",
          identity: (d.identity as string) || "",
          name: (d.name as string) || "",
          batchName: (d.batchName as string) || "",
        });""",
"""        setAuth({
          token: d.token as string,
          url: (d.url as string) || "",
          role: ((d.role as string) as RoomAuth["role"]) || "student",
          identity: (d.identity as string) || "",
          batchName: (d.batchName as string) || "",
          classCode: (d.classCode as string) || "",
          canShare: d.canShare as boolean | undefined,
          startMuted: d.startMuted as boolean | undefined,
          hostEmail: (d.hostEmail as string) || "",
          subhosts: (d.subhosts as string[]) || [],
          guests: (d.guests as string[]) || [],
          shareOk: (d.shareOk as string[]) || [],
          spotlight: (d.spotlight as string[]) || [],
          recordingActive: d.recordingActive as boolean | undefined,
          flags: d.flags as RoomAuth["flags"],
        });""")

print("ALL DONE")
