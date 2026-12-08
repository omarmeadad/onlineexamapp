/**
 * On-device camera analysis. Two AI models run in the browser, from our own origin:
 *
 *   - @vladmandic/human (BlazeFace + FaceMesh): faces, and head pose for "looking away"
 *   - YOLOv8n on onnxruntime-web (gadgets.ts): phones, tablets, laptops and second screens
 *
 * Nothing leaves the browser except the flag type and, for gadget and face violations,
 * one small JPEG frame as evidence (gadget frames are annotated with the detected box).
 */
import type { Human as HumanType } from "@vladmandic/human"
import { createJudge, type Flag } from "./judge"
import { micMeter } from "./media"
import { annotatedSnapshot, createGadgetJudge, detectGadgets, loadGadgetModel, type GadgetHit } from "./gadgets"

let humanPromise: Promise<HumanType> | null = null

/** Loads the face models once (about 3 MB, cached by the browser afterwards). */
export function loadDetector() {
  humanPromise ??= (async () => {
    const { default: Human } = await import("@vladmandic/human")
    const human = new Human({
      modelBasePath: "/models/",
      backend: "webgl",
      warmup: "none",
      cacheSensitivity: 0,
      filter: { enabled: false },
      face: {
        enabled: true,
        detector: { modelPath: "blazeface.json", rotation: false, maxDetected: 3, minConfidence: 0.5, skipFrames: 0, skipTime: 0 },
        mesh: { enabled: true, modelPath: "facemesh.json" },
        iris: { enabled: false },
        emotion: { enabled: false },
        description: { enabled: false },
        antispoof: { enabled: false },
        liveness: { enabled: false },
        attention: { enabled: false },
      },
      object: { enabled: false }, // gadgets are found by YOLOv8n (gadgets.ts), which is far more accurate
      body: { enabled: false },
      hand: { enabled: false },
      gesture: { enabled: false },
      segmentation: { enabled: false },
    } as any)
    await human.load()
    return human
  })()
  // The gadget model loads in parallel.
  loadGadgetModel().catch(() => {})
  return humanPromise
}

export type Observation = { faces: number; yaw?: number; pitch?: number }

export async function observe(video: HTMLVideoElement): Promise<Observation> {
  const human = await loadDetector()
  const r = await human.detect(video)
  const face = r.face.length === 1 ? r.face[0] : undefined
  return { faces: r.face.length, yaw: face?.rotation?.angle.yaw, pitch: face?.rotation?.angle.pitch }
}

/** Small JPEG of the current camera frame (base64, ~15–30 KB). */
export function snapshot(video: HTMLVideoElement) {
  const w = 320
  const h = Math.round((video.videoHeight / video.videoWidth) * w) || 240
  const canvas = document.createElement("canvas")
  canvas.width = w
  canvas.height = h
  canvas.getContext("2d")!.drawImage(video, 0, 0, w, h)
  return canvas.toDataURL("image/jpeg", 0.6).split(",")[1]
}

export type GadgetDetail = { device: GadgetHit["device"]; label: string; confidence: number; box: GadgetHit["box"] }
export type FlagType = Flag | "GADGET_DETECTED"

/**
 * Runs the detection loops on the camera stream and calls onFlag for each violation.
 * Faces every `everyMs`, gadgets every `gadgetEveryMs` (YOLO is heavier). Returns a stop function.
 */
export function startWatching(
  stream: MediaStream,
  onFlag: (flag: FlagType, jpeg?: string, detail?: GadgetDetail) => void,
  everyMs = 800,
  gadgetEveryMs = 1500,
) {
  const video = document.createElement("video")
  video.muted = true
  video.playsInline = true
  video.srcObject = stream
  video.play().catch(() => {})
  const mic = stream.getAudioTracks().length ? micMeter(stream) : null
  const judge = createJudge()
  const gadgetJudge = createGadgetJudge()
  let voiceFrames = 0
  let voiceSamples = 0
  let stopped = false

  // Voice is sampled more often than video, then summarised per video frame.
  const voiceTimer = window.setInterval(() => {
    voiceSamples++
    if (mic && mic.level() > 0.12) voiceFrames++
  }, 100)

  const faceTick = async () => {
    if (stopped) return
    try {
      if (video.readyState >= 2) {
        const o = await observe(video)
        // Voice for at least half of the time since the last frame. A fraction, not a count, so a
        // slow device (longer gaps between frames) does not turn a short sound into "talking".
        const voice = voiceSamples > 0 && voiceFrames / voiceSamples >= 0.5
        voiceFrames = 0
        voiceSamples = 0
        for (const flag of judge({ t: performance.now(), ...o, voice })) {
          const evidence = flag === "NO_FACE" || flag === "MULTIPLE_FACES" ? snapshot(video) : undefined
          onFlag(flag, evidence)
        }
      }
    } catch {
      /* a failed frame is skipped */
    }
    if (!stopped) window.setTimeout(faceTick, everyMs)
  }

  const gadgetTick = async () => {
    if (stopped) return
    try {
      if (video.readyState >= 2) {
        const { hits } = await detectGadgets(video)
        for (const hit of gadgetJudge(performance.now(), hits)) {
          onFlag("GADGET_DETECTED", annotatedSnapshot(video, [hit]), { device: hit.device, label: hit.label, confidence: hit.confidence, box: hit.box })
        }
      }
    } catch {
      /* model still loading or a failed frame: try again next tick */
    }
    if (!stopped) window.setTimeout(gadgetTick, gadgetEveryMs)
  }

  faceTick()
  gadgetTick()

  return () => {
    stopped = true
    window.clearInterval(voiceTimer)
    mic?.close()
    video.srcObject = null
  }
}
