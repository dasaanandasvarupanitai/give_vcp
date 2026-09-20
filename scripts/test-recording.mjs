// Recording pipeline end-to-end test (no browser needed):
// create room → start audio-only egress → check status → stop → delete.
import { readFileSync } from "node:fs";

const env = Object.fromEntries(
  readFileSync(new URL("../.env", import.meta.url), "utf8")
    .split(/\r?\n/)
    .filter((l) => /^[A-Z_]+=/.test(l))
    .map((l) => {
      const i = l.indexOf("=");
      let v = l.slice(i + 1).trim();
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
      return [l.slice(0, i), v];
    })
);

const { RoomServiceClient, EgressClient, EncodedFileOutput, EncodedFileType } = await import("livekit-server-sdk");
// From Windows we reach LiveKit through the mirrored loopback.
const LIVEKIT = "http://localhost:7880";
const rs = new RoomServiceClient(LIVEKIT, env.LIVEKIT_API_KEY, env.LIVEKIT_API_SECRET);
const eg = new EgressClient(LIVEKIT, env.LIVEKIT_API_KEY, env.LIVEKIT_API_SECRET);

const room = "rec-test-" + Date.now().toString(36);
console.log("1. creating room", room);
await rs.createRoom({ name: room });

try {
  console.log("2. starting audio-only egress…");
  const t0 = Date.now();
  const fileOutput = new EncodedFileOutput({
    filepath: `/app/recordings/${room}.mp3`,
    fileType: EncodedFileType.MP3,
  });
  const info = await eg.startRoomCompositeEgress(room, fileOutput, "speaker", undefined, true);
  console.log(`   started in ${Date.now() - t0}ms, egressId=${info.egressId}, status=${info.status}`);

  await new Promise((r) => setTimeout(r, 4000));
  const list = await eg.listEgress(room);
  console.log("3. status after 4s:", list.map((e) => `${e.egressId.slice(0, 8)}:${e.status}`).join(", "));

  console.log("4. stopping…");
  await eg.stopEgress(info.egressId);
  console.log("   stopped OK");
} catch (e) {
  console.log("   EGRESS FAILED:", e.message);
} finally {
  await rs.deleteRoom(room).catch(() => {});
  console.log("5. test room deleted");
}
process.exit(0);
