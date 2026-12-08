import { useState } from "react"
import { Link, useParams } from "react-router-dom"
import { api } from "../api"
import { pct, PhaseBadge, type ExamSummary } from "../lifecycle"
import { useToast } from "../toast"
import { Alert, Badge, Empty, Field, Loading, PageHeader, useAction, useLoad } from "../ui"

/** Queue: exams with descriptive answers, most work first. */
export default function Grading() {
  const { data, error, loading } = useLoad(() => api.get<{ exams: ExamSummary[] }>("/overview"))
  const exams = (data?.exams ?? [])
    .filter((e) => e.descriptiveQuestions > 0 && e.submitted > 0)
    .sort((a, b) => b.toMark - a.toMark)

  return (
    <div className="stack">
      <PageHeader title="Marking" subtitle="Descriptive answers waiting for marks. Objective questions are scored automatically." />
      <Alert>{error}</Alert>
      {loading && !data ? <Loading /> : exams.length === 0 ? <Empty>Nothing to mark yet. Exams appear here once students submit descriptive answers.</Empty> : (
        <div className="list">
          {exams.map((e) => {
            const total = e.toMark + e.marked
            return (
              <Link key={e.id} to={`/grading/${e.id}`} className="list-item">
                <div className="stack-sm grow">
                  <div className="row"><span className="list-title">{e.title}</span><PhaseBadge phase={e.phase} /></div>
                  <span className="meta">{e.toMark ? `${e.toMark} answer(s) left to mark` : "All marked"} · {e.marked} of {total} done</span>
                </div>
                <div className="progress" aria-label={`${pct(e.marked, total)}% marked`}><span style={{ width: `${pct(e.marked, total)}%` }} /></div>
                <span className="chev">›</span>
              </Link>
            )
          })}
        </div>
      )}
    </div>
  )
}

type GQuestion = { id: string; code: string; text: string; marks: string; modelAnswer: string | null }
type GAnswer = { attemptId: string; questionId: string; value: string; manualMark: string | null; comment: string | null }
type GradingData = { exam: { title: string; resultsApprovedAt: string | null }; questions: GQuestion[]; answers: GAnswer[] }

/** One exam: pick a question, mark every answer to it. Candidates are anonymous (attempt id only). */
export function GradeExam() {
  const { examId } = useParams()
  const { data, error, loading, reload } = useLoad(() => api.get<GradingData>(`/grading/exams/${examId}`), [examId])
  const [qid, setQid] = useState<string | null>(null)

  if (loading && !data) return <Loading />
  if (!data) return <Alert>{error}</Alert>
  const locked = !!data.exam.resultsApprovedAt
  const total = data.answers.length
  const done = data.answers.filter((a) => a.manualMark !== null).length
  const current = data.questions.find((q) => q.id === qid) ?? data.questions.find((q) => data.answers.some((a) => a.questionId === q.id && a.manualMark === null)) ?? data.questions[0]

  return (
    <div className="stack">
      <Link className="meta" to="/grading">‹ Marking</Link>
      <PageHeader
        title={data.exam.title}
        subtitle={locked ? "Results are published, so marks are read-only." : "Candidates are shown by attempt number only, so marking stays blind."}
        actions={<span className="meta">{done} of {total} marked</span>}
      />
      <div className="progress"><span style={{ width: `${pct(done, total)}%` }} /></div>
      {done === total && total > 0 && !locked && (
        <Alert kind="success">Everything is marked. An administrator can now approve and publish results from the exam page.</Alert>
      )}

      {data.questions.length === 0 ? <Empty>This exam has no descriptive questions.</Empty> : (
        <>
          <div className="tabs" role="tablist">
            {data.questions.map((q) => {
              const left = data.answers.filter((a) => a.questionId === q.id && a.manualMark === null).length
              return (
                <button key={q.id} role="tab" aria-selected={current?.id === q.id} className={`tab${current?.id === q.id ? " active" : ""}`} onClick={() => setQid(q.id)}>
                  {q.code} {left ? <span className="badge badge-warning">{left}</span> : <span className="badge badge-success">✓</span>}
                </button>
              )
            })}
          </div>
          {current && (
            <div className="stack">
              <div className="card stack-sm">
                <div className="row-between"><h2>{current.code}</h2><span className="badge">out of {Number(current.marks)}</span></div>
                <p className="question-text">{current.text}</p>
                {current.modelAnswer && <p className="meta"><strong>Model answer:</strong> {current.modelAnswer}</p>}
              </div>
              {data.answers.filter((a) => a.questionId === current.id)
                .sort((a, b) => Number(a.manualMark !== null) - Number(b.manualMark !== null))
                .map((a) => <AnswerCard key={a.attemptId} answer={a} max={Number(current.marks)} locked={locked} onSaved={reload} />)}
              {!data.answers.some((a) => a.questionId === current.id) && <Empty>No submitted answers for this question yet.</Empty>}
            </div>
          )}
        </>
      )}
    </div>
  )
}

function AnswerCard({ answer, max, locked, onSaved }: { answer: GAnswer; max: number; locked: boolean; onSaved: () => void }) {
  const [mark, setMark] = useState(answer.manualMark === null ? "" : String(Number(answer.manualMark)))
  const [comment, setComment] = useState(answer.comment ?? "")
  const { busy, error, run } = useAction()
  const toast = useToast()

  const save = async () => {
    const ok = await run(() => api.put(`/grading/attempts/${answer.attemptId}/answers/${answer.questionId}`, { mark: Number(mark), ...(comment ? { comment } : {}) }))
    if (ok) { toast("Mark saved", "success"); onSaved() }
  }

  return (
    <div className="card card-tight stack-sm">
      <div className="row-between">
        <span className="mono meta">Attempt #{answer.attemptId.slice(0, 6)}</span>
        {answer.manualMark !== null ? <Badge value={`${Number(answer.manualMark)} / ${max}`} kind="success" /> : <Badge value="to mark" kind="warning" />}
      </div>
      <p className="question-text">{answer.value || <span className="muted">(no answer)</span>}</p>
      <Alert>{error}</Alert>
      {!locked && (
        <div className="row">
          <Field label={`Mark (0–${max})`}>
            <input className="input" type="number" min={0} max={max} step="0.5" value={mark} onChange={(e) => setMark(e.target.value)} />
          </Field>
          <div className="grow">
            <Field label="Comment for the student (optional)">
              <input className="input" value={comment} onChange={(e) => setComment(e.target.value)} />
            </Field>
          </div>
          <button className="btn btn-primary" disabled={busy || mark === ""} onClick={save}>{answer.manualMark === null ? "Save mark" : "Update"}</button>
        </div>
      )}
    </div>
  )
}
