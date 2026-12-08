import { useEffect, useRef, useState } from "react"
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom"
import { api, fmtDate, toLocalInput } from "../api"
import { useAuth } from "../auth"
import { nextStep, NextStepPanel, pct, PhaseBadge, score, Stepper, type ExamSummary } from "../lifecycle"
import { useToast } from "../toast"
import { Alert, Badge, Empty, Field, groupByBatch, Loading, PageHeader, TriCheckbox, useAction, useLoad } from "../ui"
import { QuestionFilters, Tags, useQuestionSearch, type Question } from "./Questions"
import { DuplicateScan } from "../duplicates"

type Exam = {
  id: string; title: string; startTime: string; endTime: string; durationMin: number; status: "DRAFT" | "PUBLISHED"
  questions: { questionId: string; order: number; question: Question }[]
}
type Tab = "setup" | "attempts" | "report"

export default function ExamDetail() {
  const { id } = useParams()
  const { has } = useAuth()
  const [params, setParams] = useSearchParams()
  const { data, error, loading, reload } = useLoad(() => api.get<{ exam: Exam; summary: ExamSummary }>(`/exams/${id}`), [id])

  if (loading && !data) return <Loading />
  if (!data) return <Alert>{error}</Alert>
  const { exam, summary } = data
  const phase = summary.phase

  const tabs: { key: Tab; label: string }[] = [
    ...(has("FACULTY", "ADMIN") ? [{ key: "setup" as const, label: phase === "DRAFT" ? "Setup" : "Questions & students" }] : []),
    ...(phase !== "DRAFT" ? [{ key: "attempts" as const, label: phase === "LIVE" ? "Live monitor" : "Submissions" }] : []),
    ...(has("FACULTY", "ADMIN") && (phase === "MARKING" || phase === "RESULTS") ? [{ key: "report" as const, label: "Report" }] : []),
  ]
  const fallback: Tab = phase === "DRAFT" || phase === "SCHEDULED" ? "setup" : phase === "RESULTS" ? "report" : "attempts"
  const requested = params.get("tab") as Tab | null
  const tab = tabs.find((t) => t.key === requested)?.key ?? (tabs.find((t) => t.key === fallback)?.key ?? tabs[0]?.key)
  const setTab = (t: string) => setParams({ tab: t }, { replace: true })

  return (
    <div className="stack">
      <PageHeader
        title={exam.title}
        subtitle={<>{fmtDate(exam.startTime)} – {fmtDate(exam.endTime)} · {exam.durationMin} min per student · {summary.questions} questions · {summary.maxMarks} marks</>}
        actions={<><PhaseBadge phase={phase} /><Link className="btn btn-sm" to="/exams">All exams</Link></>}
      />
      <Stepper phase={phase} />
      <NextStepPanel step={nextStep(summary, has)} onTab={setTab} currentTab={tab} />

      {tabs.length > 1 && (
        <div className="tabs" role="tablist">
          {tabs.map((t) => (
            <button key={t.key} role="tab" aria-selected={tab === t.key} className={`tab${tab === t.key ? " active" : ""}`} onClick={() => setTab(t.key)}>{t.label}</button>
          ))}
        </div>
      )}

      {tab === "setup" && <Setup exam={exam} summary={summary} onChange={reload} />}
      {tab === "attempts" && <Attempts summary={summary} onChange={reload} />}
      {tab === "report" && <Reports examId={exam.id} />}
    </div>
  )
}

// ======================= Setup (checklist) =======================

