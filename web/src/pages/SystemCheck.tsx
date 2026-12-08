import { useEffect, useRef, useState } from "react"
import { Link, useNavigate, useParams } from "react-router-dom"
import { api, fmtDate } from "../api"
import { loadDetector, observe } from "../proctor/detector"
import { detectGadgets, GADGET_LABEL, loadGadgetModel } from "../proctor/gadgets"
import { media, micMeter } from "../proctor/media"
import { Alert, Loading, useAction } from "../ui"
import { enterFullscreen, useMyExams } from "./MyExams"

type Status = "todo" | "working" | "ok" | "fail"

// Development-only escape hatch for automated browser tests (fake cameras show no face).
const SKIP_FACE = import.meta.env.DEV && new URLSearchParams(location.search).has("skipFaceCheck")

/**
 * Before the exam (or when resuming), every requirement must pass:
 * camera on, microphone heard, exactly one face and no phone, entire screen shared.
 */
export default function SystemCheck() {
  const { examId } = useParams()
  const navigate = useNavigate()
  const { data, error } = useMyExams()
  const exam = data?.exams.find((e) => e.id === examId)
  const resuming = exam?.attempt?.status === "IN_PROGRESS"

  const video = useRef<HTMLVideoElement>(null)
  const [, force] = useState(0)
  const [camErr, setCamErr] = useState("")
  const [screenErr, setScreenErr] = useState("")
  const [micLevel, setMicLevel] = useState(0)
  const [micHeard, setMicHeard] = useState(false)
  const [face, setFace] = useState<{ status: Status; text: string }>({ status: "todo", text: "Waiting for the camera" })
  const [agreed, setAgreed] = useState(false)
  const start = useAction()

  useEffect(() => { const off = media.subscribe(() => force((n) => n + 1)); return () => { off() } }, [])

  // Camera preview + mic meter
  useEffect(() => {
    if (!media.camera || !video.current) return
    video.current.srcObject = media.camera
    const meter = micMeter(media.camera)
    let heardFrames = 0
    const t = window.setInterval(() => {
      const l = meter.level()
      setMicLevel(l)
      if (l > 0.15) heardFrames++
      if (heardFrames >= 5) setMicHeard(true)
    }, 100)
    return () => { window.clearInterval(t); meter.close() }
  }, [media.camera])

  // Face and gadget check: exactly one face and no phone/tablet/laptop/second screen for 3 frames in a row.
  useEffect(() => {
    if (!media.cameraOn || !video.current) return
    if (SKIP_FACE) { setFace({ status: "ok", text: "Skipped (development)" }); return }
    let stop = false
    let good = 0
    setFace({ status: "working", text: "Loading AI face and gadget detection (first time can take a few seconds)…" })
    Promise.all([loadDetector(), loadGadgetModel()]).then(async () => {
      while (!stop) {
        try {
          const o = await observe(video.current!)
          const gadgets = await detectGadgets(video.current!).then((r) => r.hits).catch(() => [])
          if (gadgets.length) { good = 0; setFace({ status: "fail", text: `${gadgets.map((g) => GADGET_LABEL[g.device]).join(", ")} visible. Put it away — no electronic devices may be in view.` }) }
          else if (o.faces === 0) { good = 0; setFace({ status: "working", text: "Looking for your face — sit in front of the camera with good light." }) }
          else if (o.faces > 1) { good = 0; setFace({ status: "fail", text: "More than one person is visible. Only you may be in view." }) }
          else if (++good >= 3) { setFace({ status: "ok", text: "One face detected, no phone, tablet or laptop visible" }); return }
        } catch {
          setFace({ status: "fail", text: "Face detection could not start in this browser. Try Chrome or Edge." })
          return
        }
        await new Promise((r) => setTimeout(r, 500))
      }
    }).catch(() => setFace({ status: "fail", text: "Could not load face detection." }))
    return () => { stop = true }
  }, [media.camera, media.cameraOn])

  if (!data) return error ? <Alert>{error}</Alert> : <Loading />
  if (!exam) return <Alert>This exam isn't available.</Alert>

  const camStatus: Status = media.cameraOn ? "ok" : camErr ? "fail" : "todo"
  const micStatus: Status = !media.micOn ? (camErr ? "fail" : "todo") : micHeard ? "ok" : "working"
  const screenStatus: Status = media.screenOn ? "ok" : screenErr ? "fail" : "todo"
  const allOk = camStatus === "ok" && micStatus === "ok" && face.status === "ok" && screenStatus === "ok"
  const closesSoon = +new Date(exam.endTime) - Date.now() < exam.durationMin * 60_000

  const allowCamera = async () => {
    setCamErr("")
    try { await media.startCamera() } catch (e) {
      setCamErr((e as Error).name === "NotAllowedError" ? "Permission was denied. Allow camera and microphone in the browser's address bar, then try again." : "No camera or microphone found.")
    }
  }
  const shareScreen = async () => {
    setScreenErr("")
    try { await media.startScreen() } catch (e) {
      setScreenErr((e as Error).name === "NotAllowedError" ? "Screen sharing was cancelled." : (e as Error).message)
    }
  }
  const begin = async () => {
    enterFullscreen() // must be inside the click
    if (resuming) return navigate(`/attempt/${exam.attempt!.id}`)
    const r = await start.run(() => api.post<{ attemptId: string }>(`/student/exams/${exam.id}/start`))
    if (r) navigate(`/attempt/${r.attemptId}`)
  }

  return (
    <div className="stack">
      <Link className="meta" to="/my-exams">‹ My exams</Link>
      <div className="stack-sm">
        <h1>{resuming ? "Resume" : "Start"}: {exam.title}</h1>
        <p className="meta">{exam._count.questions} questions · {exam.maxMarks} marks · {exam.durationMin} minutes</p>
      </div>
      {closesSoon && !resuming && <Alert kind="warning">The exam window closes at {fmtDate(exam.endTime)}, so you'll have less than the full {exam.durationMin} minutes.</Alert>}

      <div className="check-layout">
        <div className="stack">
          <h2>System check</h2>
          <p className="meta">All four checks must pass. Your camera, microphone and screen stay on and are visible to the proctor for the whole exam. Nothing is recorded except a camera photo when a phone, tablet, laptop or face problem is detected.</p>

          <Check n={1} title="Camera" status={camStatus} detail={camErr || (media.cameraOn ? "Camera is on" : "Your camera stays on during the exam.")}>
            {!media.cameraOn && <button className="btn btn-primary btn-sm" onClick={allowCamera}>Allow camera & microphone</button>}
          </Check>
          <Check n={2} title="Microphone" status={micStatus} detail={!media.micOn ? "Turns on with the camera." : micHeard ? "We can hear you" : "Say a few words out loud to test it."}>
            {media.micOn && <div className="meter" aria-label="Microphone level"><span style={{ width: `${Math.round(micLevel * 100)}%` }} /></div>}
          </Check>
          <Check n={3} title="Face" status={face.status} detail={face.text} />
          <Check n={4} title="Screen sharing" status={screenStatus} detail={screenErr || (media.screenOn ? "Entire screen is shared" : "Share your entire screen (not a window or tab).")}>
            {!media.screenOn && <button className="btn btn-primary btn-sm" onClick={shareScreen}>Share entire screen</button>}
          </Check>
        </div>

        <div className="stack">
          <div className="camera-preview">
            <video ref={video} autoPlay muted playsInline aria-label="Your camera preview" />
            {!media.cameraOn && <span className="meta">Camera preview</span>}
          </div>
          <div className="card stack-sm">
            <h3>Rules</h3>
            <ul className="rules">
              <li>The timer starts when you click Start and keeps running if you close the page.</li>
              <li>Stay in fullscreen with camera, microphone and screen sharing on.</li>
              <li>Each of these shows a warning and is recorded for the proctor: leaving the tab or fullscreen, copy/paste, right-click, a phone, tablet, laptop or second screen in view, no face or another person, looking away, talking, or turning a device off.</li>
              <li>A proctor can pause or end your exam. Answers save automatically.</li>
            </ul>
            <label className="checkbox"><input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} /> I understand and agree to be proctored.</label>
          </div>
          <Alert>{start.error}</Alert>
          <button className="btn btn-primary" disabled={!allOk || !agreed || start.busy} onClick={begin}>
            {allOk ? (resuming ? "Resume exam" : "Start exam") : "Complete the checks to continue"}
          </button>
        </div>
      </div>
    </div>
  )
}

function Check({ n, title, status, detail, children }: { n: number; title: string; status: Status; detail: string; children?: React.ReactNode }) {
  const icon = status === "ok" ? "✓" : status === "fail" ? "!" : status === "working" ? "…" : n
  return (
    <div className={`check check-${status}`}>
      <span className="check-dot" aria-hidden>{icon}</span>
      <div className="stack-sm grow">
        <strong>{title}</strong>
        <span className="meta" role={status === "fail" ? "alert" : undefined}>{detail}</span>
        {children}
      </div>
    </div>
  )
}
