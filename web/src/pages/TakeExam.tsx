import { useCallback, useEffect, useRef, useState } from "react"
import { Link, useParams } from "react-router-dom"
import { api, ApiError, errorText } from "../api"
import { startWatching, type GadgetDetail } from "../proctor/detector"
import { GADGET_LABEL } from "../proctor/gadgets"
import { media, type DeviceProblem } from "../proctor/media"
import { createPublisher } from "../proctor/rtc"
import { openLive, type LiveMessage } from "../proctor/socket"
import { useToast } from "../toast"
import { Alert, Loading } from "../ui"

type Q = { id: string; type: "SINGLE" | "MULTIPLE" | "DESCRIPTIVE"; text: string; marks: number; options: { id: string; text: string }[] }
type Value = string | string[]
type Loaded = {
  attempt: { id: string; status: string; remainingMs: number; blocked: boolean; blockNote: string | null; endReason: string | null }
  exam: { id: string; title: string }
  questions: Q[]
  answers: Record<string, Value>
  warnings: Record<string, number>
}

/** Warning shown (in the shared toast) for each restricted action. Every one is also recorded. */
const WARNINGS: Record<string, string> = {
  TAB_SWITCH: "You left the exam window. This has been recorded.",
  FULLSCREEN_EXIT: "You left fullscreen. This has been recorded — return to fullscreen to continue.",
  COPY: "Copying is not allowed during the exam. This has been recorded.",
  PASTE: "Pasting is not allowed during the exam. This has been recorded.",
  RIGHT_CLICK: "Right-click is disabled during the exam. This has been recorded.",
  REFRESH: "The exam page was reloaded. This has been recorded.",
  PHONE_DETECTED: "A phone was detected in view. This has been recorded.",
  GADGET_DETECTED: "An electronic device was detected by the camera. This has been recorded.",
  NO_FACE: "Your face isn't visible to the camera. This has been recorded.",
  MULTIPLE_FACES: "More than one person is visible. This has been recorded.",
  LOOKING_AWAY: "Please keep your eyes on the screen. This has been recorded.",
  TALKING: "Talking was detected. This has been recorded.",
  CAMERA_OFF: "Your camera turned off. This has been recorded — turn it back on to continue.",
  MIC_OFF: "Your microphone turned off. This has been recorded — turn it back on to continue.",
  SCREEN_SHARE_STOPPED: "Screen sharing stopped. This has been recorded — share your entire screen again to continue.",
}

const END_TEXT: Record<string, string> = {
  STUDENT: "Your answers have been submitted.",
  TIME_UP: "Time is up. Your answers have been submitted.",
  PROCTOR: "Your exam was ended by the proctor. Your answers so far have been submitted.",
}

const SAVE_DELAY_MS = 2000
const HEARTBEAT_MS = 30_000
const RETRY_MS = 5000
const EVENT_FLUSH_MS = 3000

function fmt(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = s % 60
  return `${h ? `${h}:` : ""}${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`
}

