"use client";

import type { ImageSegmenter } from "@mediapipe/tasks-vision";

/**
 * Virtual backgrounds with MediaPipe (WASM) + Canvas. Modes: off | blur |
 * image. Produces a canvas video track that replaces the raw camera track in
 * LiveKit. All processing runs on each participant's OWN device — the server
 * never sees a single frame of it.
 *
 * Quality stack (Zoom-grade):
 *  - selfie_multiclass_256x256 model: separates hair / skin / clothes from
 *    the background with SOFT confidence edges (far sharper than the binary
 *    selfie_segmenter; falls back to it if the bigger model cannot load).
 *  - Temporal EMA smoothing of the mask — kills edge flicker frame to frame.
 *  - Frame-skip: segmentation runs every 2nd frame and the smoothed mask is
 *    reused between — halves the cost so weak phones/CPU-only machines stay
 *    smooth.
 *  - GPU delegate first, CPU fallback at init AND mid-class (context loss).
 */

const MULTICLASS_MODEL = "/models/selfie_multiclass_256x256.tflite";
const SEGMENTER_MODEL = "/models/selfie_segmenter.tflite";
const WASM_CDN = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm";

type Mode = "off" | "blur" | "image";

export class BackgroundProcessor {
  private segmenter: ImageSegmenter | null = null;
  /** Which pipeline is active — multiclass gives confidence masks. */
  private multiclass = false;
  private video: HTMLVideoElement | null = null;
  private canvas: HTMLCanvasElement | null = null;
  private raf = 0;
  private running = false;
  private mode: Mode = "off";
  private imageEl: HTMLImageElement | null = null;
  private bgCanvas = document.createElement("canvas");
  private maskCanvas = document.createElement("canvas");
  /** Mask native resolution (256x256 multiclass, 256x256 segmenter). */
  private maskW = 0;
  private maskH = 0;
  /** Temporal smoothing state: previous background-confidence plane. */
  private prevBg: Float32Array | null = null;
  private frameNo = 0;
  private fails = 0;
  private rebuilding = false;

  private static async buildSegmenter(multiclass: boolean, delegate: "GPU" | "CPU"): Promise<ImageSegmenter> {
    const vision = await import("@mediapipe/tasks-vision");
    const fileset = await vision.FilesetResolver.forVisionTasks(WASM_CDN);
    return vision.ImageSegmenter.createFromOptions(fileset, {
      baseOptions: {
        modelAssetPath: multiclass ? MULTICLASS_MODEL : SEGMENTER_MODEL,
        delegate,
      },
      runningMode: "VIDEO",
      outputCategoryMask: !multiclass,
      outputConfidenceMasks: multiclass,
    });
  }

  static async create(): Promise<BackgroundProcessor | null> {
    const p = new BackgroundProcessor();
    for (const [model, delegate] of [
      [true, "GPU"],
      [true, "CPU"],
      [false, "GPU"],
      [false, "CPU"],
    ] as const) {
      try {
        p.segmenter = await BackgroundProcessor.buildSegmenter(model, delegate);
        p.multiclass = model;
        console.log(`[background] ${model ? "multiclass" : "segmenter"} model on ${delegate}`);
        return p;
      } catch (err) {
        console.warn(`[background] ${model ? "multiclass" : "segmenter"}/${delegate} unavailable`, err);
      }
    }
    console.error("[background] no segmentation model could load — backgrounds disabled");
    return null;
  }

  setMode(mode: Mode, image?: HTMLImageElement) {
    this.mode = mode;
    this.imageEl = image || this.imageEl;
  }

  /** Starts the render loop; returns the canvas to capture a track from. */
  start(video: HTMLVideoElement): HTMLCanvasElement {
    this.stop();
    this.video = video;
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth || 640;
    canvas.height = video.videoHeight || 480;
    this.canvas = canvas;
    this.running = true;
    const loop = () => {
      if (!this.running) return;
      this.renderFrame();
      this.raf = requestAnimationFrame(loop);
    };
    this.raf = requestAnimationFrame(loop);
    return canvas;
  }

