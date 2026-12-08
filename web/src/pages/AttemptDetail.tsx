import { useState } from "react"
import { Link, useParams } from "react-router-dom"
import { api, fmtDate } from "../api"
import { useAuth } from "../auth"
import { pct, PhaseBadge, score, type Phase } from "../lifecycle"
import { eventText, isGadget, type EventDetail } from "../events"
import { Alert, Badge, Loading, PageHeader, useAction, useLoad } from "../ui"
import { ActivitySummary } from "./ExamDetail"

type Opt = { id: string; text: string; isCorrect: boolean }
type Q = {
  id: string; code: string; type: "SINGLE" | "MULTIPLE" | "DESCRIPTIVE"; text: string; marks: number; modelAnswer: string | null
  options: Opt[]; answer: string | string[] | null; savedAt: string | null; mark: number | null; comment: string | null
}
type Data = {
  attempt: { id: string; status: string; startedAt: string; submittedAt: string | null; deadline: string; endReason: string | null; blocked: boolean; reopenCount: number; user: { name: string; email: string; batch: string | null } }
  exam: { id: string; title: string; phase: Phase; resultsApprovedAt: string | null }
  result: { total: number; status: string } | null
  maxMarks: number
  questions: Q[]
  activity: { counts: Record<string, number>; score: number; threshold: number; weights: Record<string, number> }
  events: { id: string; type: string; occurredAt: string; detail?: EventDetail; hasSnapshot: boolean }[]
  incident: { score: number; decision: string | null; note: string | null; reviewedAt: string | null } | null
}

const STATUS: Record<string, string> = { IN_PROGRESS: "Writing", SUBMITTED: "Submitted", AUTO_SUBMITTED: "Time ran out (auto-submitted)" }
const ENDED_BY: Record<string, string> = { PROCTOR: "Ended by proctor", TIME_UP: "Time ran out (auto-submitted)", STUDENT: "Submitted" }

function minutes(a: string, b: string | null) {
  if (!b) return null
  return Math.max(1, Math.round((new Date(b).getTime() - new Date(a).getTime()) / 60_000))
}

