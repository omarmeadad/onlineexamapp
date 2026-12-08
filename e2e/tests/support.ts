/**
 * Shared helpers for the end-to-end journey: browser launch with fake media devices,
 * one recorded browser context per role, sign-in, captions for the recordings, and the
 * camera double used to put a (drawn) student and a phone in front of the AI models.
 */
import { chromium, expect, type Browser, type BrowserContext, type Page } from "@playwright/test"
import { mkdirSync, readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

export const RECORD = !!process.env.RECORD
const here = dirname(fileURLToPath(import.meta.url))
export const fixture = (p: string) => resolve(here, "../fixtures", p)
export const RECORDINGS = resolve(here, "../recordings")

export const PASSWORD = process.env.E2E_PASSWORD ?? "Password123!"
export const ACCOUNTS = {
  admin: "admin@exam.local",
  faculty: "faculty@exam.local",
  evaluator: "evaluator@exam.local",
  invigilator: "invigilator@exam.local",
  student: "student@exam.local",
} as const
export type RoleName = keyof typeof ACCOUNTS

/** Chrome with media permission prompts auto-accepted and WebGL on the CPU (SwiftShader) for the face model. */
export async function launch(opts: { headed?: boolean } = {}): Promise<Browser> {
  return chromium.launch({
    // A visible window needs a display: macOS/Windows always have one, Linux under xvfb-run.
    headless: !(opts.headed && (process.platform !== "linux" || process.env.DISPLAY)),
    executablePath: process.env.CHROME_PATH,
    channel: process.env.CHROME_PATH ? undefined : "chrome",
    slowMo: RECORD ? 150 : 0,
    args: [
      // Camera and mic come from the in-page double, so no device prompt appears.
      // (--use-fake-ui-for-media-stream would break tab capture, so it is not used.)
      "--auto-accept-this-tab-capture", // grant the screen-share prompt (captures the exam tab itself)
      "--autoplay-policy=no-user-gesture-required",
      "--use-angle=swiftshader",
      "--enable-unsafe-swiftshader",
      "--ignore-gpu-blocklist",
      "--window-size=1280,800",
    ],
  })
}

const dataUrl = (file: string) => `data:image/png;base64,${readFileSync(fixture(file)).toString("base64")}`

/**
 * Test double for the webcam and screen share (runs inside the page).
 * - Camera: a canvas that draws one of the fixture images, with a little movement so it looks live.
 *   `window.__scene = "phone"` puts the phone in the student's hand. The AI models see these pixels.
 * - Microphone: Web Audio noise, 0.6 s every 10 s (passes the mic check, far too short to count as talking).
 * - Screen: Chrome's capture of the exam tab itself, reported as "entire screen".
 */
function cameraDouble(scenes: Record<string, string>) {
  const images: Record<string, HTMLImageElement> = {}
  for (const [name, url] of Object.entries(scenes)) {
    const img = new Image()
    img.src = url
    images[name] = img
  }
  const w = window as unknown as { __scene: string }
  w.__scene = "face"
  const md = navigator.mediaDevices
  md.getUserMedia = async (c?: MediaStreamConstraints) => {
    const tracks: MediaStreamTrack[] = []
    if (c?.video) {
      const canvas = document.createElement("canvas")
      canvas.width = 640
      canvas.height = 480
      const g = canvas.getContext("2d")!
      let t = 0
      const draw = () => {
        const img = images[w.__scene] ?? images.face
        t++
        if (img.complete) g.drawImage(img, Math.sin(t / 9) * 3 - 4, Math.cos(t / 13) * 2 - 4, 648, 488)
      }
      draw()
      setInterval(draw, 66)
      tracks.push(...canvas.captureStream(15).getVideoTracks())
    }
    if (c?.audio) {
      const ctx = new AudioContext()
      const dest = ctx.createMediaStreamDestination()
      const rate = ctx.sampleRate
      const buf = ctx.createBuffer(1, rate * 10, rate)
      const data = buf.getChannelData(0)
      for (let i = 0; i < rate * 0.6; i++) data[i] = (Math.random() * 2 - 1) * 0.45
      const src = ctx.createBufferSource()
      src.buffer = buf
      src.loop = true
      src.connect(dest)
      src.start()
      tracks.push(...dest.stream.getAudioTracks())
    }
    return new MediaStream(tracks)
  }
  const realGetDisplayMedia = md.getDisplayMedia.bind(md)
  md.getDisplayMedia = async () => {
    // Ask for the tab's own size, so capturing it does not shrink the page.
    const video = { width: { ideal: innerWidth }, height: { ideal: innerHeight } }
    const s = await realGetDisplayMedia({ video, preferCurrentTab: true, selfBrowserSurface: "include" } as DisplayMediaStreamOptions)
    const track = s.getVideoTracks()[0]
    const settings = track.getSettings.bind(track)
    track.getSettings = () => ({ ...settings(), displaySurface: "monitor" }) as MediaTrackSettings
    return s
  }
}

const segmentCount: Partial<Record<RoleName, number>> = {}

export type Actor = { role: RoleName; context: BrowserContext; page: Page; done: () => Promise<void> }

/** A fresh browser context for one role. In RECORD mode it is recorded and saved as the role's next segment. */
export async function actor(browser: Browser, role: RoleName, segment: string, opts: { camera?: boolean } = {}): Promise<Actor> {
  const size = { width: 1280, height: 800 }
  const context = await browser.newContext({
    viewport: size,
    screen: size, // fullscreen (required by the exam page) then keeps the same size as the recording
    timezoneId: Intl.DateTimeFormat().resolvedOptions().timeZone,
    permissions: ["camera", "microphone"],
    recordVideo: RECORD ? { dir: resolve(RECORDINGS, "raw", "tmp"), size } : undefined,
  })
  if (opts.camera) await context.addInitScript(cameraDouble, { face: dataUrl("camera/face.png"), phone: dataUrl("camera/phone.png") })
  const page = await context.newPage()
  const n = (segmentCount[role] = (segmentCount[role] ?? 0) + 1)
  return {
    role,
    context,
    page,
    done: async () => {
      const video = page.video()
      await context.close()
      if (video) {
        mkdirSync(resolve(RECORDINGS, "raw", role), { recursive: true })
        await video.saveAs(resolve(RECORDINGS, "raw", role, `${String(n).padStart(2, "0")}-${segment}.webm`))
        await video.delete()
      }
    },
  }
}

export async function login(page: Page, role: RoleName) {
  await page.goto("/")
  await page.getByLabel("Email").fill(ACCOUNTS[role])
  await page.getByLabel("Password").fill(PASSWORD)
  await page.getByRole("button", { name: "Sign in" }).click()
  await expect(page.getByRole("button", { name: "Sign out" }).or(page.locator(".exam-bar"))).toBeVisible()
}

/** In recordings: a caption bar at the top of the page explaining the step. No-op otherwise. */
export async function caption(page: Page, role: string, text: string, holdMs = 2600) {
  if (!RECORD) return
  await page.evaluate(([role, text]) => {
    let el = document.getElementById("e2e-caption")
    if (!el) {
      el = document.createElement("div")
      el.id = "e2e-caption"
      el.setAttribute("aria-hidden", "true")
      el.style.cssText =
        "position:fixed;left:50%;top:10px;transform:translateX(-50%);z-index:2147483647;max-width:80%;" +
        "background:rgba(17,24,39,.92);color:#fff;font:600 17px system-ui,sans-serif;padding:10px 18px;" +
        "border-radius:10px;box-shadow:0 6px 20px rgba(0,0,0,.25);pointer-events:none;text-align:center;line-height:1.35"
      document.body.appendChild(el)
    }
    el.innerHTML = `<span style="color:#93c5fd">${role}</span> · ${text}`
  }, [role, text])
  await page.waitForTimeout(holdMs)
}

/** Extra time for viewers to read the screen (recordings only). */
export const linger = (page: Page, ms = 1500) => (RECORD ? page.waitForTimeout(ms) : Promise.resolve())

/** "yyyy-MM-ddTHH:mm" in local time, for <input type="datetime-local">. */
export function localInput(d: Date) {
  const p = (n: number) => String(n).padStart(2, "0")
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`
}
