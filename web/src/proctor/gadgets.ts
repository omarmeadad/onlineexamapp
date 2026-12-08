/**
 * AI gadget detection on the student's camera with YOLOv8n (COCO, 80 classes), run in the
 * browser by onnxruntime-web (WebAssembly). The model and runtime are served from our own
 * origin (/models, /ort), so no frame ever leaves the device unless a gadget is found, and
 * then only one annotated JPEG is sent as evidence.
 *
 *   COCO class         → reported as
 *   "cell phone"       → PHONE, or TABLET when the box is large and not phone-shaped
 *   "remote"           → PHONE (a phone held in a hand is often seen as a remote)
 *   "laptop"           → LAPTOP
 *   "tv"               → SCREEN (a second monitor, or a tablet held up to the camera)
 *
 * The pure parts (decoding, classification, the temporal rule) are exported for unit tests.
 */
import type { InferenceSession } from "onnxruntime-web"

export type Gadget = "PHONE" | "TABLET" | "LAPTOP" | "SCREEN"
export const GADGET_LABEL: Record<Gadget, string> = { PHONE: "Mobile phone", TABLET: "Tablet / iPad", LAPTOP: "Laptop", SCREEN: "Second screen" }
export const GADGET_ICON: Record<Gadget, string> = { PHONE: "📱", TABLET: "📲", LAPTOP: "💻", SCREEN: "🖥️" }

/** One raw detection. Box is [x, y, w, h] as fractions of the camera frame. */
export type Detection = { label: string; score: number; box: [number, number, number, number] }
export type GadgetHit = { device: Gadget; label: string; confidence: number; box: [number, number, number, number] }

// COCO class ids the gadget rules use (YOLOv8 output order).
const CLASSES: Record<number, string> = { 62: "tv", 63: "laptop", 65: "remote", 67: "cell phone" }
const INPUT = 640
/** Minimum model confidence per COCO label before it counts as a gadget. */
export const MIN_SCORE: Record<string, number> = { "cell phone": 0.35, remote: 0.45, laptop: 0.4, tv: 0.45 }

/**
 * Maps raw detections to gadgets. `aspect` is frame width / height, so box shapes are judged in pixels.
 * Keeps the most confident hit per device.
 */
export function classifyGadgets(detections: Detection[], aspect = 4 / 3): GadgetHit[] {
  const best = new Map<Gadget, GadgetHit>()
  for (const d of detections) {
    if (d.score < (MIN_SCORE[d.label] ?? Infinity)) continue
    let device: Gadget
    if (d.label === "cell phone") {
      const [, , w, h] = d.box
      const wPx = w * aspect
      const area = w * h
      // Phones are tall and thin (~0.5, up to ~0.65 when tilted); tablets are squarer (4:3 ≈ 0.75) and bigger.
      const shape = Math.min(wPx, h) / Math.max(wPx, h)
      device = area >= 0.08 && shape >= 0.68 ? "TABLET" : "PHONE"
    } else if (d.label === "remote") device = "PHONE"
    else if (d.label === "laptop") device = "LAPTOP"
    else if (d.label === "tv") device = "SCREEN"
    else continue
    const cur = best.get(device)
    if (!cur || d.score > cur.confidence) best.set(device, { device, label: d.label, confidence: Math.round(d.score * 1000) / 1000, box: d.box })
  }
  return [...best.values()].sort((a, b) => b.confidence - a.confidence)
}

/**
 * Temporal rule: a device must be seen in 2 of the last 4 analysed frames before it is reported,
 * then that device is quiet for 15 s. One stray frame is never enough.
 */
export function createGadgetJudge(window = 4, need = 2, cooldownMs = 15_000) {
  const history: Gadget[][] = []
  const quietUntil: Partial<Record<Gadget, number>> = {}
  return (t: number, hits: GadgetHit[]): GadgetHit[] => {
    history.push(hits.map((h) => h.device))
    if (history.length > window) history.shift()
    const out: GadgetHit[] = []
    for (const hit of hits) {
      const seen = history.filter((frame) => frame.includes(hit.device)).length
      if (seen >= need && t >= (quietUntil[hit.device] ?? 0)) {
        quietUntil[hit.device] = t + cooldownMs
        out.push(hit)
      }
    }
    return out
  }
}

/** Intersection over union of two [x, y, w, h] boxes. */
export function iou(a: number[], b: number[]) {
  const x1 = Math.max(a[0], b[0]), y1 = Math.max(a[1], b[1])
  const x2 = Math.min(a[0] + a[2], b[0] + b[2]), y2 = Math.min(a[1] + a[3], b[1] + b[3])
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1)
  const union = a[2] * a[3] + b[2] * b[3] - inter
  return union > 0 ? inter / union : 0
}

/**
 * Decodes the YOLOv8 output tensor [1, 84, 8400] (cx, cy, w, h, 80 class scores per anchor)
 * for the gadget classes, undoes the letterbox, and applies per-class non-maximum suppression.
 */
