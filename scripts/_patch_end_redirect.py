import pathlib

def patch(path, old, new):
    p = pathlib.Path(path)
    s = p.read_text(encoding="utf-8")
    assert old in s, f"MISS {path}: {old[:80]!r}"
    p.write_text(s.replace(old, new, 1), encoding="utf-8")
    print(f"OK {path}")

# Host End → straight to /admin (the old handler navigated home instead).
patch("components/VideoRoom.tsx",
"""                  await api("/api/controls", { body: { action: "end_class", room } });
                  window.location.href = "/?ended=1";""",
"""                  await api("/api/controls", { body: { action: "end_class", room } });
                  if (auth.role === "host") {
                    window.location.replace("/admin");
                  } else {
                    window.location.href = "/?ended=1";
                  }""")

# end_class: give the "end" broadcast a moment to flush BEFORE the room dies,
# so students/guests actually get their farewell instead of a raw disconnect.
patch("app/api/controls/route.ts",
"""      await sendToRoom(room, { t: "end" });
      await svc.deleteRoom(room).catch(() => {});
      return NextResponse.json({ ok: true });""",
"""      await sendToRoom(room, { t: "end" });
      // Let the end broadcast flush before the room dies — otherwise clients
      // get a raw disconnect instead of their farewell screen.
      await new Promise((r) => setTimeout(r, 800));
      await svc.deleteRoom(room).catch(() => {});
      return NextResponse.json({ ok: true });""")

print("ALL DONE")