function Setup({ exam, summary, onChange }: { exam: Exam; summary: ExamSummary; onChange: () => void }) {
  const { has } = useAuth()
  const draft = exam.status === "DRAFT"
  const canEdit = draft && has("FACULTY")
  const [open, setOpen] = useState<"details" | "questions" | "students" | null>(
    !draft ? null : summary.questions === 0 ? "questions" : summary.enrolled === 0 ? "students" : null,
  )
  const publish = useAction()
  const toast = useToast()
  const canEnrol = has("ADMIN", "FACULTY") && summary.phase !== "RESULTS"
  const ready = summary.questions > 0 && summary.enrolled > 0

  return (
    <div className="stack">
      <SetupStep n={1} title="Details" done summary={`${fmtDate(exam.startTime)} – ${fmtDate(exam.endTime)}, ${exam.durationMin} min each`}
        open={open === "details"} onToggle={canEdit ? () => setOpen(open === "details" ? null : "details") : undefined}>
        <Details exam={exam} onSaved={() => { setOpen(null); onChange() }} />
      </SetupStep>

      <SetupStep n={2} title="Questions" done={summary.questions > 0}
        summary={summary.questions ? `${summary.questions} questions · ${summary.maxMarks} marks${summary.descriptiveQuestions ? ` · ${summary.descriptiveQuestions} need manual marking` : ""}` : "No questions yet"}
        open={open === "questions"} onToggle={() => setOpen(open === "questions" ? null : "questions")} actionLabel={canEdit ? "Choose" : "View"}>
        {canEdit ? <QuestionPicker exam={exam} onSaved={() => { setOpen(null); onChange() }} /> : <QuestionList exam={exam} />}
        {has("FACULTY", "ADMIN") && exam.questions.length > 1 && (
          <div className="card card-tight stack-sm">
            <strong>AI duplicate check for this paper</strong>
            <DuplicateScan url={`/exams/${exam.id}/duplicates`} label="Scan this paper for duplicates" scope="this paper" />
          </div>
        )}
      </SetupStep>

      <SetupStep n={3} title="Students" done={summary.enrolled > 0} summary={summary.enrolled ? `${summary.enrolled} enrolled` : "No students enrolled yet"}
        open={open === "students"} onToggle={() => setOpen(open === "students" ? null : "students")} actionLabel={canEnrol ? "Choose" : "View"}>
        <Enrolment examId={exam.id} canEdit={canEnrol} onSaved={() => { setOpen(null); onChange() }} />
      </SetupStep>

      {draft && (
        <div className="card stack-sm">
          <div className="row-between">
            <div className="row"><span className="step-dot">4</span><h2>Publish</h2></div>
            {has("FACULTY") && (
              <button className="btn btn-primary" disabled={publish.busy || !ready} onClick={async () => {
                const ok = await publish.run(() => api.post(`/exams/${exam.id}/publish`))
                if (ok) { toast("Exam published. Students will see it when it opens.", "success"); onChange() }
              }}>Publish exam</button>
            )}
          </div>
          <p className="small muted">
            {ready ? "Publishing locks the questions (edits create new versions) and makes the exam visible to enrolled students when it opens." : "Add questions and students first."}
          </p>
          <Alert>{publish.error}</Alert>
        </div>
      )}
    </div>
  )
}

function SetupStep({ n, title, done, summary, open, onToggle, actionLabel = "Edit", children }: {
  n: number; title: string; done: boolean; summary: string; open: boolean; onToggle?: () => void; actionLabel?: string; children: React.ReactNode
}) {
  return (
    <div className="card stack">
      <div className="row-between">
        <div className="row">
          <span className={`step-dot${done ? " step-dot-done" : ""}`}>{done ? "✓" : n}</span>
          <div className="stack-sm">
            <h2>{title}</h2>
            <span className="meta">{summary}</span>
          </div>
        </div>
        {onToggle && <button className="btn btn-sm" onClick={onToggle}>{open ? "Close" : actionLabel}</button>}
      </div>
      {open && children}
    </div>
  )
}

function Details({ exam, onSaved }: { exam: Exam; onSaved: () => void }) {
  const [form, setForm] = useState({ title: exam.title, startTime: toLocalInput(exam.startTime), endTime: toLocalInput(exam.endTime), durationMin: exam.durationMin })
  const save = useAction()
  return (
    <div className="stack">
      <Alert>{save.error}</Alert>
      <Field label="Title"><input className="input" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} /></Field>
      <div className="grid-2">
        <Field label="Opens"><input className="input" type="datetime-local" value={form.startTime} onChange={(e) => setForm({ ...form, startTime: e.target.value })} /></Field>
        <Field label="Closes"><input className="input" type="datetime-local" value={form.endTime} onChange={(e) => setForm({ ...form, endTime: e.target.value })} /></Field>
        <Field label="Time per student (minutes)"><input className="input" type="number" min={1} value={form.durationMin} onChange={(e) => setForm({ ...form, durationMin: Number(e.target.value) })} /></Field>
      </div>
      <div>
        <button className="btn btn-primary" disabled={save.busy} onClick={async () => {
          const ok = await save.run(() => api.patch(`/exams/${exam.id}`, { ...form, startTime: new Date(form.startTime).toISOString(), endTime: new Date(form.endTime).toISOString() }))
          if (ok) onSaved()
        }}>Save details</button>
      </div>
    </div>
  )
}