export default function TakeExam() {
  const { id } = useParams() as { id: string }
  const [data, setData] = useState<Loaded | null>(null)
  const [loadError, setLoadError] = useState("")
  const [answers, setAnswers] = useState<Record<string, Value>>({})
  const [finished, setFinished] = useState<string | null>(null)
  const [reopened, setReopened] = useState(false)
  const [status, setStatus] = useState<"saved" | "saving" | "offline" | "idle">("idle")
  const [lastSaved, setLastSaved] = useState<Date | null>(null)
  const [remaining, setRemaining] = useState(0)
  const [confirming, setConfirming] = useState(false)
  const [submitError, setSubmitError] = useState("")
  const [warnings, setWarnings] = useState(0)
  const [fullscreen, setFullscreen] = useState(!!document.fullscreenElement)
  const [blocked, setBlocked] = useState<{ note: string | null } | null>(null)
  const [devicesOk, setDevicesOk] = useState(media.healthy)
  const [deviceError, setDeviceError] = useState("")
  const toast = useToast()

  // Refs hold values used by timers so callbacks never read stale state.
  const deadline = useRef(0)
  const frozen = useRef<number | null>(null) // remaining ms while blocked
  const dirty = useRef(new Set<string>())
  const answersRef = useRef(answers)
  answersRef.current = answers
  const saveTimer = useRef<number | undefined>(undefined)
  const flushing = useRef(false)
  const events = useRef<string[]>([])
  const done = useRef(false)
  const loadedOnce = useRef(false) // React dev mode runs effects twice; a reload must only be detected once
  const selfView = useRef<HTMLVideoElement>(null)
  const publisher = useRef<ReturnType<typeof createPublisher> | null>(null)

  const syncClock = (ms: number) => {
    deadline.current = Date.now() + ms
    setRemaining(ms)
  }

  const warn = useCallback((type: string, text?: string) => {
    setWarnings((n) => n + 1)
    toast(text ?? WARNINGS[type] ?? "This has been recorded.", "warning")
  }, [toast])

  const end = useCallback((message: string) => {
    done.current = true
    setFinished(message)
    setBlocked(null)
    sessionStorage.removeItem(`attempt-open-${id}`)
    publisher.current?.closeAll()
    media.stopAll()
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {})
  }, [id])

  // ---- Load / recover ----
  useEffect(() => {
    if (loadedOnce.current) return
    loadedOnce.current = true
    api.get<Loaded>(`/student/attempts/${id}`)
      .then((d) => {
        if (d.attempt.status !== "IN_PROGRESS") return end(END_TEXT[d.attempt.endReason ?? "STUDENT"] ?? END_TEXT.STUDENT)
        setData(d)
        setAnswers(d.answers)
        setWarnings(Object.values(d.warnings).reduce((s, n) => s + n, 0))
        if (d.attempt.blocked) { frozen.current = d.attempt.remainingMs; setBlocked({ note: d.attempt.blockNote }) }
        syncClock(d.attempt.remainingMs)
        const key = `attempt-open-${id}`
        if (sessionStorage.getItem(key)) { sendEvent("REFRESH"); warn("REFRESH") }
        sessionStorage.setItem(key, "1")
      })
      .catch((e) => setLoadError(errorText(e)))
  }, [id, end, warn])

  /** Browser events are rare: send each one straight away (a batch could be lost if the exam ends). */
  function sendEvent(type: string) {
    api.post(`/student/attempts/${id}/events`, { types: [type] }).catch(() => events.current.push(type))
  }

  // ---- Saving ----
  const flush = useCallback(async () => {
    if (flushing.current || done.current || dirty.current.size === 0) return
    flushing.current = true
    setStatus("saving")
    try {
      for (const qid of [...dirty.current]) {
        const value = answersRef.current[qid]
        dirty.current.delete(qid)
        try {
          const r = await api.put<{ savedAt: string; remainingMs: number }>(`/student/attempts/${id}/answers/${qid}`, { value })
          syncClock(r.remainingMs)
          setLastSaved(new Date(r.savedAt))
        } catch (e) {
          dirty.current.add(qid) // keep it for the next try
          throw e
        }
      }
      setStatus("saved")
    } catch (e) {
      if (e instanceof ApiError && e.status === 423) { setBlocked((b) => b ?? { note: null }); setStatus("idle") }
      else if (e instanceof ApiError && e.status === 409) end(e.message)
      else if (e instanceof ApiError && e.status < 500) { setSubmitError(e.message); setStatus("idle") }
      else { setStatus("offline"); window.setTimeout(flush, RETRY_MS) }
    } finally {
      flushing.current = false
    }
  }, [id, end])

  const setAnswer = (qid: string, value: Value) => {
    setAnswers((a) => ({ ...a, [qid]: value }))
    dirty.current.add(qid)
    window.clearTimeout(saveTimer.current)
    saveTimer.current = window.setTimeout(flush, SAVE_DELAY_MS)
  }

  // ---- Timer display (server time is the source of truth; frozen while blocked) ----
  useEffect(() => {
    if (!data) return
    const t = window.setInterval(() => {
      if (frozen.current !== null) return setRemaining(frozen.current)
      const left = deadline.current - Date.now()
      setRemaining(left)
      if (left <= 0 && !done.current) {
        flush().finally(() => api.get<Loaded>(`/student/attempts/${id}`).then((d) => d.attempt.status !== "IN_PROGRESS" && end(END_TEXT.TIME_UP)).catch(() => {}))
      }
    }, 500)
    return () => window.clearInterval(t)
  }, [data, flush, id, end])

  // ---- Heartbeat (re-syncs the clock, retries saves, notices a block) ----
  useEffect(() => {
    if (!data) return
    const t = window.setInterval(async () => {
      if (done.current) return
      try {
        const r = await api.post<{ remainingMs: number; blocked?: boolean; note?: string | null }>(`/student/attempts/${id}/heartbeat`)
        if (r.blocked) { frozen.current = r.remainingMs; setBlocked({ note: r.note ?? null }) }
        else syncClock(r.remainingMs)
        setStatus((s) => (s === "offline" ? "saved" : s))
        flush()
      } catch (e) {
        if (e instanceof ApiError && e.status === 409) end(e.message)
        else setStatus("offline")
      }
    }, HEARTBEAT_MS)
    return () => window.clearInterval(t)
  }, [data, id, flush, end])

  // ---- Live connection: proctor watching (WebRTC) and proctor controls ----
  useEffect(() => {
    if (!data) return
    const live = openLive({ role: "student", attemptId: id }, (m: LiveMessage) => {
      if (m.type === "watch" || m.type === "unwatch" || m.type === "signal") publisher.current?.handle(m).catch(() => {})
      else if (m.type === "blocked") { frozen.current = Math.max(0, deadline.current - Date.now()); setBlocked({ note: m.note ?? null }); toast("Your exam has been paused by the proctor.", "danger") }
      else if (m.type === "unblocked") { frozen.current = null; syncClock(m.remainingMs); setBlocked(null); toast("The proctor resumed your exam.", "success") }
      else if (m.type === "ended") end(END_TEXT[m.endReason] ?? END_TEXT.STUDENT)
      else if (m.type === "reopened") setReopened(true)
      else if (m.type === "message") {
        setBlocked((b) => (b ? { note: m.note } : b))
        toast(`Message from the proctor: ${m.note}`, "info")
      }
    })
    publisher.current = createPublisher(live)
    return () => { publisher.current?.closeAll(); live.close() }
  }, [data, id, end, toast])

  // ---- Report a flag (recorded server-side, warned client-side) ----
  const report = useCallback((type: string, snapshot?: string, detail?: GadgetDetail) => {
    if (done.current) return
    warn(type, detail ? `${GADGET_LABEL[detail.device]} detected by the camera. Put it away — this has been recorded with a photo.` : undefined)
    api.post(`/student/attempts/${id}/detections`, { type, ...(snapshot ? { snapshot } : {}), ...(detail ? { detail } : {}) }).catch(() => {})
  }, [id, warn])

  // ---- Devices: camera, mic and screen must stay on ----
  useEffect(() => {
    const unsub = media.subscribe(() => setDevicesOk(media.healthy))
    const unlost = media.onLost((p: DeviceProblem) => report(p))
    return () => { unsub(); unlost() }
  }, [report])

  // ---- On-device AI detection (faces, gadgets, gaze, voice) ----
  useEffect(() => {
    if (!data || !devicesOk || !media.camera || blocked) return
    const stop = startWatching(media.camera, (flag, jpeg, detail) => report(flag, jpeg, detail))
    return stop
  }, [data, devicesOk, blocked, report])

  // Self view in the sidebar
  useEffect(() => {
    if (selfView.current) selfView.current.srcObject = media.camera
  }, [devicesOk, data])

  const restoreDevices = async () => {
    setDeviceError("")
    try {
      await media.startCamera()
      await media.startScreen() // inside the click
      await publisher.current?.refresh()
    } catch (e) {
      setDeviceError((e as Error).name === "NotAllowedError" ? "Permission was denied. Allow it in the browser and try again." : (e as Error).message)
    }
  }

  // ---- Browser activity: record, block and warn ----
  useEffect(() => {
    if (!data) return
    const record = (type: string, show = true) => {
      if (done.current) return
      sendEvent(type)
      if (show) warn(type)
    }
    let leftAt = 0
    const onVisibility = () => {
      if (document.hidden) { leftAt = Date.now(); record("TAB_SWITCH", false) } // warned when they come back
      else if (leftAt) { leftAt = 0; if (!done.current) warn("TAB_SWITCH") }
    }
    const onFullscreen = () => {
      const on = !!document.fullscreenElement
      setFullscreen(on)
      if (!on) record("FULLSCREEN_EXIT")
    }
    const block = (type: string) => (e: Event) => { e.preventDefault(); record(type) }
    const onCopy = block("COPY")
    const onPaste = block("PASTE")
    const onContext = block("RIGHT_CLICK")
    document.addEventListener("visibilitychange", onVisibility)
    document.addEventListener("fullscreenchange", onFullscreen)
    document.addEventListener("copy", onCopy)
    document.addEventListener("cut", onCopy)
    document.addEventListener("paste", onPaste)
    document.addEventListener("contextmenu", onContext)
    // Retry events that failed to send (e.g. while offline).
    const t = window.setInterval(() => {
      if (!events.current.length || done.current) return
      const types = events.current.splice(0, 50)
      api.post(`/student/attempts/${id}/events`, { types }).catch(() => events.current.unshift(...types))
    }, EVENT_FLUSH_MS)
    return () => {
      document.removeEventListener("visibilitychange", onVisibility)
      document.removeEventListener("fullscreenchange", onFullscreen)
      document.removeEventListener("copy", onCopy)
      document.removeEventListener("cut", onCopy)
      document.removeEventListener("paste", onPaste)
      document.removeEventListener("contextmenu", onContext)
      window.clearInterval(t)
    }
  }, [data, id, warn])

  const flushEvents = async () => {
    if (!events.current.length) return
    const types = events.current.splice(0, 50)
    await api.post(`/student/attempts/${id}/events`, { types }).catch(() => events.current.unshift(...types))
  }

  const submit = async () => {
    setSubmitError("")
    await flush()
    await flushEvents()
    if (done.current) return
    try {
      await api.post(`/student/attempts/${id}/submit`)
      end(END_TEXT.STUDENT)
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) end(e.message)
      else if (e instanceof ApiError && e.status === 423) setBlocked((b) => b ?? { note: null })
      else setSubmitError(errorText(e))
    }
  }

  if (finished) {
    return (
      <div className="center-page">
        <div className="card login-card stack">
          <h1>{reopened ? "Your exam was reopened" : "Exam finished"}</h1>
          <p>{reopened ? "The proctor gave you more time. Go back through the system check to continue — your answers and warnings are kept." : finished}</p>
          {reopened && data ? (
            <Link className="btn btn-primary" to={`/my-exams/${data.exam.id}/start`}>Continue the exam</Link>
          ) : (
            <>
              <p className="small muted">Results appear under “My results” once they are approved.</p>
              <Link className="btn btn-primary" to="/my-exams">Back to my exams</Link>
            </>
          )}
        </div>
      </div>
    )
  }
  if (loadError) return <div className="center-page"><div className="card login-card stack"><Alert>{loadError}</Alert><Link className="btn" to="/my-exams">Back</Link></div></div>
  if (!data) return <Loading />

  const answered = data.questions.filter((q) => {
    const v = answers[q.id]
    return Array.isArray(v) ? v.length > 0 : !!v
  }).length
  const enterFullscreen = () => document.documentElement.requestFullscreen().catch(() => toast("Your browser blocked fullscreen. Please allow it to continue.", "danger"))
  // Browsers without the Fullscreen API (e.g. iPhone Safari) are not blocked.
  const needsFullscreen = document.fullscreenEnabled && !fullscreen

  // One gate at a time, most serious first.
  const gate = blocked ? (
    <>
      <h2 id="gate-title">Paused by the proctor</h2>
      <p className="small">Your timer is paused and your answers are saved. Please wait — the proctor will resume your exam.</p>
      {blocked.note && <Alert kind="warning">Proctor's note: {blocked.note}</Alert>}
    </>
  ) : !devicesOk ? (
    <>
      <h2 id="gate-title">Camera, microphone and screen sharing must stay on</h2>
      <p className="small">Your timer keeps running. Turn them back on to continue. Share your <strong>entire screen</strong>.</p>
      <ul className="rules">
        <li>Camera: {media.cameraOn ? "on ✓" : "off"}</li>
        <li>Microphone: {media.micOn ? "on ✓" : "off"}</li>
        <li>Screen sharing: {media.screenOn ? "on ✓" : "off"}</li>
      </ul>
      <Alert>{deviceError}</Alert>
      <button className="btn btn-primary" onClick={restoreDevices}>Turn back on</button>
    </>
  ) : needsFullscreen ? (
    <>
      <h2 id="gate-title">Fullscreen required</h2>
      <p className="small">This exam runs in fullscreen. Leaving fullscreen, switching tabs, copying, pasting and right-clicking are recorded for review. Your timer keeps running.</p>
      <button className="btn btn-primary" onClick={enterFullscreen}>Enter fullscreen and continue</button>
    </>
  ) : null

  return (
    <div>
      {gate && (
        <div className="overlay" role="dialog" aria-modal="true" aria-labelledby="gate-title">
          <div className="card login-card stack">{gate}</div>
        </div>
      )}
      <header className="exam-bar">
        <div className="stack-sm">
          <strong>{data.exam.title}</strong>
          <span className={`save-status${status === "offline" ? " offline" : ""}`} role="status">
            {status === "offline" ? "Offline — answers kept on this page, retrying…" : status === "saving" ? "Saving…" : lastSaved ? `All changes saved ${lastSaved.toLocaleTimeString()}` : `${answered}/${data.questions.length} answered`}
          </span>
        </div>
        <div className="row">
          {warnings > 0 && <span className="warning-count">{warnings} warning{warnings === 1 ? "" : "s"}</span>}
          <span className={`timer${remaining < 5 * 60_000 ? " timer-low" : ""}`} aria-label="Time remaining">{blocked ? "Paused" : fmt(remaining)}</span>
        </div>
      </header>

      <div className="exam-layout">
        <div className="exam-main">
          {data.questions.map((q, i) => (
            <section key={q.id} id={`question-${i + 1}`} className="card stack" aria-labelledby={`q-${q.id}`}>
              <div className="row-between">
                <h2 id={`q-${q.id}`}>Question {i + 1}</h2>
                <span className="badge">{q.marks} mark{q.marks === 1 ? "" : "s"}</span>
              </div>
              <p className="question-text no-select">{q.text}</p>
              {q.type === "DESCRIPTIVE" ? (
                <textarea className="textarea" aria-label={`Answer to question ${i + 1}`} value={(answers[q.id] as string) ?? ""} onChange={(e) => setAnswer(q.id, e.target.value)} />
              ) : (
                <div className="stack-sm" role={q.type === "SINGLE" ? "radiogroup" : "group"}>
                  {q.type === "MULTIPLE" && <span className="small muted">Select all that apply.</span>}
                  {q.options.map((o) => {
                    const current = answers[q.id]
                    const selected = Array.isArray(current) ? current.includes(o.id) : current === o.id
                    const toggle = () => {
                      if (q.type === "SINGLE") setAnswer(q.id, o.id)
                      else {
                        const list = Array.isArray(current) ? current : []
                        setAnswer(q.id, selected ? list.filter((x) => x !== o.id) : [...list, o.id])
                      }
                    }
                    return (
                      <label key={o.id} className={`option no-select${selected ? " selected" : ""}`}>
                        <input type={q.type === "SINGLE" ? "radio" : "checkbox"} name={q.id} checked={selected} onChange={toggle} />
                        {o.text}
                      </label>
                    )
                  })}
                </div>
              )}
            </section>
          ))}

          <div id="submit-box" className="card stack">
            <Alert>{submitError}</Alert>
            {confirming ? (
              <div className="row-between">
                <span>Submit now? {data.questions.length - answered > 0 && `${data.questions.length - answered} question(s) are unanswered. `}You cannot change answers afterwards.</span>
                <div className="row">
                  <button className="btn" onClick={() => setConfirming(false)}>Keep working</button>
                  <button className="btn btn-primary" onClick={submit}>Submit exam</button>
                </div>
              </div>
            ) : (
              <div className="row-between">
                <span className="small muted">{answered} of {data.questions.length} answered</span>
                <button className="btn btn-primary" onClick={() => setConfirming(true)}>Finish and submit</button>
              </div>
            )}
          </div>
        </div>

        <aside className="navigator card card-tight" aria-label="Question navigator">
          <video ref={selfView} className="self-view" autoPlay muted playsInline aria-label="Your camera" />
          <span className="meta">● Camera, mic and screen are shared with the proctor</span>
          <span className="meta">{answered} of {data.questions.length} answered</span>
          <div className="nav-grid">
            {data.questions.map((q, i) => {
              const v = answers[q.id]
              const isAnswered = Array.isArray(v) ? v.length > 0 : !!v
              return (
                <button key={q.id} className={`nav-cell${isAnswered ? " answered" : ""}`} aria-label={`Question ${i + 1}${isAnswered ? ", answered" : ""}`}
                  onClick={() => document.getElementById(`question-${i + 1}`)?.scrollIntoView({ behavior: "smooth", block: "start" })}>
                  {i + 1}
                </button>
              )
            })}
          </div>
          <button className="btn btn-primary btn-sm" onClick={() => { setConfirming(true); document.getElementById("submit-box")?.scrollIntoView({ behavior: "smooth" }) }}>Submit</button>
        </aside>
      </div>
    </div>
  )
}
