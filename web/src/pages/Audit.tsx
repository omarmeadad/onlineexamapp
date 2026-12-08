import { Fragment, useState } from "react"
import { api, fmtDate } from "../api"
import { Alert, Empty, Field, Loading, PageHeader, useLoad } from "../ui"

type Row = { id: string; actor: string | null; action: string; entity: string; entityId: string | null; before: unknown; after: unknown; at: string }

export default function Audit() {
  const [entity, setEntity] = useState("")
  const [action, setAction] = useState("")
  const [open, setOpen] = useState<string | null>(null)
  const params = new URLSearchParams({ ...(entity && { entity }), ...(action && { action }) }).toString()
  const { data, error, loading } = useLoad(() => api.get<{ rows: Row[] }>(`/audit?${params}`), [params])

  return (
    <div className="stack">
      <PageHeader title="Audit log" subtitle="Append-only record of every change. The application cannot edit or delete these rows." />
      <div className="card card-tight grid-2">
        <Field label="Entity">
          <select className="select" value={entity} onChange={(e) => setEntity(e.target.value)}>
            <option value="">All</option>
            {["User", "Question", "ImportBatch", "Exam", "Enrolment", "Attempt", "Answer", "Result", "Incident", "Route"].map((x) => <option key={x}>{x}</option>)}
          </select>
        </Field>
        <Field label="Action">
          <select className="select" value={action} onChange={(e) => setAction(e.target.value)}>
            <option value="">All</option>
            {["create", "update", "delete", "createMany", "updateMany", "login", "login_failed", "account_locked", "access_denied", "import_confirm", "set_questions", "submit", "auto_submit", "evaluate", "approve_results"].map((x) => <option key={x}>{x}</option>)}
          </select>
        </Field>
      </div>
      <Alert>{error}</Alert>
      {loading && !data ? <Loading /> : !data?.rows.length ? <Empty>No entries.</Empty> : (
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>Time</th><th>Actor</th><th>Action</th><th>Entity</th><th /></tr></thead>
            <tbody>
              {data.rows.map((r) => (
                <Fragment key={r.id}>
                  <tr>
                    <td className="small">{fmtDate(r.at)}</td>
                    <td className="small">{r.actor ?? "system"}</td>
                    <td><code>{r.action}</code></td>
                    <td className="small">{r.entity} <span className="muted mono">{r.entityId?.slice(0, 36)}</span></td>
                    <td className="num">{(r.before || r.after) ? <button className="btn btn-sm btn-ghost" onClick={() => setOpen(open === r.id ? null : r.id)}>{open === r.id ? "Hide" : "Details"}</button> : null}</td>
                  </tr>
                  {open === r.id && (
                    <tr>
                      <td colSpan={5}>
                        <div className="grid-2">
                          <div><div className="small muted">Before</div><pre className="mono">{JSON.stringify(r.before, null, 2) ?? "—"}</pre></div>
                          <div><div className="small muted">After</div><pre className="mono">{JSON.stringify(r.after, null, 2) ?? "—"}</pre></div>
                        </div>
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