function QuestionList({ exam }: { exam: Exam }) {
  if (!exam.questions.length) return <Empty>No questions.</Empty>
  return (
    <div className="list">
      {exam.questions.map((q, i) => (
        <div key={q.questionId} className="list-item">
          <span className="meta">{i + 1}</span>
          <span className="grow">{q.question.text}</span>
          <Badge value={q.question.type} kind="accent" />
          <span className="meta">{Number(q.question.marks)} marks</span>
        </div>
      ))}
    </div>
  )
}

function QuestionPicker({ exam, onSaved }: { exam: Exam; onSaved: () => void }) {
  const [selected, setSelected] = useState<string[]>(exam.questions.map((q) => q.questionId))
  const search = useQuestionSearch()
  const save = useAction()
  const marks = new Map<string, number>()
  exam.questions.forEach((q) => marks.set(q.questionId, Number(q.question.marks)))
  search.data?.questions.forEach((q) => marks.set(q.id, Number(q.marks)))
  const total = selected.reduce((s, id) => s + (marks.get(id) ?? 0), 0)

  return (
    <div className="stack">
      <div className="row-between">
        <span><strong>{selected.length}</strong> selected · {total} marks <span className="muted small">(order = the order you tick them)</span></span>
        <div className="row">
          <Link className="btn btn-sm" to={`/questions/import?examId=${exam.id}`}>Upload question paper</Link>
          <button className="btn btn-primary" disabled={save.busy} onClick={async () => {
            const ok = await save.run(() => api.put(`/exams/${exam.id}/questions`, { questionIds: selected }))
            if (ok) onSaved()
          }}>Save questions</button>
        </div>
      </div>
      <Alert>{save.error}</Alert>
      <QuestionFilters {...search} />
      {search.data && search.data.questions.length > 0 && (() => {
        const shown = search.data.questions.map((q) => q.id)
        const picked = shown.filter((id) => selected.includes(id)).length
        return (
          <div className="row-between">
            <span className="meta">{shown.length} shown · {picked} of them selected</span>
            <div className="row">
              <button className="btn btn-sm" disabled={picked === shown.length} onClick={() => setSelected([...selected, ...shown.filter((id) => !selected.includes(id))])}>Select all {shown.length} shown</button>
              <button className="btn btn-sm" disabled={picked === 0} onClick={() => setSelected(selected.filter((id) => !shown.includes(id)))}>Unselect shown</button>
            </div>
          </div>
        )
      })()}
      {search.loading && !search.data ? <Loading /> : !search.data?.questions.length ? <Empty>No questions match. <Link to="/questions/import">Import some</Link>.</Empty> : (
        <div className="list">
          {search.data.questions.map((q) => (
            <label key={q.id} className="list-item clickable">
              <input type="checkbox" checked={selected.includes(q.id)} onChange={() => setSelected(selected.includes(q.id) ? selected.filter((x) => x !== q.id) : [...selected, q.id])} aria-label={`Select ${q.code}`} />
              <span className="mono meta">{q.code}</span>
              <span className="grow stack-sm"><span>{q.text}</span><Tags tags={q.tags} /></span>
              <Badge value={q.type} kind="accent" />
              <span className="meta">{Number(q.marks)} marks</span>
            </label>
          ))}
        </div>
      )}
    </div>
  )
}

// ======================= Students =======================

type Student = { id: string; name: string; email: string; batch: string | null }

function Enrolment({ examId, canEdit, onSaved }: { examId: string; canEdit: boolean; onSaved: () => void }) {
  const enrolled = useLoad(() => api.get<{ enrolments: Student[] }>(`/exams/${examId}/enrolments`), [examId])
  if (!enrolled.data) return enrolled.error ? <Alert>{enrolled.error}</Alert> : <Loading />
  return canEdit
    ? <EnrolmentPicker examId={examId} initial={enrolled.data.enrolments} onSaved={onSaved} />
    : <EnrolledList students={enrolled.data.enrolments} />
}

