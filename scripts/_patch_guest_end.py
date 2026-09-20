import pathlib

def patch(path, old, new):
    p = pathlib.Path(path)
    s = p.read_text(encoding="utf-8")
    assert old in s, f"MISS {path}: {old[:80]!r}"
    p.write_text(s.replace(old, new, 1), encoding="utf-8")
    print(f"OK {path}")

# ===== 1a. guests are admitted as role "guest" (student-like grants, cron-exempt) =====
patch("app/api/waiting-room/manage/route.ts",
"""    const role: "student" | "listener" = data.reason === "camera_off" ? "student" : "listener";""",
"""    // Guests are real participants now: same mic/camera/chat abilities as
    // students, but exempt from the camera rule (role "guest").
    const role: "student" | "guest" = data.reason === "camera_off" ? "student" : "guest";""")

# ===== 1b. chat tab visible for guests too =====
patch("components/VideoRoom.tsx",
"""              {tab === "chat" && user && (""",
"""              {tab === "chat" && (user || auth.role === "guest") && (""")

# ===== 1c. guests receive prompts (ask-to-unmute / ask-camera) like students =====
patch("components/VideoRoom.tsx",
"""          if (!mine || isListener || auth.role === "guest") return;""",
"""          if (!mine || isListener) return;""")

# ===== 1d. say route: guests authenticate via their server room session =====
patch("app/api/room/say/route.ts",
"""  const user = await requireUser(req);
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });""",
"""  const user = await requireUser(req); // guests have no Google session — session cookie below
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });""")

# replace identity/name resolution to support guest sessions
patch("app/api/room/say/route.ts",
"""  const identity = user.email; // stable lowercase identity""",
"""  // Identity: Google account email, or — for admitted guests — their server
  // room session (rsid HttpOnly cookie carries the guest_ id).
  let identity = user?.email || "";
  let displayName = user?.name || "";
  if (!identity) {
    const cookieHeader = req.headers.get("cookie") || "";
    const sid = cookieHeader
      .split(";")
      .map((c) => c.trim())
      .find((c) => c.startsWith("rsid="))
      ?.slice(5);
    const session = await getSession(sid);
    if (!session || !session.identity.startsWith("guest_")) {
      return NextResponse.json({ error: "unauthorized" }, { status: 401 });
    }
    identity = session.identity;
    displayName = session.name || session.identity;
  }""")

patch("app/api/room/say/route.ts",
"""  const msg: ChatMsg = {
    id: (body.id || `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`).slice(0, 40),
    from: identity,
    name: user.name || identity,
    text,
    to,
    at: Date.now(),
  };""",
"""  const msg: ChatMsg = {
    id: (body.id || `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`).slice(0, 40),
    from: identity,
    name: displayName || identity,
    text,
    to,
    at: Date.now(),
  };""")

patch("app/api/room/say/route.ts",
"""import { requireUser } from "@/lib/api-auth";""",
"""import { requireUser } from "@/lib/api-auth";
import { getSession } from "@/lib/room-sessions";""")

# user may be null on the guest path — the two `user?.` style uses are gone;
# check the log lines referencing user (they used user.email)
s = pathlib.Path("app/api/room/say/route.ts").read_text(encoding="utf-8")
s = s.replace("console.log(`[say] chat ${identity}", "console.log(`[say] chat ${identity}")
pathlib.Path("app/api/room/say/route.ts").write_text(s, encoding="utf-8")

# ===== 2a. class end: ONLY host goes to /admin; everyone else = farewell text, no links =====
patch("components/VideoRoom.tsx",
"""  useEffect(() => {
    if (classEnded && (auth.role === "host" || auth.role === "subhost")) {
      window.location.replace("/admin");
    }
  }, [classEnded, auth.role]);

  if (classEnded) {
    const portal = process.env.NEXT_PUBLIC_PORTAL_URL || "https://www.gauravani-institute.com";
    let bid = batchId;
    try {
      bid = bid || sessionStorage.getItem("pc_last_batch") || "";
    } catch {}
    return (
      <div className="mx-auto flex min-h-screen max-w-md flex-col items-center justify-center gap-3 px-4 text-center">
        <h1 className="text-xl font-bold">Hare Krishna! All glories to Srila Prabhupada!</h1>
        <p className="text-slate-600">Thank You for joining the class.</p>
        <a className="btn-primary" href={bid ? `${portal}/classroom/batches/${bid}` : `${portal}/classroom`}>
          Go back to your classroom
        </a>
      </div>
    );
  }""",
"""  useEffect(() => {
    if (classEnded && auth.role === "host") {
      window.location.replace("/admin");
    }
  }, [classEnded, auth.role]);

  if (classEnded) {
    // Everyone except the host gets the simple farewell — no links, no login.
    return (
      <div className="mx-auto flex min-h-screen max-w-md flex-col items-center justify-center gap-3 px-4 text-center">
        <h1 className="text-xl font-bold">Hare Krishna! All glories to Srila Prabhupada!</h1>
        <p className="text-slate-600">Thank You for joining the class.</p>
      </div>
    );
  }""")

# ===== 2b. waiting-screen ended state: same farewell, no portal link =====
patch("components/WaitingView.tsx",
"""  if (ended) {
    const portal = process.env.NEXT_PUBLIC_PORTAL_URL || "https://www.gauravani-institute.com";
    return (
      <div className="card mx-auto max-w-md space-y-3 text-center">
        <h2 className="text-lg font-bold">Hare Krishna! All glories to Srila Prabhupada!</h2>
        <p className="text-sm text-slate-600">Thank You for joining the class.</p>
        {ended.type === "student" && ended.batchId ? (
          <a className="btn-primary inline-block" href={`${portal}/classroom/batches/${ended.batchId}`}>
            Go back to your classroom
          </a>
        ) : (
          <p className="text-xs text-slate-400">You can close this page now.</p>
        )}
      </div>
    );
  }""",
"""  if (ended) {
    // Simple farewell for everyone — no links, no login.
    return (
      <div className="card mx-auto max-w-md space-y-3 text-center">
        <h2 className="text-lg font-bold">Hare Krishna! All glories to Srila Prabhupada!</h2>
        <p className="text-sm text-slate-600">Thank You for joining the class.</p>
        <p className="text-xs text-slate-400">You can close this page now.</p>
      </div>
    );
  }""")

# ===== 2c. home: staff straight to dashboard; students = farewell text only =====
patch("components/HomeRedirect.tsx",
"""  if (!farewell) return null;
  const portal = process.env.NEXT_PUBLIC_PORTAL_URL || "https://www.gauravani-institute.com";
  return (
    <div className="w-full max-w-md space-y-2 rounded-xl border border-slate-200 bg-slate-50 px-6 py-5 text-center">
      <p className="text-base font-bold text-slate-900">Hare Krishna! All glories to Srila Prabhupada!</p>
      <p className="text-sm text-slate-600">Thank You for joining the class.</p>
      <a className="btn-primary mt-2 inline-block" href={`${portal}/classroom/batches/${farewell.batchId}`}>
        Go back to your classroom
      </a>
    </div>
  );""",
"""  if (!farewell) return null;
  // Simple farewell — no links, no login.
  return (
    <div className="w-full max-w-md space-y-2 rounded-xl border border-slate-200 bg-slate-50 px-6 py-5 text-center">
      <p className="text-base font-bold text-slate-900">Hare Krishna! All glories to Srila Prabhupada!</p>
      <p className="text-sm text-slate-600">Thank You for joining the class.</p>
    </div>
  );""")

print("ALL DONE")
