import { useState } from "react"
import { api, fmtDate } from "../api"
import { pct } from "../lifecycle"
import { Alert, Empty, Loading, PageHeader, useLoad } from "../ui"

type Result = {
  attemptId: string; exam: string; submittedAt: string; total: number; max: number
  questions: { code: string; text: string; type: string; max: number; mark: number; comment: string | null }[]
}

export default function MyResults() {
  const { data, error, loading } = useLoad(() => api.get<{ results: Result[] }>("/results/mine"))
  const [open, setOpen] = useState<string | null>(null)

  return (
    <div className="stack">
      <PageHeader title="My results" subtitle="Results appear here once your teachers have finished marking and published them." />
      <Alert>{error}</Alert>
      {loading && !data ? <Loading /> : !data?.results.length ? <Empty>No results published yet.</Empty> : (
        <div className="list">
          {data.results.map((r) => (
            <div key={r.attemptId}>
              <button className="list-item clickable btn-reset" onClick={() => setOpen(open === r.attemptId ? null : r.attemptId)} aria-expanded={open === r.attemptId}>
                <div className="stack-sm grow">
                  <span className="list-title">{r.exam}</span>
                  <span className="meta">Submitted {fmtDate(r.submittedAt)}</span>
                </div>
                <div className="stat">
                  <span className="stat-value">{r.total} / {r.max}</span>
                  <span className="stat-label">{pct(r.total, r.max)}%</span>
                </div>
                <span className="chev">{open === r.attemptId ? "▾" : "›"}</span>
              </button>
              {open === r.attemptId && (
                <div className="table-wrap flush">
                  <table className="table">
                    <thead><tr><th>#</th><th>Question</th><th className="num">Mark</th><th>Feedback</th></tr></thead>
                    <tbody>
                      {r.questions.map((q, i) => (
                        <tr key={q.code}>
                          <td>{i + 1}</td>
                          <td>{q.text}</td>
                          <td className="num">{q.mark} / {q.max}</td>
                          <td className="meta">{q.comment ?? "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