export function decodeYolo(out: Float32Array, scale: number, frameW: number, frameH: number, floor = 0.25): Detection[] {
  const anchors = out.length / 84
  const raw: Detection[] = []
  for (let i = 0; i < anchors; i++) {
    let bestId = -1
    let bestScore = floor
    for (const id of Object.keys(CLASSES).map(Number)) {
      const s = out[(4 + id) * anchors + i]
      if (s > bestScore) { bestScore = s; bestId = id }
    }
    if (bestId < 0) continue
    const cx = out[i] / scale, cy = out[anchors + i] / scale
    const w = out[2 * anchors + i] / scale, h = out[3 * anchors + i] / scale
    const x = Math.max(0, cx - w / 2), y = Math.max(0, cy - h / 2)
    raw.push({ label: CLASSES[bestId], score: bestScore, box: [x / frameW, y / frameH, Math.min(w, frameW - x) / frameW, Math.min(h, frameH - y) / frameH] })
  }
  raw.sort((a, b) => b.score - a.score)
  const kept: Detection[] = []
  for (const d of raw) {
    if (kept.some((k) => k.label === d.label && iou(k.box, d.box) > 0.45)) continue
    kept.push(d)
    if (kept.length >= 20) break
  }
  return kept
}

// ---------- Model (browser only) ----------

let sessionPromise: Promise<{ session: InferenceSession; Tensor: typeof import("onnxruntime-web").Tensor }> | null = null

/** Loads YOLOv8n once (~12 MB, cached by the browser afterwards). */
export function loadGadgetModel() {
  sessionPromise ??= (async () => {
    const ort = await import("onnxruntime-web/wasm")
    // Runtime files are served from our own origin (/ort, copied by `npm run models`).
    // In development Vite serves the JS glue from node_modules, so only the .wasm path is set.
    ort.env.wasm.wasmPaths = import.meta.env.DEV
      ? { wasm: "/ort/ort-wasm-simd-threaded.wasm" }
      : { wasm: "/ort/ort-wasm-simd-threaded.wasm", mjs: "/ort/ort-wasm-simd-threaded.mjs" }
    ort.env.wasm.numThreads = 1 // threads need cross-origin isolation, which the app does not enable
    const session = await ort.InferenceSession.create("/models/yolov8n.onnx", { executionProviders: ["wasm"], graphOptimizationLevel: "all" })
    return { session, Tensor: ort.Tensor }
  })()
  sessionPromise.catch(() => { sessionPromise = null })
  return sessionPromise
}

let canvas: HTMLCanvasElement | null = null

/** Runs YOLOv8n on the current frame. Returns raw detections (gadget classes) and the gadget hits. */
export async function detectGadgets(source: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement) {
  const { session, Tensor } = await loadGadgetModel()
  const fw = source instanceof HTMLVideoElement ? source.videoWidth : source.width
  const fh = source instanceof HTMLVideoElement ? source.videoHeight : source.height
  if (!fw || !fh) return { detections: [] as Detection[], hits: [] as GadgetHit[] }
  canvas ??= document.createElement("canvas")
  canvas.width = INPUT
  canvas.height = INPUT
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!
  const scale = Math.min(INPUT / fw, INPUT / fh)
  ctx.fillStyle = "rgb(114,114,114)"
  ctx.fillRect(0, 0, INPUT, INPUT)
  ctx.drawImage(source, 0, 0, Math.round(fw * scale), Math.round(fh * scale))
  const { data } = ctx.getImageData(0, 0, INPUT, INPUT)
  const plane = INPUT * INPUT
  const input = new Float32Array(3 * plane)
  for (let p = 0, i = 0; p < plane; p++, i += 4) {
    input[p] = data[i] / 255
    input[plane + p] = data[i + 1] / 255
    input[2 * plane + p] = data[i + 2] / 255
  }
  const result = await session.run({ images: new Tensor("float32", input, [1, 3, INPUT, INPUT]) })
  const detections = decodeYolo(result.output0.data as Float32Array, scale, fw, fh)
  return { detections, hits: classifyGadgets(detections, fw / fh) }
}

/**
 * Evidence frame: the camera image at 640 px with the detected gadget boxed and labelled,
 * plus a time stamp. Returned as base64 JPEG (~40–70 KB).
 */
export function annotatedSnapshot(source: HTMLVideoElement, hits: GadgetHit[]) {
  const w = 640
  const h = Math.round((source.videoHeight / source.videoWidth) * w) || 480
  const c = document.createElement("canvas")
  c.width = w
  c.height = h
  const g = c.getContext("2d")!
  g.drawImage(source, 0, 0, w, h)
  g.lineWidth = 4
  g.font = "bold 18px system-ui, sans-serif"
  for (const hit of hits) {
    const [x, y, bw, bh] = [hit.box[0] * w, hit.box[1] * h, hit.box[2] * w, hit.box[3] * h]
    g.strokeStyle = "#e11d48"
    g.strokeRect(x, y, bw, bh)
    const text = `${GADGET_LABEL[hit.device]} ${Math.round(hit.confidence * 100)}%`
    const tw = g.measureText(text).width + 12
    const ty = y > 28 ? y - 28 : y + bh
    g.fillStyle = "#e11d48"
    g.fillRect(x - 2, ty, tw, 26)
    g.fillStyle = "#fff"
    g.fillText(text, x + 4, ty + 19)
  }
  const stamp = `AI gadget detection · ${new Date().toLocaleString()}`
  g.font = "14px system-ui, sans-serif"
  g.fillStyle = "rgba(0,0,0,0.6)"
  g.fillRect(0, h - 24, g.measureText(stamp).width + 16, 24)
  g.fillStyle = "#fff"
  g.fillText(stamp, 8, h - 7)
  return c.toDataURL("image/jpeg", 0.75).split(",")[1]
}
