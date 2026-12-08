import { Link, useSearchParams } from "react-router-dom"
import { api, fmtDate } from "../api"
import { GADGET_ICON, type Gadget } from "../proctor/gadgets"
import { Alert, Badge, Empty, Field, Loading, PageHeader, useLoad } from "../ui"

type Item = {
  id: string
  occurredAt: string
  device: Gadget
  deviceLabel: string
  modelLabel: string | null
  confidence: number | null
  hasSnapshot: boolean
  attempt: {
    id: string
    status: string
    exam: { id: string; title: string }
    user: { name: string; email: string; batch: string | null }
    incident: { decision: string | null; reviewedAt: string | null } | null
  }
}
type Data = { items: Item[]; byDevice: Record<Gadget, number>; labels: Record<Gadget, string>; exams: { id: string; title: string }[] }

/**
 * Gadget evidence log: every phone, tablet, laptop or second screen the AI detector saw
 * on a student's camera, with the annotated camera frame captured at that moment.
 */
export default function Evidence() {
  const [params, setParams] = useSearchParams()
  const examId = params.get("examId") ?? ""
  const device = (params.get("device") ?? "") as Gadget | ""
  const qs = new URLSearchParams({ ...(examId ? { examId } : {}), ...(device ? { device } : {}) }).toString()
  const { data, error, loading } = useLoad(() => api.get<Data>(`/evidence${qs ? `?${qs}` : ""}`), [qs])
  const set = (k: string, v: string) => {
    const next = new URLSearchParams(params)
    if (v) next.set(k, v)
    else next.delete(k)
    setParams(next, { replace: true })
  }

  return (
    <div className="stack">
      <PageHeader
        title="Gadget evidence"
        subtitle="Mobile phones, tablets, laptops and second screens seen on students' cameras by the AI detector (YOLOv8n, running on the student's device). Each sighting keeps the camera frame with the device boxed. Evidence is advisory: decide on the incident before taking any action."
      />
      <Alert>{error}</Alert>
      {data && (
        <div className="grid-4">
          {(Object.keys(data.labels) as Gadget[]).map((g) => (
            <button key={g} className={`card card-tight stat btn-reset clickable${device === g ? " stat-danger" : ""}`} onClick={() => set("device", device === g ? "" : g)} aria-pressed={device === g}>
              <span className="stat-value">{GADGET_ICON[g]} {data.byDevice[g] ?? 0}</span>
              <span className="stat-label">{data.labels[g]}</span>
            </button>
          ))}
        </div>
      )}
      <div className="grid-2">
        <Field label="Exam">
          <select className="select" value={examId} onChange={(e) => set("examId", e.target.value)} aria-label="Filter by exam">
            <option value="">All exams</option>
            {data?.exams.map((e) => <option key={e.id} value={e.id}>{e.title}</option>)}
          </select>
        </Field>
        <Field label="Device">
          <select className="select" value={device} onChange={(e) => set("device", e.target.value)} aria-label="Filter by device">
            <option value="">All devices</option>
            {data && (Object.keys(data.labels) as Gadget[]).map((g) => <option key={g} value={g}>{data.labels[g]}</option>)}
          </select>
        </Field>
      </div>

      {loading && !data ? <Loading /> : !data?.items.length ? <Empty>No gadgets have been detected{examId || device ? " for this filter" : " yet"}.</Empty> : (
        <div className="evidence-grid" aria-label="Gadget sightings">
          {data.items.map((i) => (
            <div key={i.id} className="card evidence-card" data-testid="evidence-card">
              {i.hasSnapshot
                ? <a href={`/api/snapshots/${i.id}`} target="_blank" rel="noreferrer"><img src={`/api/snapshots/${i.id}`} alt={`${i.deviceLabel} seen on ${i.attempt.user.name}'s camera`} /></a>
                : <div className="empty">No photo</div>}
              <div className="evidence-body">
                <div className="row-between">
                  <strong>{GADGET_ICON[i.device]} {i.deviceLabel}</strong>
                  {i.confidence !== null && <span className="badge badge-danger">{Math.round(i.confidence * 100)}% sure</span>}
                </div>
                <span>{i.attempt.user.name} <span className="meta">· {i.attempt.user.batch ?? "No batch"}</span></span>
                <span className="meta">{i.attempt.exam.title}</span>
                <span className="meta mono">{fmtDate(i.occurredAt)}</span>
                <div className="row">
                  {i.attempt.incident ? <Badge value={i.attempt.incident.decision ?? "OPEN"} /> : <span className="meta small">below incident threshold</span>}
                  <Link className="btn btn-sm" to={`/attempts/${i.attempt.id}`}>Open attempt</Link>
                  {i.attempt.incident && !i.attempt.incident.reviewedAt && <Link className="btn btn-sm btn-primary" to={`/incidents?open=${i.attempt.id}`}>Review</Link>}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
