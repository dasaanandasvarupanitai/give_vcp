"use client";

import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/client-auth";
import { IconVideo, IconVideoOff } from "./Icons";

/**
 * "Turn on camera" for the kicked-student waiting screen. Arms the camera
 * locally (getUserMedia), tells the server, and the server auto-admits —
 * the student returns to class automatically, camera live.
 */
export default function CameraArmer({ reqId, room }: { reqId: string; room?: string }) {
  const [state, setState] = useState<"off" | "arming" | "on" | "error">("off");
  const [error, setError] = useState("");
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const stopPreview = () => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
  };

  useEffect(() => stopPreview, []);

  const arm = async () => {
    setState("arming");
    setError("");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 640 }, height: { ideal: 360 } },
        audio: false,
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play().catch(() => {});
      }
      setState("on");
      const res = await api("/api/waiting-room/camera", { body: { reqId, room } });
      if (!res.ok) {
        setError(res.data?.error || "Could not notify the host.");
      }
    } catch (err) {
      const name = (err as { name?: string })?.name || "";
      setState("error");
      if (name === "NotAllowedError" || name === "SecurityError") {
        setError("Camera permission is blocked for this site. Allow the camera in the address bar, then try again.");
      } else if (name === "NotReadableError" || name === "AbortError" || name === "OverconstrainedError") {
        setError("The camera is busy in another app or tab. Close it and tap the button again.");
      } else {
        setError("Could not start the camera. Try again.");
      }
    }
  };

  return (
    <div className="w-full space-y-2">
      {state === "on" ? (
        <div className="flex items-center justify-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm font-medium text-emerald-700">
          <IconVideo className="h-4 w-4" />
          Camera is on — taking you back to class…
        </div>
      ) : (
        <button
          className="btn-primary flex w-full items-center justify-center gap-2"
          onClick={arm}
          disabled={state === "arming"}
        >
          {state === "arming" ? <IconVideoOff className="h-4 w-4" /> : <IconVideo className="h-4 w-4" />}
          {state === "arming" ? "Starting camera…" : "Turn on camera & return to class"}
        </button>
      )}
      {/* Local preview — confirms to the student the camera is really live. */}
      <video
        ref={videoRef}
        muted
        playsInline
        className={`mx-auto w-full max-w-xs rounded-xl border-2 border-slate-200 bg-slate-900 ${state === "on" ? "" : "hidden"}`}
      />
      {error && <p className="text-center text-xs text-red-500">{error}</p>}
    </div>
  );
}
