import { Router, type Response } from "express"
import { z } from "zod"
import { prisma } from "../lib/db.js"
import { notFound, q, validate } from "../lib/http.js"
import { requireRole } from "../middleware/security.js"

export const reportsRouter = Router()
reportsRouter.use(requireRole("ADMIN", "FACULTY"))

const round = (n: number) => Math.round(n * 100) / 100

function sendCsv(res: Response, filename: string, rows: Record<string, unknown>[]) {
  const headers = Object.keys(rows[0] ?? {})
  const esc = (v: unknown) => {
    let s = String(v ?? "")
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}` // prevent spreadsheet formula injection
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
  }
  const body = [headers.join(","), ...rows.map((r) => headers.map((h) => esc(r[h])).join(","))].join("\n")
  res.setHeader("Content-Type", "text/csv; charset=utf-8")
  res.setHeader("Content-Disposition", `attachment; filename="${filename}"`)
  res.send(body)
}

const Format = z.object({ format: z.enum(["json", "csv"]).optional(), groupBy: z.enum(["question", "topic"]).optional() })

/** Exam-wise report: one row per candidate plus summary figures (FR-23). */
reportsRouter.get("/exams/:examId", validate({ query: Format }), async (req, res) => {
  const examId = String(req.params.examId)
  const exam = await prisma.exam.findUnique({ where: { id: examId }, include: { questions: { include: { question: { select: { marks: true } } } } } })
  if (!exam) throw notFound()
  const max = exam.questions.reduce((s, x) => s + Number(x.question.marks), 0)
  const attempts = await prisma.attempt.findMany({
    where: { examId, status: { not: "IN_PROGRESS" } },
    include: { user: { select: { name: true, email: true, batch: true } }, result: true, incident: { select: { score: true, decision: true } } },
    orderBy: [{ user: { batch: "asc" } }, { user: { name: "asc" } }],
  })
  const rows = attempts.map((a) => ({
    name: a.user.name,
    email: a.user.email,
    batch: a.user.batch ?? "",
    status: a.status,
    objective: Number(a.result?.objectiveTotal ?? 0),
    descriptive: Number(a.result?.descriptiveTotal ?? 0),
    total: Number(a.result?.total ?? 0),
    percent: max ? round((Number(a.result?.total ?? 0) / max) * 100) : 0,
    result_status: a.result?.status ?? "",
    incident_score: a.incident?.score ?? "",
    incident_decision: a.incident?.decision ?? "",
  }))
  if (q(req, Format).format === "csv") return sendCsv(res, `exam-${examId}.csv`, rows)
  const totals = rows.map((r) => r.total)
  res.json({
    exam: { id: exam.id, title: exam.title, maxMarks: max },
    summary: {
      candidates: rows.length,
      average: totals.length ? round(totals.reduce((s, t) => s + t, 0) / totals.length) : 0,
      highest: totals.length ? Math.max(...totals) : 0,
      lowest: totals.length ? Math.min(...totals) : 0,
      passRate: rows.length ? round((rows.filter((r) => r.percent >= 50).length / rows.length) * 100) : 0,
    },
    rows,
  })
})

/** Question-wise report, optionally grouped by topic (FR-23). */
reportsRouter.get("/exams/:examId/questions", validate({ query: Format }), async (req, res) => {
  const examId = String(req.params.examId)
  const { format, groupBy } = q(req, Format)
  const links = await prisma.examQuestion.findMany({ where: { examId }, include: { question: true }, orderBy: { order: "asc" } })
  const finished = await prisma.attempt.count({ where: { examId, status: { not: "IN_PROGRESS" } } })
  const answers = await prisma.answer.findMany({ where: { attempt: { examId, status: { not: "IN_PROGRESS" } } } })

  const perQuestion = links.map(({ question: qu }) => {
    const mine = answers.filter((a) => a.questionId === qu.id)
    const marks = mine.map((a) => Number(a.manualMark ?? a.autoMark ?? 0))
    const max = Number(qu.marks)
    return {
      code: qu.code,
      topic: qu.topic,
      type: qu.type,
      max_marks: max,
      answered: mine.length,
      attempts: finished,
      average: finished ? round(marks.reduce((s, m) => s + m, 0) / finished) : 0,
      full_marks_percent: finished ? round((marks.filter((m) => m >= max).length / finished) * 100) : 0,
    }
  })

  let rows: Record<string, unknown>[] = perQuestion
  if (groupBy === "topic") {
    const topics = new Map<string, typeof perQuestion>()
    for (const r of perQuestion) topics.set(r.topic, [...(topics.get(r.topic) ?? []), r])
    rows = [...topics].map(([topic, qs]) => {
      const max = qs.reduce((s, x) => s + x.max_marks, 0)
      const avg = qs.reduce((s, x) => s + x.average, 0)
      return { topic, questions: qs.length, max_marks: max, average: round(avg), average_percent: max ? round((avg / max) * 100) : 0 }
    })
  }
  if (format === "csv") return sendCsv(res, `exam-${examId}-${groupBy ?? "question"}.csv`, rows)
  res.json({ rows })
})

// ---------- Audit log viewer (read-only) ----------

export const auditRouter = Router()
auditRouter.use(requireRole("ADMIN"))

const AuditQuery = z.object({
  entity: z.string().max(50).optional(),
  action: z.string().max(50).optional(),
  before: z.coerce.number().int().positive().optional(), // id cursor for paging
})

auditRouter.get("/", validate({ query: AuditQuery }), async (req, res) => {
  const f = q(req, AuditQuery)
  const rows = await prisma.auditLog.findMany({
    where: { entity: f.entity || undefined, action: f.action || undefined, id: f.before ? { lt: BigInt(f.before) } : undefined },
    orderBy: { id: "desc" },
    take: 100,
  })
  const actors = await prisma.user.findMany({ where: { id: { in: rows.map((r) => r.actorId).filter(Boolean) as string[] } }, select: { id: true, email: true } })
  const emailOf = new Map(actors.map((a) => [a.id, a.email]))
  res.json({ rows: rows.map((r) => ({ ...r, id: r.id.toString(), actor: r.actorId ? (emailOf.get(r.actorId) ?? r.actorId) : null })) })
})
