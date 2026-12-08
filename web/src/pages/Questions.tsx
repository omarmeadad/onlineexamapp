import { useState } from "react"
import { Link } from "react-router-dom"
import { api } from "../api"
import { Alert, Badge, Empty, Field, Loading, PageHeader, useAction, useLoad } from "../ui"
import { DuplicateScan } from "../duplicates"

export type Option = { id: string; text: string; isCorrect: boolean }
export type Question = {
  id: string; code: string; type: "SINGLE" | "MULTIPLE" | "DESCRIPTIVE"; text: string; marks: string | number
  topic: string; category: string; modelAnswer: string | null; tags: string[]; version: number; locked: boolean; options: Option[]
}
type Res = { questions: Question[]; topics: string[]; categories: string[]; tags: { tag: string; count: number }[] }

export function useQuestionSearch() {
  const [filters, setFilters] = useState({ q: "", topic: "", category: "", type: "", tags: [] as string[] })
  const params = new URLSearchParams(
    Object.entries({ ...filters, tags: filters.tags.join(",") }).filter(([, v]) => v),
  ).toString()
  const load = useLoad(() => api.get<Res>(`/questions?${params}`), [params])
  return { filters, setFilters, ...load }
}

export function QuestionFilters({ filters, setFilters, data }: ReturnType<typeof useQuestionSearch>) {
  const toggleTag = (t: string) =>
    setFilters({ ...filters, tags: filters.tags.includes(t) ? filters.tags.filter((x) => x !== t) : [...filters.tags, t] })
  return (
    <div className="card card-tight stack-sm">
    <div className="stack-sm">
      <div className="row-between">
        <span className="field-label">Tags {filters.tags.length > 1 && <span className="meta">(questions with all selected tags)</span>}</span>
        {filters.tags.length > 0 && <button className="btn btn-ghost btn-sm" onClick={() => setFilters({ ...filters, tags: [] })}>Clear tags</button>}
      </div>
      <div className="chips" role="group" aria-label="Filter by tag">
        {data?.tags.map(({ tag, count }) => (
          <button key={tag} className={`chip${filters.tags.includes(tag) ? " chip-on" : ""}`} aria-pressed={filters.tags.includes(tag)} onClick={() => toggleTag(tag)}>
            {tag} <span className="chip-count">{count}</span>
          </button>
        ))}
      </div>
    </div>
    <div className="grid-2">
      <Field label="Search"><input className="input" placeholder="Code or text" value={filters.q} onChange={(e) => setFilters({ ...filters, q: e.target.value })} /></Field>
      <Field label="Topic">
        <select className="select" value={filters.topic} onChange={(e) => setFilters({ ...filters, topic: e.target.value })}>
          <option value="">All topics</option>
          {data?.topics.map((t) => <option key={t}>{t}</option>)}
        </select>
      </Field>
      <Field label="Category">
        <select className="select" value={filters.category} onChange={(e) => setFilters({ ...filters, category: e.target.value })}>
          <option value="">All categories</option>
          {data?.categories.map((t) => <option key={t}>{t}</option>)}
        </select>
      </Field>
      <Field label="Type">
        <select className="select" value={filters.type} onChange={(e) => setFilters({ ...filters, type: e.target.value })}>
          <option value="">All types</option>
          <option value="SINGLE">Single choice</option>
          <option value="MULTIPLE">Multiple choice</option>
          <option value="DESCRIPTIVE">Descriptive</option>
        </select>
      </Field>
    </div>
    </div>
  )
}

export function Tags({ tags }: { tags: string[] }) {
  return <span className="chips">{tags.map((t) => <span key={t} className="chip chip-static">{t}</span>)}</span>
}

