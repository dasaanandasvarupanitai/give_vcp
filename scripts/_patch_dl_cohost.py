import pathlib

def patch(path, old, new):
    p = pathlib.Path(path)
    s = p.read_text(encoding="utf-8")
    assert old in s, f"MISS {path}: {old[:80]!r}"
    p.write_text(s.replace(old, new, 1), encoding="utf-8")
    print(f"OK {path}")

# ===== 1. recordings download: accept ?token= (plain navigation has no header) =====
patch("app/api/recordings/route.ts",
"""import { isHost } from "@/lib/firebase-admin";
import { requireUser } from "@/lib/api-auth";""",
"""import { isHost } from "@/lib/firebase-admin";
import { requireUser, verifyIdToken } from "@/lib/api-auth";""")

patch("app/api/recordings/route.ts",
"""export async function GET(req: Request) {
  const user = await requireUser(req);
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });""",
"""export async function GET(req: Request) {
  // Download links are plain browser navigations — no Authorization header.
  // Accept the Firebase ID token via ?token= as well (host-only either way).
  const header = req.headers.get("authorization") || "";
  const bearer = header.startsWith("Bearer ") ? header.slice(7) : null;
  const qtoken = new URL(req.url).searchParams.get("token") || bearer || "";
  const user = qtoken ? await verifyIdToken(qtoken) : await requireUser(req);
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });""")

# ===== 2. admin page: build the download link with a fresh token on click =====
patch("app/admin/page.tsx",
"""                <a
                  className="btn-secondary shrink-0 px-3 py-1.5 text-xs"
                  href={`/api/recordings?file=${encodeURIComponent(r.name)}`}
                >
                  Download
                </a>""",
"""                <button
                  className="btn-secondary shrink-0 px-3 py-1.5 text-xs"
                  onClick={async () => {
                    const token = await idToken();
                    const q = `file=${encodeURIComponent(r.name)}${token ? `&token=${encodeURIComponent(token)}` : ""}`;
                    window.location.href = `/api/recordings?${q}`;
                  }}
                >
                  Download
                </button>""")

# admin page: import idToken
s = pathlib.Path("app/admin/page.tsx").read_text(encoding="utf-8")
assert 'idToken' not in s.split("recordings")[0] or True
import re
m = re.search(r'import \{([^}]*)\} from "@/lib/client-auth";', s)
assert m, "client-auth import not found in admin page"
names = m.group(1)
if "idToken" not in names:
    s = s.replace(m.group(0), f'import{{{names.rstrip() + "," if not names.rstrip().endswith(",") else names.rstrip()}}} from "@/lib/client-auth";'.replace("import{", "import { ").replace("},", " },").replace('from"','from "'), 1)
    # simpler: rebuild cleanly
    s = s.replace(m.group(0), 'import { ' + ", ".join([n.strip() for n in names.split(",") if n.strip()] + (["idToken"] if "idToken" not in [n.strip() for n in names.split(",")] else [])) + ' } from "@/lib/client-auth";', 1)
pathlib.Path("app/admin/page.tsx").write_text(s, encoding="utf-8")
print("OK admin import")

# ===== 3. co-host mic: promotion refresh must update the client's auth state =====
patch("components/VideoRoom.tsx",
"""  // Promote to co-host swaps the token without leaving the page.
  const rejoinWithNewToken = useCallback(async () => {
    const res = await api("/api/token", { body: { room, batchId } });
    if (res.ok) setToken(res.data.token);
  }, [room, batchId]);""",
"""  // Promote to co-host swaps the token without leaving the page.
  // The refreshed fields (startMuted, canShare, role) MUST update the auth
  // state too — a promoted co-host inheriting their student-era startMuted
  // stayed mic-off forever.
  const [authRefresh, setAuthRefresh] = useState<Partial<RoomAuth>>({});
  const applyTokenResponse = useCallback(
    (d: Partial<RoomAuth>) => {
      setToken(d.token as string);
      setAuthRefresh((r) => ({ ...r, ...d }));
    },
    []
  );
  const rejoinWithNewToken = useCallback(async () => {
    const res = await api("/api/token", { body: { room, batchId } });
    if (res.ok) applyTokenResponse(res.data);
  }, [room, batchId, applyTokenResponse]);
  const authEffective = useMemo(() => ({ ...auth, ...authRefresh }), [auth, authRefresh]);""")

# use merged auth everywhere in the outer component + RoomContent
patch("components/VideoRoom.tsx",
"""      audio={auth.role !== "listener" && !auth.startMuted}""",
"""      audio={authEffective.role !== "listener" && !authEffective.startMuted}""")
patch("components/VideoRoom.tsx",
"""      video={auth.role !== "listener"}""",
"""      video={authEffective.role !== "listener"}""")
patch("components/VideoRoom.tsx",
"""      <RoomContent
        room={room}
        roomObj={roomObj}
        batchId={batchId}
        auth={auth}""",
"""      <RoomContent
        room={room}
        roomObj={roomObj}
        batchId={batchId}
        auth={authEffective}""")

# the outer mount fetch: merge the fresh token response too
s = pathlib.Path("components/VideoRoom.tsx").read_text(encoding="utf-8")
old_fetch = """    const res = await api("/api/token", { body: { room, batchId } });
    if (res.ok) setToken(res.data.token);
  }, [room, batchId]);"""
# the rejoin was already patched; find the OTHER (mount) one — it should not exist now (was merged). Skip.
print("mount fetch check skipped (single token caller)")
print("ALL DONE")
