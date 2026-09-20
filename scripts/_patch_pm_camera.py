import pathlib

def patch(path, old, new):
    p = pathlib.Path(path)
    s = p.read_text(encoding="utf-8")
    assert old in s, f"MISS {path}: {old[:80]!r}"
    p.write_text(s.replace(old, new, 1), encoding="utf-8")
    print(f"OK {path}")

# ===== 1. PM rule fixed: students MAY private-message staff. Reject only
# student -> non-staff. (The old check rejected any non-staff SENDER —
# blocking student-to-host entirely.) =====
patch("app/api/room/say/route.ts",
"""  // Private-chat rules (server-enforced): staff may PM anyone; students may
  // PM staff only; Everyone is always allowed.
  if (to !== "*" && to !== identity) {
    if (!staff.has(to)) return NextResponse.json({ error: "unknown_target" }, { status: 400 });
    if (!isStaff) return NextResponse.json({ error: "private_chat_forbidden" }, { status: 403 });
  }""",
"""  // Private-chat rules (server-enforced): staff may PM anyone; students may
  // PM staff only (the target must be staff); Everyone is always allowed.
  if (to !== "*" && to !== identity) {
    if (!isStaff && !staff.has(to)) {
      return NextResponse.json({ error: "private_chat_forbidden" }, { status: 403 });
    }
  }""")

# ===== 2. camera_kick: free the camera device BEFORE the waiting screen =====
patch("components/VideoRoom.tsx",
"""        case "camera_kick": {
          // The camera rule removed us — show the waiting room, not the exit.
          onCameraKicked(msg.reqId || "");
          break;
        }""",
"""        case "camera_kick": {
          // The camera rule removed us — show the waiting room, not the exit.
          // Release the camera device FIRST: Firefox refuses a second capture
          // while the class track is still open ("device busy").
          try {
            await localParticipant?.setCameraEnabled(false);
            const camPub = localParticipant?.cameraTrackPublication;
            (camPub?.track as unknown as { mediaStreamTrack?: MediaStreamTrack } | undefined)
              ?.mediaStreamTrack?.stop();
          } catch {
            /* best effort */
          }
          onCameraKicked(msg.reqId || "");
          break;
        }""")

# ===== 3. CameraArmer: honest error messages per failure type =====
patch("components/CameraArmer.tsx",
"""    } catch {
      setState("error");
      setError("Camera access was blocked. Allow the camera and try again.");
    }""",
"""    } catch (err) {
      const name = (err as { name?: string })?.name || "";
      setState("error");
      if (name === "NotAllowedError" || name === "SecurityError") {
        setError("Camera permission is blocked for this site. Allow the camera in the address bar, then try again.");
      } else if (name === "NotReadableError" || name === "AbortError" || name === "OverconstrainedError") {
        setError("The camera is busy in another app or tab. Close it and tap the button again.");
      } else {
        setError("Could not start the camera. Try again.");
      }
    }""")

print("ALL DONE")
