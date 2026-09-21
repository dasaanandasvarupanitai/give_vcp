import pathlib

def patch(path, old, new):
    p = pathlib.Path(path)
    s = p.read_text(encoding="utf-8")
    assert old in s, f"MISS {path}: {old[:80]!r}"
    p.write_text(s.replace(old, new, 1), encoding="utf-8")
    print(f"OK {path}")

# Admit = the host's fresh decision. It must CLEAR any camera-kick block
# (waiting OR denied tickets) for this person in this class — otherwise an
# old denial shadows every later admission and the guest bounces forever.
patch("app/api/waiting-room/manage/route.ts",
"""    await ref.update({ status: "admitted", token, role });
    wrPublish(`wr:${body.reqId}`, "changed");""",
"""    await ref.update({ status: "admitted", token, role });
    wrPublish(`wr:${body.reqId}`, "changed");
    // Host admission overrides any camera-kick block for this person in this
    // class: end older waiting/denied kick tickets so the entry gates let
    // them through. (Deny still blocks — until the host admits.)
    const kicks = await db
      .collection(COL.waitingRoom)
      .where("email", "==", identity)
      .where("room", "==", data.room)
      .where("reason", "==", "camera_off")
      .get()
      .catch(() => null);
    if (kicks) {
      const stale = kicks.docs.filter((d) => {
        if (d.id === body.reqId) return false;
        const st = (d.data() as WaitingRoomDoc).status;
        return st === "waiting" || st === "denied";
      });
      if (stale.length) {
        const b = db.batch();
        stale.forEach((d) => {
          b.update(d.ref, { status: "ended" });
          wrPublish(`wr:${d.id}`, "changed");
        });
        await b.commit().catch(() => {});
      }
    }""")

print("ALL DONE")