function EnrolledList({ students }: { students: Student[] }) {
  if (!students.length) return <Empty>No students enrolled.</Empty>
  return (
    <div className="stack-sm">
      {groupByBatch(students).map(([batch, rows]) => (
        <section key={batch || "none"} className="group">
          <div className="group-header"><span className="group-title grow">{batch || "No batch"}</span><span className="small muted">{rows.length} enrolled</span></div>
          <div className="group-body">{rows.map((s) => <div key={s.id} className="group-row"><span className="grow">{s.name}</span><span className="grow muted">{s.email}</span></div>)}</div>
        </section>
      ))}
    </div>
  )
}

/** Tick a batch to select all its students; untick individuals to leave them out. */
function EnrolmentPicker({ examId, initial, onSaved }: { examId: string; initial: Student[]; onSaved: () => void }) {
  const all = useLoad(() => api.get<{ students: Student[] }>("/exams/enrolment/students"))
  const [selected, setSelected] = useState<Set<string>>(() => new Set(initial.map((s) => s.id)))
  const [q, setQ] = useState("")
  const save = useAction()
  const toast = useToast()
  const fileRef = useRef<HTMLInputElement>(null)

  if (!all.data) return all.error ? <Alert>{all.error}</Alert> : <Loading />
  const students = all.data.students
  const visible = students.filter((s) => !q || `${s.name} ${s.email} ${s.batch ?? ""}`.toLowerCase().includes(q.toLowerCase()))
  const initialIds = new Set(initial.map((s) => s.id))
  const changes = students.filter((s) => selected.has(s.id) !== initialIds.has(s.id)).length

  const setMany = (ids: string[], on: boolean) =>
    setSelected((cur) => {
      const next = new Set(cur)
      ids.forEach((id) => (on ? next.add(id) : next.delete(id)))
      return next
    })

  const submit = async () => {
    const r = await save.run(() => api.put<{ added: number; removed: number; keptStarted: string[] }>(`/exams/${examId}/enrolments`, { userIds: students.filter((s) => selected.has(s.id)).map((s) => s.id) }))
    if (r) {
      toast(`Enrolment saved: ${r.added} added, ${r.removed} removed.${r.keptStarted.length ? ` ${r.keptStarted.length} kept because they already started.` : ""}`, "success")
      onSaved()
    }
  }

  const uploadCsv = async () => {
    const file = fileRef.current?.files?.[0]
    if (!file) return save.setError("Choose a CSV file first")
    const form = new FormData()
    form.append("file", file)
    const r = await save.run(() => api.post<{ added: number; notFound: string[] }>(`/exams/${examId}/enrolments`, form))
    if (r) {
      toast(`Added ${r.added} from file.${r.notFound.length ? ` Not found: ${r.notFound.join(", ")}` : ""}`, r.notFound.length ? "warning" : "success")
      onSaved()
    }
  }

  return (
    <div className="stack">
      <div className="row-between">
        <span><strong>{students.filter((s) => selected.has(s.id)).length}</strong> of {students.length} selected{changes > 0 && <span className="muted"> · {changes} unsaved</span>}</span>
        <button className="btn btn-primary" disabled={save.busy || changes === 0} onClick={submit}>Save students</button>
      </div>
      <Alert>{save.error}</Alert>
      <input className="input" placeholder="Filter by name, email or batch" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Filter students" />
      {visible.length === 0 ? <Empty>No active students{q && " match"}. Add them on the Students page.</Empty> : groupByBatch(visible).map(([batch, rows]) => {
        const n = rows.filter((s) => selected.has(s.id)).length
        return (
          <section key={batch || "none"} className="group" aria-label={`Batch ${batch || "none"}`}>
            <label className="group-header clickable">
              <TriCheckbox label={`Select batch ${batch || "none"}`} checked={n === rows.length} indeterminate={n > 0 && n < rows.length} onChange={(on) => setMany(rows.map((s) => s.id), on)} />
              <span className="group-title grow">{batch || "No batch"}</span>
              <span className="small muted">{n} of {rows.length}</span>
            </label>
            <div className="group-body">
              {rows.map((s) => (
                <label key={s.id} className="group-row clickable">
                  <input type="checkbox" checked={selected.has(s.id)} onChange={(e) => setMany([s.id], e.target.checked)} aria-label={`Enrol ${s.name}`} />
                  <span className="grow">{s.name}</span>
                  <span className="grow muted">{s.email}</span>
                </label>
              ))}
            </div>
          </section>
        )
      })}
      <details>
        <summary className="small muted clickable">Or upload a CSV of student emails</summary>
        <div className="row">
          <input ref={fileRef} type="file" accept=".csv,.txt" className="input grow" aria-label="Enrolment CSV" />
          <button className="btn" disabled={save.busy} onClick={uploadCsv}>Upload</button>
        </div>
      </details>
    </div>
  )
}

