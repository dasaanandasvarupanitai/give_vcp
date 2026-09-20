import pathlib

def patch(path, old, new):
    p = pathlib.Path(path)
    s = p.read_text(encoding="utf-8")
    assert old in s, f"MISS {path}: {old[:80]!r}"
    p.write_text(s.replace(old, new, 1), encoding="utf-8")
    print(f"OK {path}")

# ===== recordings route: DELETE handler (host-only, same auth as GET) =====
patch("app/api/recordings/route.ts",
"""  if (!existsSync(RECORDINGS_DIR)) return NextResponse.json({ recordings: [] });""",
"""  if (!existsSync(RECORDINGS_DIR)) return NextResponse.json({ recordings: [] });
  return NextResponse.json({ recordings });""")

# append DELETE export at end of file
s = pathlib.Path("app/api/recordings/route.ts").read_text(encoding="utf-8")
if "export async function DELETE" not in s:
    s += """
/** DELETE ?file=<name> — host-only permanent removal of one recording. */
export async function DELETE(req: Request) {
  const header = req.headers.get("authorization") || "";
  const bearer = header.startsWith("Bearer ") ? header.slice(7) : null;
  const qtoken = new URL(req.url).searchParams.get("token") || bearer || "";
  const user = qtoken ? await verifyIdToken(qtoken) : await requireUser(req);
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (!(await isHost(user.email, user.uid))) {
    return NextResponse.json({ error: "host_only" }, { status: 403 });
  }

  const file = new URL(req.url).searchParams.get("file");
  const name = safeName(file || "");
  if (!name) return NextResponse.json({ error: "bad_filename" }, { status: 400 });
  const full = path.join(RECORDINGS_DIR, name);
  if (!existsSync(full)) return NextResponse.json({ error: "not_found" }, { status: 404 });
  await unlink(full).catch(() => {});
  console.log(`[recordings] ${user.email} deleted ${name}`);
  return NextResponse.json({ ok: true, deleted: name });
}
"""
    # unlink import
    s = s.replace('import { readdir, stat } from "node:fs/promises";',
                  'import { readdir, stat, unlink } from "node:fs/promises";')
pathlib.Path("app/api/recordings/route.ts").write_text(s, encoding="utf-8")
print("OK DELETE handler")

# ===== admin UI: Delete button with confirm =====
patch("app/admin/page.tsx",
"""                <button
                  className="btn-secondary shrink-0 px-3 py-1.5 text-xs"
                  onClick={async () => {
                    const token = await idToken();
                    const q = `file=${encodeURIComponent(r.name)}${token ? `&token=${encodeURIComponent(token)}` : ""}`;
                    window.location.href = `/api/recordings?${q}`;
                  }}
                >
                  Download
                </button>""",
"""                <button
                  className="btn-secondary shrink-0 px-3 py-1.5 text-xs"
                  onClick={async () => {
                    const token = await idToken();
                    const q = `file=${encodeURIComponent(r.name)}${token ? `&token=${encodeURIComponent(token)}` : ""}`;
                    window.location.href = `/api/recordings?${q}`;
                  }}
                >
                  Download
                </button>
                <button
                  className="btn-danger shrink-0 px-3 py-1.5 text-xs"
                  onClick={async () => {
                    if (!confirm(`Permanently delete ${r.name}? This cannot be undone.`)) return;
                    const res = await api(`/api/recordings?file=${encodeURIComponent(r.name)}`, { method: "DELETE" });
                    if (res.ok) {
                      setRecordings((list) => list.filter((x) => x.name !== r.name));
                    } else {
                      setMsg(`Delete failed (HTTP ${res.status}): ${res.data?.error || "unknown"}`);
                    }
                  }}
                >
                  Delete
                </button>""")

print("ALL DONE")
