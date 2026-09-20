/**
 * Next.js instrumentation — starts the in-app cron on the Node.js runtime.
 * Every minute: enforce the 5-minute camera rule and sweep stale
 * one-device flags. Disable with ENABLE_CRON=false (e.g. when using an
 * external cron hitting /api/cron/camera-check).
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.ENABLE_CRON === "false") return;

  const cron = (await import("node-cron")).default;
  const { enforceCameraRule } = await import("./lib/proctor");
  const { adminDb } = await import("./lib/firebase-admin");
  const { COL } = await import("./lib/types");

  // Stale active_sessions (one-device flags) — cleared if no heartbeat for 3 min.
  cron.schedule("*/1 * * * *", async () => {
    try {
      const cutoff = Date.now() - 3 * 60 * 1000;
      // lastSeen is stored as epoch-ms NUMBER — comparing with a Date/Timestamp
      // never matches (type mismatch) and silently deletes nothing.
      const snap = await adminDb()
        .collection(COL.activeSessions)
        .where("lastSeen", "<", cutoff)
        .get();
      await Promise.all(snap.docs.map((d) => d.ref.delete()));
      if (snap.size) console.log(`[cron] heartbeat sweep cleared ${snap.size} stale lock(s)`);
    } catch (err) {
      console.error("[cron] heartbeat sweep failed", err);
    }
  });

  cron.schedule("*/1 * * * *", async () => {
    try {
      const res = await enforceCameraRule();
      // One line every run — proves the rule executed and with what numbers.
      console.log(`[cron] camera rule: watched=${res.watched} offNow=${res.offNow.length} kicked=${res.kicked.join(",") || "none"}`);
    } catch (err) {
      console.error("[cron] camera rule failed", err);
    }
  });

  console.log("[cron] proctoring cron started");
}
