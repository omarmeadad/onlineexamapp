import { useCallback, useEffect, useRef, useState } from "react"
import { Link, useParams } from "react-router-dom"
import { api, fmtDate } from "../api"
import { createViewer, type PeerDiagnostics, type PeerState, type RemoteStreams } from "../proctor/rtc"
import { openLive, type LiveMessage } from "../proctor/socket"
import { useToast } from "../toast"
import { eventText, isGadget, type EventDetail } from "../events"
import { Alert, Empty, Field, Loading, PageHeader, useAction, useLoad } from "../ui"

type Activity = { counts: Record<string, number>; score: number }
type Row = {
  id: string; status: "IN_PROGRESS" | "SUBMITTED" | "AUTO_SUBMITTED"; blocked: boolean; endReason: string | null; reopenCount: number
  remainingMs: number; answered: number; submittedAt: string | null
  user: { id: string; name: string; email: string; batch: string | null }
  activity: Activity; incident: { reviewedAt: string | null } | null
}
type Data = { exam: { id: string; title: string; questions: number; endTime: string; phase: string }; threshold: number; attempts: Row[]; notStarted: { id: string }[] }
type FeedItem = { key: number; attemptId: string; type: string; at: string; detail?: EventDetail; eventId?: string; hasSnapshot?: boolean }

const label = (t: string) => t.replace(/_/g, " ").toLowerCase()

/** One live flag: gadget sightings show the device, confidence and the annotated camera frame. */
function FeedEntry({ f }: { f: FeedItem }) {
  const gadget = isGadget(f.type)
  return (
    <>
      <span className={`badge ${gadget ? "badge-danger" : "badge-warning"}`}>{eventText(f.type, f.detail)}</span>
      {gadget && f.hasSnapshot && f.eventId && (
        <a href={`/api/snapshots/${f.eventId}`} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}>
          <img className="evidence-thumb" src={`/api/snapshots/${f.eventId}`} alt={`Camera when ${eventText(f.type, f.detail)}`} />
        </a>
      )}
    </>
  )
}
const mins = (ms: number) => `${Math.max(0, Math.round(ms / 60_000))} min`
const END: Record<string, string> = { STUDENT: "Submitted", TIME_UP: "Time ran out", PROCTOR: "Ended by proctor" }

function StreamVideo({ stream, muted = true, className }: { stream?: MediaStream; muted?: boolean; className?: string }) {
  const ref = useRef<HTMLVideoElement>(null)
  useEffect(() => { if (ref.current) ref.current.srcObject = stream ?? null }, [stream])
  useEffect(() => { if (ref.current) ref.current.muted = muted }, [muted])
  return <video ref={ref} className={className} autoPlay playsInline muted={muted} />
}

/**
 * Plays one student's microphone. Audio starts after a click on the page (the browser's
 * autoplay rule is satisfied by the proctor's click on the mic button).
 */
function StudentAudio({ stream, on, onBlocked }: { stream?: MediaStream; on: boolean; onBlocked: () => void }) {
  const ref = useRef<HTMLAudioElement>(null)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const tracks = stream?.getAudioTracks() ?? []
    if (!on || !tracks.length) { el.pause(); el.srcObject = null; return }
    el.srcObject = new MediaStream(tracks)
    el.muted = false
    el.play().catch(onBlocked)
  }, [stream, on, onBlocked])
  return <audio ref={ref} />
}

