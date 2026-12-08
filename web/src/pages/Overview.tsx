import { Link } from "react-router-dom"
import { api, fmtDate, type Role } from "../api"
import { useAuth } from "../auth"
import { nextStep, NextStepPanel, PhaseBadge, relTime, type ExamSummary } from "../lifecycle"
import { Alert, Empty, Loading, PageHeader, useLoad } from "../ui"

type Data = { exams: ExamSummary[]; openIncidents: number }

/** Which exams each role should be nudged about. */
function relevant(e: ExamSummary, has: (...r: Role[]) => boolean) {
  if (has("ADMIN")) return e.phase !== "RESULTS"
  const r: boolean[] = []
  if (has("FACULTY")) r.push(e.phase === "DRAFT" || e.phase === "LIVE" || e.phase === "MARKING")
  if (has("EVALUATOR")) r.push(e.phase === "MARKING" && e.toMark > 0)
  if (has("INVIGILATOR")) r.push(e.phase === "LIVE")
  return r.some(Boolean)
}

export default function Overview() {
  const { user, has } = useAuth()
  const { data, error, loading } = useLoad(() => api.get<Data>("/overview"))

  if (loading && !data) return <Loading />
  const exams = data?.exams ?? []
  const todo = exams.filter((e) => relevant(e, has))
  const live = exams.filter((e) => e.phase === "LIVE")
  const upcoming = exams.filter((e) => e.phase === "SCHEDULED").sort((a, b) => a.startTime.localeCompare(b.startTime))

  return (
    <div className="stack">
      <PageHeader title={`Hello, ${user!.name.split(" ")[0]}`} subtitle="Here's what needs your attention." />
      <Alert>{error}</Alert>

      <div className="grid-2">
        <Stat value={live.length} label="Live now" />
        <Stat value={exams.filter((e) => e.phase === "MARKING").length} label="Waiting for marks or approval" />
        <Stat value={upcoming.length} label="Scheduled" />
        {has("ADMIN", "INVIGILATOR") && <Stat value={data?.openIncidents ?? 0} label="Incidents to review" to="/incidents" />}
      </div>

      <h2 className="section-title">To do</h2>
      {todo.length === 0 ? (
        <Empty>Nothing needs you right now.{has("FACULTY") && <> <Link to="/exams?new=1">Create an exam</Link>.</>}</Empty>
      ) : (
        <div className="stack-sm">
          {todo.map((e) => (
            <div key={e.id} className="stack-sm">
              <div className="row">
                <Link to={`/exams/${e.id}`} className="list-title">{e.title}</Link>
                <PhaseBadge phase={e.phase} />
              </div>
              <NextStepPanel step={nextStep(e, has)} />
            </div>
          ))}
        </div>
      )}

      {upcoming.length > 0 && (
        <>
          <h2 className="section-title">Coming up</h2>
          <div className="list">
            {upcoming.map((e) => (
              <Link key={e.id} to={`/exams/${e.id}`} className="list-item">
                <span className="grow list-title">{e.title}</span>
                <span className="meta">{fmtDate(e.startTime)} · opens {relTime(e.startTime)} · {e.enrolled} students</span>
                <span className="chev">›</span>
              </Link>
            ))}
          </div>
        </>
      )}
    </div>
  )
}

function Stat({ value, label, to }: { value: number; label: string; to?: string }) {
  const body = (
    <>
      <span className="stat-value">{value}</span>
      <span className="stat-label">{label}</span>
    </>
  )
  return to ? <Link to={to} className="card card-tight stat clickable list-item-plain">{body}</Link> : <div className="card card-tight stat">{body}</div>
}
