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
  const { roomRedis } = await import("./lib/room-state");
  const { COL } = await import("./lib/types");
  /**
   * Leader lock: blue/green deploys mean two app containers can briefly (or
   * accidentally) run at once — the cron must fire on exactly ONE. Redis
   * SET NX, 55s TTL (cron ticks every 60s). Fail-open if Redis is down:
   * a double kick beats no proctoring at all.
   */
  const cronLeader = async (name: string): Promise<boolean> => {
    try {
      return (await roomRedis().set(`cronlock:${name}`, "1", "EX", 55, "NX")) === "OK";
    } catch {
      return true;
    }
  };

  // Stale active_sessions (one-device flags) — cleared if no heartbeat for 3 min.
  cron.schedule("*/1 * * * *", async () => {
    if (!(await cronLeader("sweep"))) return;
    try {
      const cutoff = Date.now() - 3 * 60 * 1000;
      // lastSeen is stored as epoch-ms NUMBER — comparing with a Date/Timestamp
      // never matches (type mismatch) and silently deletes nothing.
      const snap = await adminDb()
        .collection(COL.activeSessions)
        .where("lastSeen", "<", cutoff)
        .get();
      // Chunked batch deletes — after a long downtime this can be hundreds of
      // docs; a few hundred concurrent single deletes hammers the quota.
      for (let i = 0; i < snap.docs.length; i += 100) {
        const batch = adminDb().batch();
        snap.docs.slice(i, i + 100).forEach((d) => batch.delete(d.ref));
        await batch.commit();
      }
      if (snap.size) console.log(`[cron] heartbeat sweep cleared ${snap.size} stale lock(s)`);
    } catch (err) {
      console.error("[cron] heartbeat sweep failed", err);
    }
  });

  cron.schedule("*/1 * * * *", async () => {
    if (!(await cronLeader("camera"))) return;
    try {
      const res = await enforceCameraRule();
      // One line every run — proves the rule executed and with what numbers.
      console.log(`[cron] camera rule: watched=${res.watched} offNow=${res.offNow.length} kicked=${res.kicked.join(",") || "none"}`);
    } catch (err) {
      console.error("[cron] camera rule failed", err);
    }
  });

  // Admin console data: the SERVER pulls the batch snapshot from Firestore
  // every 30 minutes and holds it in Redis — page loads never hit Firestore.
  cron.schedule("*/30 * * * *", async () => {
    if (!(await cronLeader("adminwarm"))) return;
    try {
      const { kvWrap } = await import("./lib/kv");
      const { loadAdminSnapshot } = await import("./lib/portal");
      const snap = await kvWrap("admin:snapshot", 1800, loadAdminSnapshot);
      console.log(`[cron] admin snapshot refreshed: batches=${snap.batches.length} liveRooms=${snap.liveRooms.length}`);
    } catch (err) {
      console.error("[cron] admin snapshot refresh failed", err);
    }
  });

  console.log("[cron] proctoring cron started");
}
