import { Link } from "react-router-dom"
import type { Role } from "./api"

export type Phase = "DRAFT" | "SCHEDULED" | "LIVE" | "MARKING" | "RESULTS"

export type ExamSummary = {
  id: string; title: string; status: "DRAFT" | "PUBLISHED"; phase: Phase
  startTime: string; endTime: string; durationMin: number; resultsApprovedAt: string | null
  questions: number; descriptiveQuestions: number; maxMarks: number
  enrolled: number; started: number; inProgress: number; submitted: number
  toMark: number; marked: number; openIncidents: number; incidents: number
}

export const PHASES: { key: Phase; label: string; hint: string }[] = [
  { key: "DRAFT", label: "Draft", hint: "Being set up. Students can't see it." },
  { key: "SCHEDULED", label: "Scheduled", hint: "Published. Opens at the start time." },
  { key: "LIVE", label: "Live", hint: "Students can start and write." },
  { key: "MARKING", label: "Marking", hint: "Window closed. Mark answers, then approve." },
  { key: "RESULTS", label: "Results out", hint: "Students can see their scores." },
]

const BADGE: Record<Phase, string> = { DRAFT: "", SCHEDULED: "badge-accent", LIVE: "badge-success", MARKING: "badge-warning", RESULTS: "badge-success" }

export function PhaseBadge({ phase }: { phase: Phase }) {
  const p = PHASES.find((x) => x.key === phase)!
  return <span className={`badge ${BADGE[phase]}`}>{phase === "LIVE" && <span className="live-dot" aria-hidden />}{p.label}</span>
}

export function Stepper({ phase }: { phase: Phase }) {
  const current = PHASES.findIndex((p) => p.key === phase)
  return (
    <ol className="stepper" aria-label="Exam progress">
      {PHASES.map((p, i) => (
        <li key={p.key} className={`step${i < current ? " done" : ""}${i === current ? " current" : ""}`} aria-current={i === current ? "step" : undefined}>
          <span className="step-dot">{i < current ? "✓" : i + 1}</span>
          <span className="step-label">{p.label}</span>
        </li>
      ))}
    </ol>
  )
}

export const pct = (n: number, d: number) => (d ? Math.round((n / d) * 100) : 0)
export const score = (total: number | null | undefined, max: number) => (total === null || total === undefined ? "—" : `${total} / ${max}`)

export function relTime(iso: string) {
  const diff = new Date(iso).getTime() - Date.now()
  const abs = Math.abs(diff)
  const unit = abs < 3600_000 ? [60_000, "minute"] : abs < 86_400_000 ? [3600_000, "hour"] : [86_400_000, "day"]
  const n = Math.round(abs / (unit[0] as number))
  const label = `${n} ${unit[1]}${n === 1 ? "" : "s"}`
  return diff > 0 ? `in ${label}` : `${label} ago`
}

export type NextStep = { title: string; body: string; action?: { label: string; to?: string; tab?: string }; tone: "accent" | "success" | "warning" | "neutral" }

/** The single sentence that tells a staff member what to do with this exam now. */
export function nextStep(e: ExamSummary, has: (...r: Role[]) => boolean): NextStep {
  const missing = [e.questions === 0 && "questions", e.enrolled === 0 && "students"].filter(Boolean)
  switch (e.phase) {
    case "DRAFT":
      return missing.length
        ? { tone: "accent", title: "Finish setting up", body: `Add ${missing.join(" and ")}, then publish.`, action: has("FACULTY", "ADMIN") ? { label: "Continue setup", tab: "setup", to: `/exams/${e.id}` } : undefined }
        : { tone: "accent", title: "Ready to publish", body: "Questions and students are in place. Publishing locks the questions.", action: has("FACULTY") ? { label: "Review and publish", tab: "setup", to: `/exams/${e.id}` } : undefined }
    case "SCHEDULED":
      return { tone: "neutral", title: `Opens ${relTime(e.startTime)}`, body: `${e.enrolled} student(s) enrolled. Nothing to do until it opens.`, action: has("ADMIN") ? { label: "Manage students", tab: "setup", to: `/exams/${e.id}` } : undefined }
    case "LIVE":
      return {
        tone: e.openIncidents ? "warning" : "success",
        title: `Live — closes ${relTime(e.endTime)}`,
        body: `${e.inProgress} writing · ${e.submitted} submitted · ${e.enrolled - e.started} not started${e.openIncidents ? ` · ${e.openIncidents} incident(s) to review` : ""}`,
        action: has("ADMIN", "INVIGILATOR") ? { label: "Open live proctoring", to: `/exams/${e.id}/proctor` } : { label: "Monitor", tab: "attempts", to: `/exams/${e.id}` },
      }
    case "MARKING":
      if (e.toMark > 0)
        return { tone: "warning", title: `${e.toMark} answer(s) to mark`, body: "Descriptive answers need marks before results can be approved.", action: has("EVALUATOR", "ADMIN") ? { label: "Mark answers", to: `/grading/${e.id}` } : undefined }
      return { tone: "warning", title: "Ready to approve", body: `All answers are marked for ${e.submitted} submission(s). Approve to publish results to students.`, action: has("ADMIN") ? { label: "Review and approve", tab: "attempts", to: `/exams/${e.id}` } : undefined }
    case "RESULTS":
      return { tone: "success", title: "Results published", body: `Students can see their scores.`, action: { label: "View report", tab: "report", to: `/exams/${e.id}` } }
  }
}

export function NextStepPanel({ step, onTab, currentTab }: { step: NextStep; onTab?: (tab: string) => void; currentTab?: string }) {
  const showAction = step.action && !(onTab && step.action.tab && step.action.tab === currentTab)
  return (
    <div className={`next-step next-step-${step.tone}`}>
      <div className="stack-sm grow">
        <strong>{step.title}</strong>
        <span className="small">{step.body}</span>
      </div>
      {showAction && step.action && (onTab && step.action.tab
        ? <button className="btn btn-primary" onClick={() => onTab(step.action!.tab!)}>{step.action.label}</button>
        : step.action.to && <Link className="btn btn-primary" to={step.action.to + (step.action.tab ? `?tab=${step.action.tab}` : "")}>{step.action.label}</Link>)}
    </div>
  )
}
