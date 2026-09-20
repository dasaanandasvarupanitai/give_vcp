import pathlib

def patch(path, old, new):
    p = pathlib.Path(path)
    s = p.read_text(encoding="utf-8")
    assert old in s, f"MISS {path}: {old[:80]!r}"
    p.write_text(s.replace(old, new, 1), encoding="utf-8")
    print(f"OK {path}")

# 1. ONLY the host joins unmuted; co-hosts join muted (they can unmute — staff).
patch("app/api/token/route.ts",
"""  // Students and guests ALWAYS join muted (staff unaffected). The host's
  // old autoMute checkbox is superseded by this default.
  const startMuted = !isStaffRole;""",
"""  // ONLY the host joins with mic open. Co-hosts, students, guests all join
  // muted (co-hosts can unmute — staff; students need the host's toggle).
  const startMuted = role !== "host";""")

# 2. "Allow students to unmute" defaults OFF — server-enforced via token sources.
patch("app/api/token/route.ts",
"  const canUnmute = isStaffRole || roomData?.allowUnmute !== false;",
"  const canUnmute = isStaffRole || roomData?.allowUnmute === true;")

# flags snapshot in the token response
patch("app/api/token/route.ts",
"        allowUnmute: roomData?.allowUnmute !== false,",
"        allowUnmute: roomData?.allowUnmute === true,")

# controls: state snapshot default
patch("app/api/controls/route.ts",
"      allowUnmute: fd.allowUnmute !== false,",
"      allowUnmute: fd.allowUnmute === true,")

# controls: Redis mirror default
patch("app/api/controls/route.ts",
"""      await setFlagsRedis(room, {
        autoMute: fd.autoMute === true,
        allowUnmute: fd.allowUnmute !== false,
        allowShare: fd.allowShare === true,
      }); // mirror to Redis for late joiners""",
"""      await setFlagsRedis(room, {
        autoMute: fd.autoMute === true,
        allowUnmute: fd.allowUnmute === true,
        allowShare: fd.allowShare === true,
      }); // mirror to Redis for late joiners""")

print("ALL DONE")