/** Live proctoring for one exam: every student's camera, their screen and mic on demand, live flags, and controls. */
export default function LiveProctor() {
  const { id: examId } = useParams() as { id: string }
  const toast = useToast()
  const { data, error, reload } = useLoad(() => api.get<Data>(`/review/exams/${examId}/attempts`), [examId])
  const [online, setOnline] = useState<Set<string>>(new Set())
  const [streams, setStreams] = useState<Record<string, RemoteStreams>>({})
  const [peerState, setPeerState] = useState<Record<string, PeerState>>({})
  const [peerDiag, setPeerDiag] = useState<Record<string, PeerDiagnostics>>({})
  const [activity, setActivity] = useState<Record<string, Activity>>({})
  const [feed, setFeed] = useState<FeedItem[]>([])
  const [selected, setSelected] = useState<string | null>(null)
  const [listening, setListening] = useState<Set<string>>(new Set())
  const toggleListen = (attemptId: string) =>
    setListening((cur) => { const n = new Set(cur); n.has(attemptId) ? n.delete(attemptId) : n.add(attemptId); return n })
  const audioBlocked = useCallback(() => toast("The browser blocked audio. Click the mic button again.", "warning"), [toast])
  const viewer = useRef<ReturnType<typeof createViewer> | null>(null)
  const feedKey = useRef(0)
  // Toast for proctors when the AI spots a gadget (names resolve from the latest data).
  const gadgetAlert = useRef<((attemptId: string, d: EventDetail) => void) | null>(null)
  const reloadSoon = useRef<number | undefined>(undefined)

  const scheduleReload = useCallback(() => {
    window.clearTimeout(reloadSoon.current)
    reloadSoon.current = window.setTimeout(() => reload(), 400)
  }, [reload])

  useEffect(() => {
    const live = openLive({ role: "proctor", examId }, (m: LiveMessage) => {
      if (m.type === "hello") {
        setOnline(new Set(m.online))
        m.online.forEach((a: string) => viewer.current?.watch(a))
      } else if (m.type === "presence") {
        setOnline((s) => { const n = new Set(s); m.online ? n.add(m.attemptId) : n.delete(m.attemptId); return n })
        if (m.online) viewer.current?.watch(m.attemptId)
        else setStreams((s) => { const n = { ...s }; delete n[m.attemptId]; return n })
      } else if (m.type === "signal") {
        viewer.current?.handle(m).catch(() => {})
      } else if (m.type === "flags") {
        setActivity((a) => ({ ...a, [m.attemptId]: m.activity }))
        setFeed((f) => [...m.events.map((type: string) => ({ key: feedKey.current++, attemptId: m.attemptId, type, at: m.at, detail: m.detail, eventId: m.eventId, hasSnapshot: m.hasSnapshot })), ...f].slice(0, 100))
        if (m.events.includes("GADGET_DETECTED") && m.detail) gadgetAlert.current?.(m.attemptId, m.detail)
      } else if (m.type === "status") {
        scheduleReload()
      }
    })
    viewer.current = createViewer(
      live,
      (attemptId, s) => setStreams((all) => ({ ...all, [attemptId]: s })),
      (attemptId, st, d) => {
        setPeerState((all) => ({ ...all, [attemptId]: st }))
        setPeerDiag((all) => ({ ...all, [attemptId]: d }))
      },
    )
    return () => { viewer.current?.closeAll(); live.close() }
  }, [examId, scheduleReload])

  if (!data) return error ? <Alert>{error}</Alert> : <Loading />

  const actOf = (r: Row) => activity[r.id] ?? r.activity
  const active = data.attempts.filter((a) => a.status === "IN_PROGRESS")
  const ended = data.attempts.filter((a) => a.status !== "IN_PROGRESS")
  const focus = data.attempts.find((a) => a.id === selected)
  const name = (attemptId: string) => data.attempts.find((a) => a.id === attemptId)?.user.name ?? "Student"
  gadgetAlert.current = (attemptId, d) => toast(`${name(attemptId)}: ${eventText("GADGET_DETECTED", d)}. A photo was saved as evidence.`, "danger")

  return (
    <div className="stack">
      <Link className="meta" to={`/exams/${examId}?tab=attempts`}>‹ {data.exam.title}</Link>
      <PageHeader
        title="Live proctoring"
        subtitle={`${active.length} writing · ${online.size} connected · ${ended.length} finished · ${data.notStarted.length} not started · closes ${fmtDate(data.exam.endTime)}`}
        actions={<Link className="btn" to={`/evidence?examId=${examId}`}>Gadget evidence</Link>}
      />
      <p className="meta">Each tile shows the student's screen with their camera in the corner. Use the mic button to listen. Click a tile to enlarge it and to pause, end or reopen the exam. Flags are a prompt to look closer; nothing happens to a student unless you act.</p>

      {focus && (
        <Focus
          row={focus}
          threshold={data.threshold}
          activity={actOf(focus)}
          streams={streams[focus.id]}
          online={online.has(focus.id)}
          peer={peerState[focus.id]}
          diag={peerDiag[focus.id]}
          onReconnect={() => viewer.current?.watch(focus.id)}
          listening={listening.has(focus.id)}
          onToggleListen={() => toggleListen(focus.id)}
          feed={feed.filter((f) => f.attemptId === focus.id)}
          onClose={() => setSelected(null)}
          onChanged={(msg) => { toast(msg, "success"); reload() }}
        />
      )}

      <h2 className="section-title">Writing now</h2>
      {active.length === 0 ? <Empty>No one is writing right now.</Empty> : (
        <div className="tiles">
          {active.map((a) => {
            const act = actOf(a)
            const s = streams[a.id]
            const ok = peerState[a.id] !== "failed"
            const status = !online.has(a.id) ? "Not connected" : peerState[a.id] === "failed" ? "Video failed — open to retry" : "Connecting…"
            return (
              <div key={a.id} className={`tile${act.score >= data.threshold ? " over" : act.score > 0 ? " flagged" : ""}${selected === a.id ? " selected" : ""}`}>
                <button className="tile-media btn-reset" onClick={() => setSelected(a.id)} aria-label={`Open ${a.user.name}`}>
                  {s?.screen && ok ? <StreamVideo stream={s.screen} className="tile-screen" /> : <span className="meta">{status}</span>}
                  {s?.camera && ok && <StreamVideo stream={s.camera} className="tile-camera" />}
                  {a.blocked && <span className="badge badge-danger overlay-label">Paused</span>}
                </button>
                <div className="tile-body">
                  <div className="row-between">
                    <span><span className={`online-dot${online.has(a.id) ? " on" : ""}`} />{a.user.name}</span>
                    <div className="row">
                      <span className={`badge ${act.score >= data.threshold ? "badge-danger" : act.score > 0 ? "badge-warning" : ""}`}>{act.score} pts</span>
                      <button
                        className={`btn btn-sm mic-btn${listening.has(a.id) ? " btn-primary" : ""}`}
                        disabled={!s?.camera || !ok}
                        aria-pressed={listening.has(a.id)}
                        aria-label={`${listening.has(a.id) ? "Mute" : "Listen to"} ${a.user.name}'s microphone`}
                        title={listening.has(a.id) ? "Mute microphone" : "Listen to microphone"}
                        onClick={() => toggleListen(a.id)}
                      >{listening.has(a.id) ? "🔊 Mic on" : "🔈 Mic off"}</button>
                    </div>
                  </div>
                  <span className="meta">{a.user.batch ?? "No batch"} · {a.answered}/{data.exam.questions} answered{a.reopenCount ? ` · reopened ×${a.reopenCount}` : ""}</span>
                  <span className="meta">{Object.entries(act.counts).map(([t, n]) => `${label(t)} ×${n}`).join(", ") || "No flags"}</span>
                </div>
                <StudentAudio stream={s?.camera} on={listening.has(a.id) && ok} onBlocked={audioBlocked} />
              </div>
            )
          })}
        </div>
      )}

      <h2 className="section-title">Live flags</h2>
      {feed.length === 0 ? <p className="meta">Flags appear here as they happen.</p> : (
        <div className="list feed">
          {feed.slice(0, 30).map((f) => (
            <button key={f.key} className="list-item clickable btn-reset" onClick={() => setSelected(f.attemptId)}>
              <span className="meta mono">{new Date(f.at).toLocaleTimeString()}</span>
              <span className="grow">{name(f.attemptId)}</span>
              <FeedEntry f={f} />
            </button>
          ))}
        </div>
      )}

      {ended.length > 0 && (
        <>
          <h2 className="section-title">Finished</h2>
          <div className="list">
            {ended.map((a) => (
              <button key={a.id} className="list-item clickable btn-reset" onClick={() => setSelected(a.id)}>
                <span className="grow">{a.user.name} <span className="meta">· {a.user.batch ?? "No batch"}</span></span>
                <span className="meta">{END[a.endReason ?? "STUDENT"]}{a.remainingMs > 0 ? ` · ${mins(a.remainingMs)} left` : ""}</span>
                <span className="badge">{actOf(a).score} pts</span>
                <span className="chev">›</span>
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  )
}

function Focus({ row, threshold, activity, streams, online, peer, diag, onReconnect, listening, onToggleListen, feed, onClose, onChanged }: {
  row: Row; threshold: number; activity: Activity; streams?: RemoteStreams; online: boolean; peer?: PeerState; diag?: PeerDiagnostics; onReconnect: () => void
  listening: boolean; onToggleListen: () => void; feed: FeedItem[]; onClose: () => void; onChanged: (msg: string) => void
}) {
  const [note, setNote] = useState("")
  const [extra, setExtra] = useState(row.remainingMs > 0 ? 0 : 10)
  const [confirmEnd, setConfirmEnd] = useState(false)
  const act = useAction()
  const writing = row.status === "IN_PROGRESS"

  const call = async (path: string, body: object, msg: string) => {
    const ok = await act.run(() => api.post(`/proctor/attempts/${row.id}/${path}`, body))
    if (ok) { setConfirmEnd(false); setNote(""); onChanged(msg) }
  }
  const videoStatus = !online ? "Student not connected" : peer === "failed" ? "Video connection failed" : peer === "connected" ? "" : "Connecting video…"

  return (
    <div className="card stack">
      <div className="row-between">
        <div className="stack-sm">
          <h2><span className={`online-dot${online ? " on" : ""}`} />{row.user.name}</h2>
          <span className="meta">{row.user.email} · {row.user.batch ?? "No batch"} · {writing ? (row.blocked ? `Paused · ${mins(row.remainingMs)} left` : `Writing · ${mins(row.remainingMs)} left`) : END[row.endReason ?? "STUDENT"]}</span>
        </div>
        <div className="row">
          <Link className="btn btn-sm" to={`/attempts/${row.id}`}>Full attempt</Link>
          <button className="btn btn-sm btn-ghost" onClick={onClose}>Close</button>
        </div>
      </div>

      {writing && online && (
        <div className="row-between">
          <span className="meta">
            {peer === "connected" ? "● Live video connected" : videoStatus}
            {diag && <span className="mono"> · ICE {diag.ice}{diag.route ? ` · route ${diag.route}` : ""}</span>}
            {peer === "failed" && <> — the two browsers could not reach each other. Both must be on the same network (or the network needs a TURN relay). Try Reconnect video.</>}
          </span>
          <button className="btn btn-sm" onClick={onReconnect}>Reconnect video</button>
        </div>
      )}
      {writing && (
        <div className="focus">
          <div className="stack-sm">
            <span className="meta">Screen</span>
            <div className="screen-view">{streams?.screen && peer !== "failed" ? <StreamVideo stream={streams.screen} /> : <span>{videoStatus || "Waiting for screen…"}</span>}</div>
          </div>
          <div className="stack-sm">
            <span className="meta">Camera</span>
            <div className="tile-video">{streams?.camera && peer !== "failed" ? <StreamVideo stream={streams.camera} /> : <span className="meta">{videoStatus || "No camera"}</span>}</div>
            <button className={`btn btn-sm${listening ? " btn-primary" : ""}`} disabled={!streams?.camera || peer === "failed"} onClick={onToggleListen}>
              {listening ? "🔊 Listening — click to mute" : "🔈 Listen to microphone"}
            </button>
            <div className="stack-sm">
              <span className={`badge ${activity.score >= threshold ? "badge-danger" : activity.score ? "badge-warning" : ""}`}>{activity.score} flag points (incident at {threshold})</span>
              <span className="meta">{Object.entries(activity.counts).map(([t, n]) => `${label(t)} ×${n}`).join(", ") || "No flags yet"}</span>
            </div>
            {feed.length > 0 && (
              <div className="list feed">
                {feed.map((f) => <div key={f.key} className="list-item"><span className="meta mono">{new Date(f.at).toLocaleTimeString()}</span><FeedEntry f={f} /></div>)}
              </div>
            )}
          </div>
        </div>
      )}

      <Alert>{act.error}</Alert>
      {writing ? (
        <div className="stack-sm">
          <Field label="Message to the student" hint={row.blocked ? "Shown on their pause screen." : "Shown as a notice on their screen. Also sent with Block."}>
            <input className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Please remove the phone from your desk" />
          </Field>
          <div className="row">
            <button className="btn" disabled={act.busy || !note.trim()} onClick={() => call("message", { note }, "Message sent")}>Send message</button>
            {row.blocked
              ? <button className="btn btn-primary" disabled={act.busy} onClick={() => call("unblock", {}, `${row.user.name}'s exam resumed`)}>Unblock (resume)</button>
              : <button className="btn" disabled={act.busy} onClick={() => call("block", { ...(note ? { note } : {}) }, `${row.user.name}'s exam paused`)}>Block (pause)</button>}
            {confirmEnd ? (
              <>
                <span className="meta">End now and submit their answers?</span>
                <button className="btn btn-danger" disabled={act.busy} onClick={() => call("terminate", { ...(note ? { note } : {}) }, `${row.user.name}'s exam ended`)}>Yes, end exam</button>
                <button className="btn" onClick={() => setConfirmEnd(false)}>Cancel</button>
              </>
            ) : <button className="btn btn-danger" onClick={() => setConfirmEnd(true)}>End exam</button>}
          </div>
        </div>
      ) : (
        <div className="stack-sm">
          <p className="meta">Reopening gives the student back {mins(row.remainingMs)} plus any extra time. Their warnings and flag points are kept, and they go through the system check again.</p>
          <div className="row">
            <Field label="Extra minutes"><input className="input" type="number" min={0} max={180} value={extra} onChange={(e) => setExtra(Number(e.target.value))} /></Field>
            <button className="btn btn-primary" disabled={act.busy || (row.remainingMs <= 0 && extra <= 0)} onClick={() => call("reopen", { extraMinutes: extra }, `${row.user.name}'s exam reopened`)}>Reopen exam</button>
          </div>
        </div>
      )}
    </div>
  )
}