export default function Questions() {
  const search = useQuestionSearch()
  const [editing, setEditing] = useState<Question | null>(null)
  const { data, error, loading, reload } = search

  return (
    <div className="stack">
      <PageHeader
        title={`Question bank${data ? ` · ${data.questions.length}` : ""}`}
        subtitle="Questions used in a published exam are locked. Editing one creates a new version, so published exams never change."
        actions={<Link className="btn btn-primary" to="/questions/import">Upload question paper</Link>}
      />
      <div className="card card-tight stack-sm">
        <strong>AI duplicate check</strong>
        <span className="small muted">Compares every question in the bank by meaning, options and correct answer, and lists pairs that look like the same question.</span>
        <DuplicateScan url="/questions/duplicates" label="Find duplicates in the bank" scope="the bank" />
      </div>
      <QuestionFilters {...search} />
      {editing && <EditQuestion key={editing.id} question={editing} onDone={() => { setEditing(null); reload() }} />}
      <Alert>{error}</Alert>
      {loading && !data ? <Loading /> : !data?.questions.length ? <Empty>No questions match. Import a file to add some.</Empty> : (
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>Code</th><th>Question</th><th>Type</th><th>Tags</th><th className="num">Marks</th><th className="num">Ver.</th><th /></tr></thead>
            <tbody>
              {data.questions.map((q) => (
                <tr key={q.id}>
                  <td className="mono">{q.code}</td>
                  <td>{q.text.length > 90 ? q.text.slice(0, 90) + "…" : q.text}</td>
                  <td><Badge value={q.type} kind="accent" /></td>
                  <td><Tags tags={q.tags} /></td>
                  <td className="num">{Number(q.marks)}</td>
                  <td className="num">{q.version}{q.locked && <div><Badge value="locked" /></div>}</td>
                  <td className="num"><button className="btn btn-sm" onClick={() => setEditing(q)}>Edit</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}

function EditQuestion({ question, onDone }: { question: Question; onDone: () => void }) {
  const [form, setForm] = useState({
    text: question.text, marks: Number(question.marks), topic: question.topic, category: question.category,
    modelAnswer: question.modelAnswer ?? "", options: question.options.map((o) => ({ text: o.text, isCorrect: o.isCorrect })),
    tags: question.tags.join(", "),
  })
  const { busy, error, run } = useAction()
  const [notice, setNotice] = useState("")

  const save = async () => {
    const body: Record<string, unknown> = {
      text: form.text, marks: form.marks, topic: form.topic, category: form.category,
      tags: form.tags.split(",").map((t) => t.trim()).filter(Boolean),
    }
    if (question.type === "DESCRIPTIVE") body.modelAnswer = form.modelAnswer || null
    else body.options = form.options
    const r = await run(() => api.patch<{ copied: boolean; question: Question }>(`/questions/${question.id}`, body))
    if (r?.copied) setNotice(`This question is locked, so a new question ${r.question.code} was created.`)
    else if (r) onDone()
  }

  const setOption = (i: number, patch: Partial<{ text: string; isCorrect: boolean }>) =>
    setForm({
      ...form,
      options: form.options.map((o, j) => {
        if (j === i) return { ...o, ...patch }
        // Single choice: selecting one correct option clears the others.
        if (patch.isCorrect && question.type === "SINGLE") return { ...o, isCorrect: false }
        return o
      }),
    })

  return (
    <div className="card stack">
      <div className="row-between">
        <h2>Edit {question.code} <span className="muted small">v{question.version}</span></h2>
        <button className="btn btn-ghost btn-sm" onClick={onDone}>Close</button>
      </div>
      <Alert>{error}</Alert>
      <Alert kind="success">{notice}</Alert>
      <Field label="Question text"><textarea className="textarea" value={form.text} onChange={(e) => setForm({ ...form, text: e.target.value })} /></Field>
      <div className="grid-2">
        <Field label="Marks"><input className="input" type="number" min="0.5" step="0.5" value={form.marks} onChange={(e) => setForm({ ...form, marks: Number(e.target.value) })} /></Field>
        <Field label="Topic"><input className="input" value={form.topic} onChange={(e) => setForm({ ...form, topic: e.target.value })} /></Field>
        <Field label="Category"><input className="input" value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })} /></Field>
      </div>
      <Field label="Tags" hint="Comma-separated, e.g. deep-learning, cnn, medium. Spaces become hyphens.">
        <input className="input" value={form.tags} onChange={(e) => setForm({ ...form, tags: e.target.value })} />
      </Field>
      {question.type === "DESCRIPTIVE" ? (
        <Field label="Model answer (shown to evaluators)"><textarea className="textarea" value={form.modelAnswer} onChange={(e) => setForm({ ...form, modelAnswer: e.target.value })} /></Field>
      ) : (
        <div className="stack-sm">
          <span className="field-label">Options (tick the correct {question.type === "SINGLE" ? "one" : "ones"})</span>
          {form.options.map((o, i) => (
            <div key={i} className="row">
              <input type={question.type === "SINGLE" ? "radio" : "checkbox"} name="correct" checked={o.isCorrect} onChange={(e) => setOption(i, { isCorrect: e.target.checked })} aria-label={`Option ${i + 1} correct`} />
              <input className="input" value={o.text} onChange={(e) => setOption(i, { text: e.target.value })} />
            </div>
          ))}
        </div>
      )}
      <div className="row">
        <button className="btn btn-primary" disabled={busy || !!notice} onClick={save}>Save</button>
        {notice && <button className="btn" onClick={onDone}>Done</button>}
      </div>
    </div>
  )
}