// ======================= Attempts (live monitor / submissions) =======================

type Activity = { counts: Record<string, number>; score: number }
type AttemptRow = {
  id: string; status: "IN_PROGRESS" | "SUBMITTED" | "AUTO_SUBMITTED"; blocked: boolean; endReason: string | null; startedAt: string; submittedAt: string | null; deadline: string
  answered: number; total: number | null; resultStatus: string | null
  user: Student; activity: Activity; incident: { score: number; decision: string | null; reviewedAt: string | null } | null
}
type AttemptsData = { exam: { maxMarks: number; questions: number; phase: string }; threshold: number; attempts: AttemptRow[]; notStarted: Student[] }

const STATUS: Record<AttemptRow["status"], [string, string]> = {
  IN_PROGRESS: ["Writing", "accent"],
  SUBMITTED: ["Submitted", "success"],
  AUTO_SUBMITTED: ["Time ran out", "warning"],
}

export function ActivitySummary({ activity, threshold }: { activity: Activity; threshold: number }) {
  const parts = Object.entries(activity.counts).map(([t, n]) => `${t.replace(/_/g, " ").toLowerCase()} ×${n}`)
  if (!parts.length) return <span className="meta">No flags</span>
  const kind = activity.score >= threshold ? "danger" : "warning"
  return (
    <span className="stack-sm">
      <span><span className={`badge badge-${kind}`} title={`Incident opens at ${threshold} points`}>{activity.score} flag point{activity.score === 1 ? "" : "s"}{activity.score >= threshold ? " · over limit" : ""}</span></span>
      <span className="meta">{parts.join(", ")}</span>
    </span>
  )
}

