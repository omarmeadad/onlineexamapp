import { useMemo, useRef, useState } from "react"
import { Link, useSearchParams } from "react-router-dom"
import { api } from "../api"
import { Alert, Badge, Field, PageHeader, useAction, useLoad } from "../ui"
import { Tags } from "./Questions"

type Row = { code: string; type: string; text: string; marks: number; topic: string; category: string; options: string[]; correct: number[]; tags: string[] }
export type Verdict = "DUPLICATE" | "LIKELY_DUPLICATE" | "SIMILAR"
type Match = { source: "bank" | "file"; code: string; id?: string; text: string; type: string; score: number; verdict: Verdict; reasons: string[] }
type Preview = {
  importId: string
  total: number
  valid: Row[]
  errors: { row: number; code?: string; messages: string[] }[]
  duplicates: Record<string, Match[]>
  flagged: number
  exam: { id: string; title: string } | null
}
type Decision = "IMPORT" | "SKIP" | "USE_EXISTING"

const LETTERS = "ABCDEF"
const TEMPLATE = `code,type,text,marks,topic,category,option_a,option_b,option_c,option_d,correct,model_answer,tags
NET-101,SINGLE,Which port does SSH use?,2,Networking,Fundamentals,21,22,23,25,B,,networking;protocols;easy
NET-102,MULTIPLE,Which are private IPv4 ranges?,3,Networking,Fundamentals,10.0.0.0/8,8.8.8.0/24,192.168.0.0/16,1.1.1.0/24,A;C,,networking;ip-addressing;medium
SEC-101,DESCRIPTIVE,Explain what a CSRF attack is.,5,Security,Web,,,,,,A forged cross-site request that rides on the victim's session.,security;web;hard
`

export const VERDICT_TEXT: Record<Verdict, string> = { DUPLICATE: "Duplicate", LIKELY_DUPLICATE: "Likely duplicate", SIMILAR: "Similar" }
export const VERDICT_KIND: Record<Verdict, string> = { DUPLICATE: "danger", LIKELY_DUPLICATE: "warning", SIMILAR: "accent" }
export const pct = (x: number) => `${Math.round(x * 100)}%`

/** The default decision the reviewer starts from: duplicates are skipped, everything else imported. */
function defaultDecision(m: Match | undefined, toExam: boolean): Decision {
  if (!m || m.verdict === "SIMILAR") return "IMPORT"
  if (m.verdict === "LIKELY_DUPLICATE") return "IMPORT"
  return toExam && m.source === "bank" ? "USE_EXISTING" : "SKIP"
}

