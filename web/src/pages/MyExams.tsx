import { Link } from "react-router-dom"
import { api, fmtDate } from "../api"
import { relTime } from "../lifecycle"
import { Alert, Empty, Loading, PageHeader, useLoad } from "../ui"

export type StudentExam = {
  id: string; title: string; startTime: string; endTime: string; durationMin: number; resultsApprovedAt: string | null
  maxMarks: number; _count: { questions: number }; attempt: { id: string; status: string } | null
}

export function useMyExams() {
  return useLoad(() => api.get<{ exams: StudentExam[]; serverTime: string }>("/student/exams"))
}

export function enterFullscreen() {
  if (document.fullscreenEnabled && !document.fullscreenElement) document.documentElement.requestFullscreen().catch(() => {})
}

export default function MyExams() {
  const { data, error, loading } = useMyExams()
  if (loading && !data) return <Loading />

  const now = data ? new Date(data.serverTime).getTime() : Date.now()
  const exams = data?.exams ?? []
  const writing = exams.filter((e) => e.attempt?.status === "IN_PROGRESS")
  const available = exams.filter((e) => !e.attempt && now >= +new Date(e.startTime) && now < +new Date(e.endTime))
  const upcoming = exams.filter((e) => !e.attempt && now < +new Date(e.startTime))
  const done = exams.filter((e) => (e.attempt && e.attempt.status !== "IN_PROGRESS") || (!e.attempt && now >= +new Date(e.endTime)))

  return (
    <div className="stack">
      <PageHeader title="My exams" />
      <Alert>{error}</Alert>
      {exams.length === 0 && <Empty>You're not enrolled in any exams yet.</Empty>}

      {writing.length > 0 && (
        <Section title="In progress">
          {writing.map((e) => (
            <Row key={e.id} exam={e} meta="Your timer is running. Resume to turn your camera, microphone and screen sharing back on.">
              <Link className="btn btn-primary" to={`/my-exams/${e.id}/start`}>Resume</Link>
            </Row>
          ))}
        </Section>
      )}

      {available.length > 0 && (
        <Section title="Available now">
          {available.map((e) => (
            <Row key={e.id} exam={e} meta={`${e._count.questions} questions · ${e.maxMarks} marks · ${e.durationMin} min · closes ${relTime(e.endTime)}`}>
              <Link className="btn btn-primary" to={`/my-exams/${e.id}/start`}>Start</Link>
            </Row>
          ))}
        </Section>
      )}

      {upcoming.length > 0 && (
        <Section title="Upcoming">
          {upcoming.map((e) => (
            <Row key={e.id} exam={e} meta={`Opens ${fmtDate(e.startTime)} (${relTime(e.startTime)}) · ${e.durationMin} min`} />
          ))}
        </Section>
      )}

      {done.length > 0 && (
        <Section title="Completed">
          {done.map((e) => (
            <Row key={e.id} exam={e} meta={!e.attempt ? "Missed — the window closed before you started" : e.resultsApprovedAt ? "Result available" : "Submitted · result not published yet"}>
              {e.attempt && e.resultsApprovedAt && <Link className="btn btn-sm" to="/my-results">View result</Link>}
            </Row>
          ))}
        </Section>
      )}
    </div>
  )
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <>
      <h2 className="section-title">{title}</h2>
      <div className="list">{children}</div>
    </>
  )
}

function Row({ exam, meta, children }: { exam: StudentExam; meta: string; children?: React.ReactNode }) {
  return (
    <div className="list-item">
      <div className="stack-sm grow">
        <span className="list-title">{exam.title}</span>
        <span className="meta">{meta}</span>
      </div>
      {children}
    </div>
  )
}
