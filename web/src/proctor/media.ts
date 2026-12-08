/**
 * The student's camera, microphone and screen-share streams.
 * Kept in a module-level singleton so they survive navigation from the
 * system-check page into the exam. A page reload loses them; the exam then
 * asks the student to turn them back on.
 */
type Listener = () => void

export type DeviceProblem = "CAMERA_OFF" | "MIC_OFF" | "SCREEN_SHARE_STOPPED"

class MediaSession {
  camera: MediaStream | null = null // video + audio
  screen: MediaStream | null = null
  private listeners = new Set<Listener>()
  private lostHandlers = new Set<(p: DeviceProblem) => void>()

  subscribe(fn: Listener) {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }
  onLost(fn: (p: DeviceProblem) => void) {
    this.lostHandlers.add(fn)
    return () => this.lostHandlers.delete(fn)
  }
  private changed() {
    this.listeners.forEach((l) => l())
  }
  private lost(p: DeviceProblem) {
    this.lostHandlers.forEach((h) => h(p))
    this.changed()
  }

  get cameraOn() {
    return !!this.camera?.getVideoTracks().some((t) => t.readyState === "live" && t.enabled && !t.muted)
  }
  get micOn() {
    return !!this.camera?.getAudioTracks().some((t) => t.readyState === "live" && t.enabled && !t.muted)
  }
  get screenOn() {
    return !!this.screen?.getVideoTracks().some((t) => t.readyState === "live")
  }
  get healthy() {
    return this.cameraOn && this.micOn && this.screenOn
  }

  async startCamera() {
    if (this.cameraOn && this.micOn) return this.camera!
    this.camera?.getTracks().forEach((t) => t.stop())
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: "user" },
      audio: { echoCancellation: true, noiseSuppression: false },
    })
    stream.getVideoTracks().forEach((t) => {
      t.addEventListener("ended", () => this.lost("CAMERA_OFF"))
      t.addEventListener("mute", () => this.lost("CAMERA_OFF"))
      t.addEventListener("unmute", () => this.changed())
    })
    stream.getAudioTracks().forEach((t) => {
      t.addEventListener("ended", () => this.lost("MIC_OFF"))
      t.addEventListener("mute", () => this.lost("MIC_OFF"))
      t.addEventListener("unmute", () => this.changed())
    })
    this.camera = stream
    this.changed()
    return stream
  }

  /** Must be called from a click. Only the entire screen is accepted. */
  async startScreen() {
    if (this.screenOn) return this.screen!
    const stream = await navigator.mediaDevices.getDisplayMedia({
      video: { displaySurface: "monitor" } as MediaTrackConstraints,
      audio: false,
      // Chrome hints: offer the whole screen first, hide "this tab".
      ...({ monitorTypeSurfaces: "include", selfBrowserSurface: "exclude", surfaceSwitching: "exclude" } as object),
    } as DisplayMediaStreamOptions)
    const track = stream.getVideoTracks()[0]
    const surface = (track.getSettings() as { displaySurface?: string }).displaySurface
    if (surface && surface !== "monitor") {
      stream.getTracks().forEach((t) => t.stop())
      throw new Error("Please share your entire screen, not a window or a tab.")
    }
    track.addEventListener("ended", () => this.lost("SCREEN_SHARE_STOPPED"))
    this.screen = stream
    this.changed()
    return stream
  }

  stopAll() {
    this.camera?.getTracks().forEach((t) => t.stop())
    this.screen?.getTracks().forEach((t) => t.stop())
    this.camera = null
    this.screen = null
    this.changed()
  }
}

export const media = new MediaSession()

/** Rolling microphone level (0..1) from an AnalyserNode. */
export function micMeter(stream: MediaStream) {
  const ctx = new AudioContext()
  const source = ctx.createMediaStreamSource(stream)
  const analyser = ctx.createAnalyser()
  analyser.fftSize = 1024
  source.connect(analyser)
  const data = new Float32Array(analyser.fftSize)
  return {
    level() {
      analyser.getFloatTimeDomainData(data)
      let sum = 0
      for (const v of data) sum += v * v
      return Math.min(1, Math.sqrt(sum / data.length) * 4)
    },
    close() {
      source.disconnect()
      ctx.close().catch(() => {})
    },
  }
}
