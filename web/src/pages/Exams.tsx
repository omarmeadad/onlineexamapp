import { useState, type FormEvent } from "react"
import { Link, useNavigate, useSearchParams } from "react-router-dom"
import { api, fmtDate } from "../api"
import { useAuth } from "../auth"
import { nextStep, PHASES, PhaseBadge, type ExamSummary, type Phase } from "../lifecycle"
import { Alert, Empty, Field, Loading, PageHeader, useAction, useLoad } from "../ui"

export default function Exams() {
  const { has } = useAuth()
  const [params, setParams] = useSearchParams()
  const { data, error, loading } = useLoad(() => api.get<{ exams: ExamSummary[] }>("/exams"))
  const [filter, setFilter] = useState<Phase | "ALL">("ALL")
  const creating = params.get("new") === "1"

  const exams = data?.exams ?? []
  const shown = filter === "ALL" ? exams : exams.filter((e) => e.phase === filter)

  return (
    <div className="stack">
      <PageHeader
        title="Exams"
        subtitle="Every exam moves through Draft → Scheduled → Live → Marking → Results out."
        actions={has("FACULTY") && !creating && <button className="btn btn-primary" onClick={() => setParams({ new: "1" })}>New exam</button>}
      />
      {creating && <NewExam onCancel={() => setParams({})} />}

      <div className="tabs" role="tablist">
        {[{ key: "ALL" as const, label: "All" }, ...PHASES].map((p) => {
          const n = p.key === "ALL" ? exams.length : exams.filter((e) => e.phase === p.key).length
          return (
            <button key={p.key} role="tab" aria-selected={filter === p.key} className={`tab${filter === p.key ? " active" : ""}`} onClick={() => setFilter(p.key)}>
              {p.label} <span className="muted">{n}</span>
            </button>
          )
        })}
      </div>

      <Alert>{error}</Alert>
      {loading && !data ? <Loading /> : shown.length === 0 ? <Empty>No exams here.</Empty> : (
        <div className="list">
          {shown.map((e) => {
            const step = nextStep(e, has)
            return (
              <Link key={e.id} to={`/exams/${e.id}`} className="list-item">
                <div className="stack-sm grow">
                  <div className="row"><span className="list-title">{e.title}</span><PhaseBadge phase={e.phase} /></div>
                  <span className="meta">{fmtDate(e.startTime)} – {fmtDate(e.endTime)} · {e.durationMin} min · {e.questions} questions ({e.maxMarks} marks) · {e.enrolled} students</span>
                </div>
                <span className="meta">{step.title}</span>
                <span className="chev">›</span>
              </Link>
            )
          })}
        </div>
      )}
    </div>
  )
}

function NewExam({ onCancel }: { onCancel: () => void }) {
  const navigate = useNavigate()
  const [form, setForm] = useState({ title: "", startTime: "", endTime: "", durationMin: 60 })
  const { busy, error, run } = useAction()

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    const r = await run(() =>
      api.post<{ exam: { id: string } }>("/exams", {
        ...form,
        startTime: new Date(form.startTime).toISOString(),
        endTime: new Date(form.endTime).toISOString(),
      }),
    )
    if (r) navigate(`/exams/${r.exam.id}`)
  }

  return (
    <form className="card stack" onSubmit={submit}>
      <div className="stack-sm">
        <h2>New exam · step 1 of 4: details</h2>
        <p className="small muted">Next you'll pick questions, choose students, and publish.</p>
      </div>
      <Alert>{error}</Alert>
      <Field label="Title"><input className="input" required value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="e.g. Web Security Midterm" /></Field>
      <div className="grid-2">
        <Field label="Opens" hint="Students can start from this time"><input className="input" type="datetime-local" required value={form.startTime} onChange={(e) => setForm({ ...form, startTime: e.target.value })} /></Field>
        <Field label="Closes" hint="No one can write after this"><input className="input" type="datetime-local" required value={form.endTime} onChange={(e) => setForm({ ...form, endTime: e.target.value })} /></Field>
        <Field label="Time per student (minutes)" hint="Starts when the student clicks Start; never runs past Closes"><input className="input" type="number" min={1} max={600} required value={form.durationMin} onChange={(e) => setForm({ ...form, durationMin: Number(e.target.value) })} /></Field>
      </div>
      <div className="row">
        <button className="btn btn-primary" disabled={busy}>Create and continue</button>
        <button type="button" className="btn" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  )
}
