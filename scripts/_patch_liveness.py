import pathlib

def patch(path, old, new):
    p = pathlib.Path(path)
    s = p.read_text(encoding="utf-8")
    assert old in s, f"MISS {path}: {old[:80]!r}"
    p.write_text(s.replace(old, new, 1), encoding="utf-8")
    print(f"OK {path}")

# ===== room-session gate: class must be LIVE or the session dies =====
patch("app/api/room-session/route.ts",
"""import { getSession } from "@/lib/room-sessions";
import { COL, type WaitingRoomDoc } from "@/lib/types";""",
"""import { getSession, revokeRoomSession } from "@/lib/room-sessions";
import { COL, type RoomDoc, type WaitingRoomDoc } from "@/lib/types";""")

patch("app/api/room-session/route.ts",
"""  // Readmission gate: a kicked student cannot re-enter until admitted.""",
"""  // Class-liveness gate: when the host ends the class, the link dies for
  // EVERYONE until a new class starts — sessions included.
  {
    const rd = await adminDb().collection(COL.rooms).doc(room).get().catch(() => null);
    const isLive = !!(rd && rd.exists && (rd.data() as RoomDoc).isLive === true);
    if (!isLive) {
      await revokeRoomSession(room, session.identity).catch(() => {});
      return NextResponse.json({ status: "class_ended" }, { status: 403 });
    }
  }

  // Readmission gate: a kicked student cannot re-enter until admitted.""")

# ===== token gate: non-hosts cannot mint tokens for dead/nonexistent rooms =====
patch("app/api/token/route.ts",
"""  const isStaffRole = role === "host" || role === "subhost";""",
"""  // Class-liveness gate: nobody but the host can enter a room that has no
  // live class (the host creates fresh rooms from the admin dashboard).
  if (role !== "host") {
    if (!roomData) {
      return NextResponse.json({ error: "no_live_class", detail: "No class is live right now." }, { status: 403 });
    }
    if (roomData.isLive === false) {
      return NextResponse.json({ error: "class_ended", detail: "The host has ended this class." }, { status: 403 });
    }
  }

  const isStaffRole = role === "host" || role === "subhost";""")

print("ALL DONE")
