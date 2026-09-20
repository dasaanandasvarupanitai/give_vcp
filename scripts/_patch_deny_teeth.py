import pathlib

def patch(path, old, new):
    p = pathlib.Path(path)
    s = p.read_text(encoding="utf-8")
    assert old in s, f"MISS {path}: {old[:80]!r}"
    p.write_text(s.replace(old, new, 1), encoding="utf-8")
    print(f"OK {path}")

BLOCK_HELPER = """
// A camera-kick blocks re-entry while the ticket is waiting OR denied —
// "Deny" means out of this class until the host starts a fresh one.
function kickBlockActive(d) {
  const st = d.status;
  return st === "waiting" || st === "denied";
}
"""

# ===== token route gate =====
patch("app/api/token/route.ts",
"""  // Pending readmission gate (kicked students).
  const pending = await db
    .collection(COL.waitingRoom)
    .where("email", "==", user.email)
    .where("room", "==", room)
    .where("status", "==", "waiting")
    .where("reason", "==", "camera_off")
    .limit(1)
    .get();
  if (!pending.empty) {
    return NextResponse.json(
      { error: "awaiting_readmission", reqId: pending.docs[0].id },
      { status: 403 }
    );
  }""",
"""  // Pending readmission gate (kicked students) — waiting OR denied blocks
  // re-entry into this class until the host starts a fresh one.
""" + BLOCK_HELPER + """
  const pending = await db
    .collection(COL.waitingRoom)
    .where("email", "==", user.email)
    .where("room", "==", room)
    .where("reason", "==", "camera_off")
    .limit(5)
    .get();
  const blockedTicket = pending.docs.find((d) => kickBlockActive(d.data()));
  if (blockedTicket) {
    return NextResponse.json(
      { error: "awaiting_readmission", reqId: blockedTicket.id },
      { status: 403 }
    );
  }""")

# ===== room-session gate =====
patch("app/api/room-session/route.ts",
"""    const pending = await adminDb()
      .collection(COL.waitingRoom)
      .where("email", "==", user.email)
      .where("room", "==", room)
      .where("status", "==", "waiting")
      .where("reason", "==", "camera_off")
      .limit(1)
      .get()
      .catch(() => null);
    if (pending && !pending.empty) {
      return NextResponse.json({ status: "awaiting_readmission" }, { status: 403 });
    }""",
"""    const pending = await adminDb()
      .collection(COL.waitingRoom)
      .where("email", "==", user.email)
      .where("room", "==", room)
      .where("reason", "==", "camera_off")
      .limit(5)
      .get()
      .catch(() => null);
    const blocked = pending && pending.docs.some((d) => {
      const st = (d.data() as WaitingRoomDoc).status;
      return st === "waiting" || st === "denied";
    });
    if (blocked) {
      return NextResponse.json({ status: "awaiting_readmission" }, { status: 403 });
    }""")

# ===== webhook bounce =====
patch("app/api/livekit-webhook/route.ts",
"""        const openTicket = await db
          .collection(COL.waitingRoom)
          .where("email", "==", identity)
          .where("room", "==", room)
          .where("status", "==", "waiting")
          .where("reason", "==", "camera_off")
          .limit(1)
          .get();
        if (!openTicket.empty) {""",
"""        const openTicket = await db
          .collection(COL.waitingRoom)
          .where("email", "==", identity)
          .where("room", "==", room)
          .where("reason", "==", "camera_off")
          .limit(5)
          .get();
        const blocked = openTicket.docs.some((d) => {
          const st = (d.data() as { status?: string }).status;
          return st === "waiting" || st === "denied";
        });
        if (blocked) {""")

print("ALL DONE")