  stop() {
    this.running = false;
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  private async rebuildOnCpu() {
    if (this.rebuilding) return;
    this.rebuilding = true;
    try {
      this.segmenter = await BackgroundProcessor.buildSegmenter(this.multiclass, "CPU");
      this.fails = 0;
      console.warn("[background] GPU inference failing — switched to CPU segmentation");
    } catch (err) {
      console.error("[background] CPU rebuild failed — backgrounds disabled", err);
    } finally {
      this.rebuilding = false;
    }
  }

  private renderFrame() {
    const video = this.video;
    const canvas = this.canvas;
    const seg = this.segmenter;
    if (!video || !canvas || video.readyState < 2) return;
    if (canvas.width !== video.videoWidth && video.videoWidth) {
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    if (this.mode === "off" || !seg) {
      ctx.filter = "none";
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      return;
    }

    // Sharp person frame first.
    ctx.filter = "none";
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

    // Background layer: blurred video or a static image.
    const bg = this.bgCanvas;
    if (bg.width !== canvas.width) {
      bg.width = canvas.width;
      bg.height = canvas.height;
    }
    const bgCtx = bg.getContext("2d");
    if (!bgCtx) return;

    // Segmentation every 2nd frame — between, reuse the smoothed mask (the
    // temporal smoothing makes the reuse invisible and halves device cost).
    this.frameNo++;
    const shouldSegment = this.frameNo % 2 === 0 || !this.prevBg;

    if (shouldSegment) {
      try {
        const result = seg.segmentForVideo(video, performance.now());
        if (this.multiclass) {
          // Confidence masks: index 0 = background. Person = 1 - bgConf.
          const masks = (result as { confidenceMasks?: { getAsFloat32Array(): Float32Array; width: number; height: number }[] }).confidenceMasks;
          const bgMask = masks && masks[0];
          if (bgMask) this.applyConfidenceMask(bgMask.getAsFloat32Array(), bgMask.width, bgMask.height);
        } else {
          const mask = (result as { categoryMask?: { getAsUint8Array(): Uint8Array; width: number; height: number } }).categoryMask;
          if (mask) this.applyCategoryMask(mask.getAsUint8Array(), mask.width, mask.height);
        }
        result.close();
        this.fails = 0;
      } catch (err) {
        this.fails++;
        if (this.fails > 20) void this.rebuildOnCpu();
        else console.warn("[background] frame skipped", err);
      }
    }

    if (!this.prevBg) return; // first mask not ready yet — pass-through frame

    // Paint the smoothed mask into maskCanvas (white RGB, bg-alpha channel).
    const mctx = this.maskCanvas.getContext("2d");
    if (!mctx || this.maskW === 0) return;
    const img = mctx.createImageData(this.maskW, this.maskH);
    const prev = this.prevBg;
    for (let i = 0; i < prev.length; i++) {
      img.data[i * 4] = 255;
      img.data[i * 4 + 1] = 255;
      img.data[i * 4 + 2] = 255;
      img.data[i * 4 + 3] = Math.max(0, Math.min(255, Math.round(prev[i] * 255)));
    }
    mctx.putImageData(img, 0, 0);

    bgCtx.filter = "none";
    if (this.mode === "blur") {
      // Downscale-then-upscale gives a natural cheap blur; CSS blur finishes.
      const small = document.createElement("canvas");
      small.width = Math.max(1, Math.floor(bg.width / 6));
      small.height = Math.max(1, Math.floor(bg.height / 6));
      const sctx = small.getContext("2d");
      if (!sctx) return;
      sctx.drawImage(video, 0, 0, small.width, small.height);
      bgCtx.imageSmoothingEnabled = true;
      bgCtx.drawImage(small, 0, 0, bg.width, bg.height);
      bgCtx.filter = "blur(6px) brightness(1.04)";
      bgCtx.drawImage(small, 0, 0, bg.width, bg.height);
      bgCtx.filter = "none";
    } else if (this.imageEl) {
      const scale = Math.max(bg.width / this.imageEl.width, bg.height / this.imageEl.height);
      const w = this.imageEl.width * scale;
      const h = this.imageEl.height * scale;
      bgCtx.drawImage(this.imageEl, (bg.width - w) / 2, (bg.height - h) / 2, w, h);
    } else {
      return;
    }

    // Composite: keep the bg layer only where there is no person. Soft alpha
    // + a 1.5px feather — the multiclass mask is sharp enough that a heavy
    // feather (which read as a halo) is no longer needed.
    bgCtx.filter = "blur(1.5px)";
    bgCtx.globalCompositeOperation = "destination-in";
    bgCtx.drawImage(this.maskCanvas, 0, 0, canvas.width, canvas.height);
    bgCtx.filter = "none";
    bgCtx.globalCompositeOperation = "source-over";

    ctx.drawImage(bg, 0, 0, canvas.width, canvas.height);
  }

  /** Multiclass: Float32 background-confidence plane, with EMA smoothing. */
  private applyConfidenceMask(data: Float32Array, w: number, h: number) {
    this.ensureMaskSize(w, h);
    const n = Math.min(data.length, w * h);
    if (!this.prevBg || this.prevBg.length !== n) this.prevBg = new Float32Array(n);
    const prev = this.prevBg;
    for (let i = 0; i < n; i++) {
      // EMA: 65% history + 35% new — stable edges, no flicker.
      prev[i] = prev[i] * 0.65 + data[i] * 0.35;
    }
  }

  /** Binary segmenter fallback: category 0 = person, nonzero = background. */
  private applyCategoryMask(data: Uint8Array, w: number, h: number) {
    this.ensureMaskSize(w, h);
    const n = Math.min(data.length, w * h);
    if (!this.prevBg || this.prevBg.length !== n) this.prevBg = new Float32Array(n);
    const prev = this.prevBg;
    for (let i = 0; i < n; i++) {
      const bg = data[i] !== 0 ? 1 : 0;
      prev[i] = prev[i] * 0.65 + bg * 0.35;
    }
  }

  private ensureMaskSize(w: number, h: number) {
    if (this.maskW !== w || this.maskH !== h) {
      this.maskW = w;
      this.maskH = h;
      this.maskCanvas.width = w;
      this.maskCanvas.height = h;
      this.prevBg = null;
    }
  }
}
