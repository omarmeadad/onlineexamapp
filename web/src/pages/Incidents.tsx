import { useState } from "react"
import { Link, useSearchParams } from "react-router-dom"
import { api, fmtDate } from "../api"
import { eventText, isGadget, type EventDetail } from "../events"
import { Alert, Badge, Empty, Field, Loading, PageHeader, useAction, useLoad } from "../ui"

type Incident = {
  attemptId: string; score: number; threshold: number; weights: Record<string, number>; counts: Record<string, number>
  decision: string | null; note: string | null; reviewedAt: string | null; createdAt: string
  attempt: { id: string; status: string; exam: { title: string }; user: { name: string; email: string } }
}

export default function Incidents() {
  const { data, error, loading, reload } = useLoad(() => api.get<{ incidents: Incident[] }>("/incidents"))
  const [params] = useSearchParams()
  const [open, setOpen] = useState<string | null>(params.get("open"))

  return (
    <div className="stack">
      <PageHeader
        title="Incidents"
        subtitle="Each flagged action adds points (phone, tablet or laptop seen by the AI camera check 5, tab switch 3, second login 5, copy/paste/fullscreen exit 2, right-click/refresh/reconnect 1). An incident opens when an attempt reaches 10 points. It's a prompt to look closer — results never change without your recorded decision."
      />
      <Alert>{error}</Alert>
      {loading && !data ? <Loading /> : !data?.incidents.length ? <Empty>No incidents.</Empty> : (
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>Student</th><th>Exam</th><th className="num">Flag points</th><th>Raised</th><th>Decision</th><th /></tr></thead>
            <tbody>
              {data.incidents.map((i) => (
                <tr key={i.attemptId}>
                  <td><Link to={`/attempts/${i.attemptId}`}>{i.attempt.user.name}</Link><div className="small muted">{i.attempt.user.email}</div></td>
                  <td>{i.attempt.exam.title}</td>
                  <td className="num"><strong>{i.score}</strong><div className="meta">limit {i.threshold}</div></td>
                  <td className="small">{fmtDate(i.createdAt)}</td>
                  <td>{i.decision ? <Badge value={i.decision} /> : <Badge value="OPEN" />}</td>
                  <td className="num"><button className="btn btn-sm" onClick={() => setOpen(i.attemptId)}>Review</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {open && <Review key={open} attemptId={open} onClose={() => setOpen(null)} onSaved={() => { setOpen(null); reload() }} />}
    </div>
  )
}

function Review({ attemptId, onClose, onSaved }: { attemptId: string; onClose: () => void; onSaved: () => void }) {
  const { data, error } = useLoad(() => api.get<{ incident: Incident; events: { id: string; type: string; occurredAt: string; detail?: EventDetail; hasSnapshot?: boolean }[] }>(`/incidents/${attemptId}`), [attemptId])
  const [decision, setDecision] = useState("NO_ACTION")
  const [note, setNote] = useState("")
  const save = useAction()

  if (!data) return error ? <Alert>{error}</Alert> : <Loading />
  const { incident, events } = data

  return (
    <div className="card stack">
      <div className="row-between">
        <h2>{incident.attempt.user.name} · {incident.attempt.exam.title}</h2>
        <div className="row">
          <Link className="btn btn-sm" to={`/attempts/${attemptId}`}>Open full attempt</Link>
          <button className="btn btn-ghost btn-sm" onClick={onClose}>Close</button>
        </div>
      </div>

      <div className="stack-sm">
        <h3>Score breakdown</h3>
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>Signal</th><th className="num">Count</th><th className="num">Weight</th><th className="num">Points</th></tr></thead>
            <tbody>
              {Object.entries(incident.counts).map(([type, n]) => (
                <tr key={type}><td>{type.replace(/_/g, " ").toLowerCase()}</td><td className="num">{n}</td><td className="num">{incident.weights[type]}</td><td className="num">{n * (incident.weights[type] ?? 0)}</td></tr>
              ))}
              <tr><td><strong>Total</strong></td><td /><td /><td className="num"><strong>{incident.score} points</strong> (incident opens at {incident.threshold})</td></tr>
            </tbody>
          </table>
        </div>
      </div>

      <div className="stack-sm">
        <h3>Event timeline</h3>
        <div className="table-wrap">
          <table className="table">
            <tbody>
              {events.map((e) => (
                <tr key={e.id}>
                  <td className="small">{new Date(e.occurredAt).toLocaleTimeString()}</td>
                  <td className={isGadget(e.type) ? "gadget-chip" : undefined}>
                    {eventText(e.type, e.detail)}
                    {e.hasSnapshot && <a href={`/api/snapshots/${e.id}`} target="_blank" rel="noreferrer"><img className="evidence-thumb" src={`/api/snapshots/${e.id}`} alt={`Camera at ${eventText(e.type, e.detail)}`} /></a>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {incident.reviewedAt ? (
        <Alert kind="success">Reviewed {fmtDate(incident.reviewedAt)}: <strong>{incident.decision?.replace(/_/g, " ").toLowerCase()}</strong>. {incident.note}</Alert>
      ) : (
        <div className="stack">
          <h3>Decision</h3>
          <Alert>{save.error}</Alert>
          <div className="grid-2">
            <Field label="Outcome">
              <select className="select" value={decision} onChange={(e) => setDecision(e.target.value)}>
                <option value="NO_ACTION">No action</option>
                <option value="WARNING">Warning</option>
                <option value="ESCALATED">Escalate for academic review</option>
              </select>
            </Field>
          </div>
          <Field label="Note" hint="Required. Explain what you checked and why."><textarea className="textarea" value={note} onChange={(e) => setNote(e.target.value)} /></Field>
          <div>
            <button className="btn btn-primary" disabled={save.busy || !note.trim()} onClick={async () => {
              const ok = await save.run(() => api.post(`/incidents/${attemptId}/decision`, { decision, note }))
              if (ok) onSaved()
            }}>Record decision</button>
          </div>
        </div>
      )}
    </div>
  )
}