export default function Import() {
  const [params] = useSearchParams()
  const fileRef = useRef<HTMLInputElement>(null)
  const [examId, setExamId] = useState(params.get("examId") ?? "")
  const [preview, setPreview] = useState<Preview | null>(null)
  const [decisions, setDecisions] = useState<Record<string, Decision>>({})
  const [done, setDone] = useState<{ imported: number; skipped: number; usedExisting: number; addedToExam: number; exam?: { id: string; title: string } | null } | null>(null)
  const upload = useAction()
  const confirm = useAction()
  const drafts = useLoad(() => api.get<{ exams: { id: string; title: string; status: string; mine?: boolean }[] }>("/exams"), [])
  const draftExams = (drafts.data?.exams ?? []).filter((e) => e.status === "DRAFT")

  const onUpload = async () => {
    const file = fileRef.current?.files?.[0]
    if (!file) return upload.setError("Choose a file first")
    setDone(null)
    const form = new FormData()
    form.append("file", file)
    if (examId) form.append("examId", examId)
    const r = await upload.run(() => api.post<Preview>("/questions/imports", form))
    if (r) {
      setPreview(r)
      setDecisions(Object.fromEntries(r.valid.map((row) => [row.code, defaultDecision(r.duplicates[row.code]?.[0], !!r.exam)])))
    }
  }

  const onConfirm = async () => {
    if (!preview) return
    const r = await confirm.run(() => api.post<{ imported: number; skipped: number; usedExisting: number; addedToExam: number }>(`/questions/imports/${preview.importId}/confirm`, { decisions }))
    if (r) {
      setDone({ ...r, exam: preview.exam })
      setPreview(null)
      if (fileRef.current) fileRef.current.value = ""
    }
  }

  const counts = useMemo(() => {
    const c = { IMPORT: 0, SKIP: 0, USE_EXISTING: 0 }
    Object.values(decisions).forEach((d) => c[d]++)
    return c
  }, [decisions])

  const templateHref = `data:text/csv;charset=utf-8,${encodeURIComponent(TEMPLATE)}`
  const targetTitle = draftExams.find((e) => e.id === examId)?.title

  return (
    <div className="stack">
      <Link className="meta" to={examId ? `/exams/${examId}` : "/questions"}>‹ {examId ? "Back to the exam" : "Question bank"}</Link>
      <PageHeader
        title="Upload question paper"
        subtitle="Upload a CSV, XLSX or JSON file (max 5 MB, 2000 rows). Every row is validated and checked by the AI duplicate detector. Nothing is saved until you confirm."
        actions={<a className="btn" href={templateHref} download="question-template.csv">Download CSV template</a>}
      />

      <div className="card stack">
        <div className="grid-2">
          <Field label="Question paper file">
            <input ref={fileRef} type="file" accept=".csv,.xlsx,.json" className="input" aria-label="Question paper file" />
          </Field>
          <Field label="Add the questions to" hint="Questions always go into the question bank. Pick a draft exam to also put them on its paper.">
            <select className="select" value={examId} onChange={(e) => setExamId(e.target.value)} aria-label="Target exam">
              <option value="">Question bank only</option>
              {draftExams.map((e) => <option key={e.id} value={e.id}>Exam paper: {e.title}</option>)}
            </select>
          </Field>
        </div>
        <div className="row">
          <button className="btn btn-primary" onClick={onUpload} disabled={upload.busy}>{upload.busy ? "Validating and running AI duplicate check…" : "Upload and check"}</button>
        </div>
        <p className="small muted">
          Columns: <code>code, type (SINGLE | MULTIPLE | DESCRIPTIVE), text, marks, topic, category, option_a … option_f, correct (e.g. B or A;C), model_answer, tags (e.g. deep-learning;cnn;medium)</code>.
          Rows without tags are tagged with their topic and category.
        </p>
        <Alert>{upload.error}</Alert>
        {done && (
          <Alert kind="success">
            Imported {done.imported} question(s){done.skipped ? `, skipped ${done.skipped} duplicate(s)` : ""}{done.usedExisting ? `, reused ${done.usedExisting} existing bank question(s)` : ""}.
            {done.exam ? <> {done.addedToExam} question(s) are now on the paper for <Link to={`/exams/${done.exam.id}`}>{done.exam.title}</Link>.</> : <> <Link to="/questions">Open the question bank</Link></>}
          </Alert>
        )}
      </div>

      {preview && (
        <div className="stack">
          <div className="grid-4">
            <div className="card card-tight stat"><span className="stat-value">{preview.total}</span><span className="stat-label">Rows in file</span></div>
            <div className="card card-tight stat"><span className="stat-value">{preview.valid.length}</span><span className="stat-label">Valid rows</span></div>
            <div className="card card-tight stat"><span className="stat-value">{preview.errors.length}</span><span className="stat-label">Rows with errors (skipped)</span></div>
            <div className={`card card-tight stat${preview.flagged ? " stat-danger" : ""}`}><span className="stat-value">{preview.flagged}</span><span className="stat-label">AI-flagged duplicates</span></div>
          </div>

          <div className="ai-banner" role="status">
            <strong>AI duplicate check</strong>
            <span>
              Each question was compared by meaning (all-MiniLM-L6-v2 sentence embeddings), options and correct answer against the question bank and the rest of this file.
              {" "}{Object.keys(preview.duplicates).length ? `${Object.keys(preview.duplicates).length} row(s) are highlighted below. Choose what to do with each one.` : "No duplicates were found."}
            </span>
          </div>

          {preview.errors.length > 0 && (
            <div className="stack-sm">
              <h2>Errors</h2>
              <div className="table-wrap">
                <table className="table">
                  <thead><tr><th className="num">Row</th><th>Code</th><th>Problem</th></tr></thead>
                  <tbody>
                    {preview.errors.map((e, i) => (
                      <tr key={i}><td className="num">{e.row}</td><td className="mono">{e.code || "—"}</td><td>{e.messages.join("; ")}</td></tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {preview.valid.length > 0 && (
            <div className="stack-sm">
              <h2>Preview {preview.exam && <span className="meta">· for {preview.exam.title}</span>}</h2>
              <div className="table-wrap">
                <table className="table">
                  <thead><tr><th>Code</th><th>Question</th><th>Options</th><th className="num">Marks</th><th>AI duplicate check</th></tr></thead>
                  <tbody>
                    {preview.valid.map((r) => {
                      const matches = preview.duplicates[r.code] ?? []
                      const top = matches[0]
                      return (
                        <tr key={r.code} className={top ? `dup-row dup-${top.verdict.toLowerCase()}` : undefined} data-testid={`row-${r.code}`}>
                          <td className="mono">{r.code}<div><Badge value={r.type} kind="accent" /></div></td>
                          <td>{r.text}<div className="small muted">{r.topic} · {r.category}</div><Tags tags={r.tags} /></td>
                          <td className="small">{r.options.map((o, i) => <div key={i}>{r.correct.includes(i) ? <strong>{LETTERS[i]}. {o} ✓</strong> : `${LETTERS[i]}. ${o}`}</div>)}</td>
                          <td className="num">{r.marks}</td>
                          <td className="dup-cell">
                            {!top ? <span className="badge badge-success">unique</span> : (
                              <div className="stack-sm">
                                {matches.map((m) => (
                                  <div key={`${m.source}-${m.code}`} className="dup-match">
                                    <div className="row">
                                      <span className={`badge badge-${VERDICT_KIND[m.verdict]}`}>{VERDICT_TEXT[m.verdict]} · {pct(m.score)}</span>
                                      <span className="small muted">{m.source === "bank" ? "in question bank" : "earlier in this file"}</span>
                                    </div>
                                    <div className="small"><span className="mono">{m.code}</span>: “{m.text}”</div>
                                    <div className="small muted">{m.reasons.join(" · ")}</div>
                                  </div>
                                ))}
                                <select className="select select-sm" aria-label={`Decision for ${r.code}`} value={decisions[r.code]} onChange={(e) => setDecisions({ ...decisions, [r.code]: e.target.value as Decision })}>
                                  <option value="IMPORT">Import anyway</option>
                                  <option value="SKIP">Skip this row</option>
                                  {preview.exam && matches.some((m) => m.source === "bank") && <option value="USE_EXISTING">Use the existing bank question</option>}
                                </select>
                              </div>
                            )}
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          <Alert>{confirm.error}</Alert>
          <div className="row">
            <button className="btn btn-primary" disabled={confirm.busy || preview.valid.length === 0 || counts.IMPORT + counts.USE_EXISTING === 0} onClick={onConfirm}>
              Import {counts.IMPORT} question(s){counts.USE_EXISTING ? `, reuse ${counts.USE_EXISTING}` : ""}{counts.SKIP ? `, skip ${counts.SKIP}` : ""}{preview.exam ? ` into ${targetTitle ?? preview.exam.title}` : ""}
            </button>
            <button className="btn" onClick={() => setPreview(null)}>Cancel</button>
          </div>
        </div>
      )}
    </div>
  )
}