export default function AttemptDetail() {
  const { id } = useParams()
  const { has } = useAuth()
  const { data, error, loading, reload } = useLoad(() => api.get<Data>(`/review/attempts/${id}`), [id])
  if (loading && !data) return <Loading />
  if (!data) return <Alert>{error}</Alert>
  const { attempt, exam, maxMarks, questions, activity, events, incident } = data
  // A reopened attempt keeps its old draft result until it ends again; don't show a stale score.
  const result = attempt.status === "IN_PROGRESS" ? null : data.result
  const took = minutes(attempt.startedAt, attempt.submittedAt)
  const ungraded = questions.filter((q) => q.type === "DESCRIPTIVE" && q.answer !== null && q.mark === null).length

  return (
    <div className="stack">
      <Link className="meta" to={`/exams/${exam.id}?tab=attempts`}>‹ {exam.title}</Link>
      <PageHeader
        title={attempt.user.name}
        subtitle={<>{attempt.user.email} · {attempt.user.batch ?? "No batch"}</>}
        actions={<>{exam.phase === "LIVE" && has("ADMIN", "INVIGILATOR") && <Link className="btn btn-sm" to={`/exams/${exam.id}/proctor`}>Live proctoring</Link>}<PhaseBadge phase={exam.phase} /></>}
      />

      <div className="grid-2">
        <div className="card card-tight stat">
          <span className="stat-value">{result ? score(result.total, maxMarks) : "—"}</span>
          <span className="stat-label">{result ? `${pct(result.total, maxMarks)}% · ${result.status === "APPROVED" ? "published to student" : "not yet published"}` : attempt.status === "IN_PROGRESS" ? "Still writing — scored when the attempt ends" : "Not scored yet"}{ungraded > 0 && ` · ${ungraded} answer(s) to mark`}</span>
        </div>
        <div className="card card-tight stat">
          <span className="stat-value small">{attempt.blocked ? "Paused by proctor" : attempt.endReason ? ENDED_BY[attempt.endReason] : STATUS[attempt.status]}</span>
          <span className="stat-label">Started {fmtDate(attempt.startedAt)}{took && ` · took ${took} min`}{attempt.reopenCount > 0 && ` · reopened ×${attempt.reopenCount}`}</span>
        </div>
        <div className="card card-tight stat">
          <ActivitySummary activity={activity} threshold={activity.threshold} />
          <span className="stat-label">{incident ? (incident.reviewedAt ? `Incident reviewed: ${incident.decision?.replace(/_/g, " ").toLowerCase()}` : "Incident open for review") : activity.score >= activity.threshold ? "" : `An incident opens at ${activity.threshold} points`}</span>
        </div>
      </div>

      {incident && !incident.reviewedAt && (
        <div className="next-step next-step-warning">
          <span className="grow">This attempt crossed the activity threshold. An invigilator should review the timeline and record a decision.</span>
          <Link className="btn btn-primary" to={`/incidents?open=${attempt.id}`}>Review incident</Link>
        </div>
      )}

      <h2 className="section-title">Answers</h2>
      {questions.map((q, i) => <AnswerCard key={q.id} q={q} n={i + 1} attemptId={attempt.id} editable={!exam.resultsApprovedAt && attempt.status !== "IN_PROGRESS"} onSaved={reload} />)}

      <h2 className="section-title">Activity timeline</h2>
      {events.length === 0 ? <p className="meta">No flagged activity during this attempt.</p> : (
        <div className="list">
          {events.map((e) => (
            <div key={e.id} className="list-item">
              <span className="meta mono">{new Date(e.occurredAt).toLocaleTimeString()}</span>
              <span className={`grow${isGadget(e.type) ? " gadget-chip" : ""}`}>{eventText(e.type, e.detail)}</span>
              {e.hasSnapshot && <a href={`/api/snapshots/${e.id}`} target="_blank" rel="noreferrer"><img className={isGadget(e.type) ? "evidence-thumb" : "snapshot"} src={`/api/snapshots/${e.id}`} alt={`Camera at ${eventText(e.type, e.detail)}`} /></a>}
              <span className="meta">+{activity.weights[e.type]}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

function AnswerCard({ q, n, attemptId, editable, onSaved }: { q: Q; n: number; attemptId: string; editable: boolean; onSaved: () => void }) {
  const { has } = useAuth()
  const selected = new Set(Array.isArray(q.answer) ? q.answer : q.answer ? [q.answer] : [])
  const full = q.mark !== null && q.mark >= q.marks
  const resultBadge = q.answer === null || (Array.isArray(q.answer) && q.answer.length === 0) || q.answer === ""
    ? <Badge value="not answered" />
    : q.mark === null ? <Badge value="to mark" kind="warning" /> : <Badge value={`${q.mark} / ${q.marks}`} kind={full ? "success" : q.mark > 0 ? "warning" : "danger"} />

  return (
    <div className="card stack-sm">
      <div className="row-between">
        <h3>Question {n} <span className="meta mono">{q.code}</span></h3>
        {resultBadge}
      </div>
      <p className="question-text">{q.text}</p>
      {q.type === "DESCRIPTIVE" ? (
        <>
          <div className="card card-tight question-text">{typeof q.answer === "string" && q.answer ? q.answer : <span className="muted">(no answer)</span>}</div>
          {q.modelAnswer && <p className="meta"><strong>Model answer:</strong> {q.modelAnswer}</p>}
          {q.comment && <p className="meta"><strong>Evaluator comment:</strong> {q.comment}</p>}
          {editable && has("ADMIN") && q.answer !== null && <InlineMark q={q} attemptId={attemptId} onSaved={onSaved} />}
        </>
      ) : (
        <div className="stack-sm">
          {q.options.map((o) => {
            const picked = selected.has(o.id)
            const cls = picked ? (o.isCorrect ? "answer-ok" : "answer-bad") : o.isCorrect ? "answer-key" : ""
            return (
              <div key={o.id} className={`option ${cls}`}>
                <span className="grow">{o.text}</span>
                {picked && <span className="meta">student's choice</span>}
                {o.isCorrect && <span className="meta">correct</span>}
              </div>
            )
          })}
          {q.type === "MULTIPLE" && q.mark === 0 && q.options.some((o) => o.isCorrect && selected.has(o.id)) && (
            <p className="meta">Partly right, but multiple choice is all-or-nothing: every correct option (and no wrong one) must be selected.</p>
          )}
        </div>
      )}
    </div>
  )
}

function InlineMark({ q, attemptId, onSaved }: { q: Q; attemptId: string; onSaved: () => void }) {
  const [mark, setMark] = useState(q.mark === null ? "" : String(q.mark))
  const [comment, setComment] = useState(q.comment ?? "")
  const { busy, error, run } = useAction()
  return (
    <div className="stack-sm">
      <Alert>{error}</Alert>
      <div className="row">
        <input className="input" type="number" min={0} max={q.marks} step="0.5" value={mark} onChange={(e) => setMark(e.target.value)} aria-label={`Mark out of ${q.marks}`} placeholder={`0–${q.marks}`} />
        <input className="input grow" value={comment} onChange={(e) => setComment(e.target.value)} placeholder="Comment for the student (optional)" aria-label="Comment" />
        <button className="btn btn-primary" disabled={busy || mark === ""} onClick={async () => {
          const ok = await run(() => api.put(`/grading/attempts/${attemptId}/answers/${q.id}`, { mark: Number(mark), ...(comment ? { comment } : {}) }))
          if (ok) onSaved()
        }}>Save mark</button>
      </div>
    </div>
  )
}
