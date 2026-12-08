import { Router } from "express"
import { prisma } from "../lib/db.js"
import { requireRole } from "../middleware/security.js"

/**
 * The exam lifecycle every screen follows:
 * DRAFT → SCHEDULED → LIVE → MARKING → RESULTS
 * (MARKING = window closed, results not yet approved.)
 */
export type Phase = "DRAFT" | "SCHEDULED" | "LIVE" | "MARKING" | "RESULTS"

export function phaseOf(exam: { status: string; startTime: Date; endTime: Date; resultsApprovedAt: Date | null }, now = new Date()): Phase {
  if (exam.status === "DRAFT") return "DRAFT"
  if (exam.resultsApprovedAt) return "RESULTS"
  if (now < exam.startTime) return "SCHEDULED"
  if (now < exam.endTime) return "LIVE"
  return "MARKING"
}

/** One row per exam with everything a dashboard or list needs to say "what happens next". */
export async function examSummaries(where: { id?: string } = {}) {
  const exams = await prisma.exam.findMany({
    where,
    include: {
      questions: { include: { question: { select: { marks: true, type: true } } } },
      _count: { select: { enrolments: true } },
    },
    orderBy: { startTime: "desc" },
  })
  const ids = exams.map((e) => e.id)
  if (ids.length === 0) return []

  const attempts = await prisma.attempt.groupBy({ by: ["examId", "status"], where: { examId: { in: ids } }, _count: { _all: true } })
  const toMark = await prisma.$queryRaw<{ examId: string; n: bigint }[]>`
    SELECT a."examId", count(*) AS n FROM "Answer" ans JOIN "Attempt" a ON a.id = ans."attemptId"
    WHERE a."examId" = ANY(${ids}) AND a.status <> 'IN_PROGRESS' AND ans."autoMark" IS NULL AND ans."manualMark" IS NULL
    GROUP BY a."examId"`
  const marked = await prisma.$queryRaw<{ examId: string; n: bigint }[]>`
    SELECT a."examId", count(*) AS n FROM "Answer" ans JOIN "Attempt" a ON a.id = ans."attemptId"
    WHERE a."examId" = ANY(${ids}) AND ans."manualMark" IS NOT NULL
    GROUP BY a."examId"`
  const incidents = await prisma.$queryRaw<{ examId: string; open: bigint; total: bigint }[]>`
    SELECT a."examId", count(*) FILTER (WHERE i."reviewedAt" IS NULL) AS open, count(*) AS total
    FROM "Incident" i JOIN "Attempt" a ON a.id = i."attemptId"
    WHERE a."examId" = ANY(${ids}) GROUP BY a."examId"`

  const count = (examId: string, status?: string) =>
    attempts.filter((a) => a.examId === examId && (!status || a.status === status)).reduce((s, a) => s + a._count._all, 0)
  const num = (rows: { examId: string; n: bigint }[], id: string) => Number(rows.find((r) => r.examId === id)?.n ?? 0)

  return exams.map((e) => {
    const inc = incidents.find((r) => r.examId === e.id)
    return {
      id: e.id,
      title: e.title,
      status: e.status,
      phase: phaseOf(e),
      startTime: e.startTime,
      endTime: e.endTime,
      durationMin: e.durationMin,
      resultsApprovedAt: e.resultsApprovedAt,
      questions: e.questions.length,
      descriptiveQuestions: e.questions.filter((q) => q.question.type === "DESCRIPTIVE").length,
      maxMarks: e.questions.reduce((s, q) => s + Number(q.question.marks), 0),
      enrolled: e._count.enrolments,
      started: count(e.id),
      inProgress: count(e.id, "IN_PROGRESS"),
      submitted: count(e.id) - count(e.id, "IN_PROGRESS"),
      toMark: num(toMark, e.id),
      marked: num(marked, e.id),
      openIncidents: Number(inc?.open ?? 0),
      incidents: Number(inc?.total ?? 0),
    }
  })
}

export type ExamSummary = Awaited<ReturnType<typeof examSummaries>>[number]

export const overviewRouter = Router()

overviewRouter.get("/", requireRole("ADMIN", "FACULTY", "EVALUATOR", "INVIGILATOR"), async (_req, res) => {
  const exams = await examSummaries()
  const openIncidents = await prisma.incident.count({ where: { reviewedAt: null } })
  res.json({ exams, openIncidents, serverTime: new Date() })
})