function Attempts({ summary, onChange }: { summary: ExamSummary; onChange: () => void }) {
  const navigate = useNavigate()
  const { has } = useAuth()
  const toast = useToast()
  const { data, error, reload } = useLoad(() => api.get<AttemptsData>(`/review/exams/${summary.id}/attempts`), [summary.id])
  const approve = useAction()

  // Live view refreshes itself.
  useEffect(() => {
    if (summary.phase !== "LIVE") return
    const t = window.setInterval(() => { reload(); onChange() }, 10_000)
    return () => window.clearInterval(t)
  }, [summary.phase, reload, onChange])

  if (!data) return error ? <Alert>{error}</Alert> : <Loading />
  const max = data.exam.maxMarks
  const canApprove = has("ADMIN") && summary.phase === "MARKING"

  return (
    <div className="stack">
      {canApprove && (
        <div className="card row-between">
          <div className="stack-sm">
            <h2>Approve and publish results</h2>
            <span className="meta">{summary.toMark ? `${summary.toMark} descriptive answer(s) still need marks.` : "Everything is marked. Check the scores below, then approve."}</span>
          </div>
          <div className="row">
            {summary.toMark > 0 && <Link className="btn" to={`/grading/${summary.id}`}>Mark answers</Link>}
            <button className="btn btn-primary" disabled={approve.busy || summary.toMark > 0} onClick={async () => {
              const ok = await approve.run(() => api.post(`/results/exams/${summary.id}/approve`))
              if (ok) { toast("Results published to students.", "success"); onChange(); reload() }
            }}>Approve and publish</button>
          </div>
        </div>
      )}
      <Alert>{approve.error}</Alert>
      {summary.phase === "LIVE" && (
        <div className="row-between">
          <p className="meta">Refreshes every 10 seconds. Activity flags are a prompt to look closer, never an automatic penalty.</p>
          {has("ADMIN", "INVIGILATOR") && <Link className="btn btn-primary" to={`/exams/${summary.id}/proctor`}>Open live proctoring</Link>}
        </div>
      )}

      {data.attempts.length === 0 ? <Empty>No one has started yet.</Empty> : (
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>Student</th><th>Status</th><th>Progress</th><th className="num">Score</th><th>Activity</th><th /></tr></thead>
            <tbody>
              {data.attempts.map((a) => (
                <tr key={a.id} className="clickable" onClick={() => navigate(`/attempts/${a.id}`)}>
                  <td><Link to={`/attempts/${a.id}`} onClick={(e) => e.stopPropagation()}>{a.user.name}</Link><div className="meta">{a.user.batch ?? "No batch"}</div></td>
                  <td>
                    {a.blocked ? <span className="badge badge-danger">Paused</span> : <span className={`badge badge-${STATUS[a.status][1]}`}>{a.endReason === "PROCTOR" ? "Ended by proctor" : STATUS[a.status][0]}</span>}
                    {a.submittedAt && <div className="meta">{fmtDate(a.submittedAt)}</div>}
                  </td>
                  <td className="meta">{a.answered} / {data.exam.questions} answered</td>
                  <td className="num">{a.total === null ? "—" : <><strong>{score(a.total, max)}</strong><div className="meta">{pct(a.total, max)}%{a.resultStatus === "DRAFT" && " · draft"}</div></>}</td>
                  <td>
                    <ActivitySummary activity={a.activity} threshold={data.threshold} />
                    {a.incident && <div className="meta">{a.incident.reviewedAt ? `Reviewed: ${a.incident.decision?.replace(/_/g, " ").toLowerCase()}` : "Incident open"}</div>}
                  </td>
                  <td className="chev">›</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {data.notStarted.length > 0 && (
        <details>
          <summary className="meta clickable">{data.notStarted.length} enrolled student(s) haven't started</summary>
          <div className="list">{data.notStarted.map((s) => <div key={s.id} className="list-item"><span className="grow">{s.name}</span><span className="meta">{s.batch ?? "No batch"}</span></div>)}</div>
        </details>
      )}
    </div>
  )
}

// ======================= Report =======================

type Summary = { exam: { maxMarks: number }; summary: { candidates: number; average: number; highest: number; lowest: number; passRate: number } }

function Reports({ examId }: { examId: string }) {
  const [groupBy, setGroupBy] = useState<"question" | "topic">("question")
  const summary = useLoad(() => api.get<Summary>(`/reports/exams/${examId}`), [examId])
  const table = useLoad(() => api.get<{ rows: Record<string, string | number>[] }>(`/reports/exams/${examId}/questions?groupBy=${groupBy}`), [examId, groupBy])
  const s = summary.data?.summary
  const max = summary.data?.exam.maxMarks ?? 0
  const rows = table.data?.rows ?? []
  const cols = Object.keys(rows[0] ?? {})

  return (
    <div className="stack">
      <Alert>{summary.error || table.error}</Alert>
      {s && (
        <div className="grid-2">
          <div className="card card-tight stat"><span className="stat-value">{s.candidates}</span><span className="stat-label">Submissions</span></div>
          <div className="card card-tight stat"><span className="stat-value">{s.average} / {max}</span><span className="stat-label">Average ({pct(s.average, max)}%)</span></div>
          <div className="card card-tight stat"><span className="stat-value">{s.highest} – {s.lowest}</span><span className="stat-label">Highest – lowest</span></div>
          <div className="card card-tight stat"><span className="stat-value">{s.passRate}%</span><span className="stat-label">Scored 50% or more</span></div>
        </div>
      )}
      <div className="row-between">
        <div className="row">
          <button className={`btn btn-sm${groupBy === "question" ? " btn-primary" : ""}`} onClick={() => setGroupBy("question")}>By question</button>
          <button className={`btn btn-sm${groupBy === "topic" ? " btn-primary" : ""}`} onClick={() => setGroupBy("topic")}>By topic</button>
        </div>
        <div className="row">
          <a className="btn btn-sm" href={`/api/reports/exams/${examId}?format=csv`}>Download scores (CSV)</a>
          <a className="btn btn-sm" href={`/api/reports/exams/${examId}/questions?groupBy=${groupBy}&format=csv`}>Download this table (CSV)</a>
        </div>
      </div>
      {!rows.length ? <Empty>No submissions yet.</Empty> : (
        <div className="table-wrap">
          <table className="table">
            <thead><tr>{cols.map((c) => <th key={c} className={typeof rows[0][c] === "number" ? "num" : ""}>{c.replace(/_/g, " ")}</th>)}</tr></thead>
            <tbody>{rows.map((r, i) => <tr key={i}>{cols.map((c) => <td key={c} className={typeof r[c] === "number" ? "num" : ""}>{r[c]}</td>)}</tr>)}</tbody>
          </table>
        </div>
      )}
    </div>
  )
}
