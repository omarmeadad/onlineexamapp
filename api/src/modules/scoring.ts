import { Router } from "express"
import { z } from "zod"
import type { AttemptStatus, QuestionType } from "../generated/prisma/client.js"
import { prisma, rawPrisma, writeAudit } from "../lib/db.js"
import { badRequest, conflict, notFound, validate } from "../lib/http.js"
import { currentUser, requireRole } from "../middleware/security.js"
import { notifyProctors, notifyStudent } from "../live.js"

type ScorableQuestion = { id: string; type: QuestionType; marks: number; correctIds: string[] }

/**
 * Objective scoring (FR-16): single choice earns full marks on a match;
 * multiple choice earns full marks only when the selected set equals the correct set.
 */
export function scoreObjective(q: ScorableQuestion, value: unknown): number {
  if (q.type === "DESCRIPTIVE") return 0
  const selected = (Array.isArray(value) ? value : [value]).filter((v): v is string => typeof v === "string")
  const a = new Set(selected)
  const b = new Set(q.correctIds)
  const equal = a.size === b.size && [...a].every((x) => b.has(x))
  if (q.type === "SINGLE") return selected.length === 1 && equal ? q.marks : 0
  return equal ? q.marks : 0
}

async function examQuestions(examId: string): Promise<ScorableQuestion[]> {
  const rows = await rawPrisma.examQuestion.findMany({
    where: { examId },
    include: { question: { include: { options: true } } },
  })
  return rows.map(({ question: q }) => ({
    id: q.id,
    type: q.type,
    marks: Number(q.marks),
    correctIds: q.options.filter((o) => o.isCorrect).map((o) => o.id),
  }))
}

/** T = Σ objective marks + Σ descriptive marks (equation 2). */
export async function recomputeResult(attemptId: string) {
  const answers = await rawPrisma.answer.findMany({ where: { attemptId } })
  const objectiveTotal = answers.reduce((s, a) => s + Number(a.autoMark ?? 0), 0)
  const descriptiveTotal = answers.reduce((s, a) => s + Number(a.manualMark ?? 0), 0)
  const data = { objectiveTotal, descriptiveTotal, total: objectiveTotal + descriptiveTotal }
  return rawPrisma.result.upsert({ where: { attemptId }, create: { attemptId, ...data }, update: data })
}

/**
 * Ends an attempt exactly once (manual submit, late request, or the auto-submit job),
 * then scores objective answers and creates a draft result.
 */
export async function finalizeAttempt(
  attemptId: string,
  status: Exclude<AttemptStatus, "IN_PROGRESS">,
  endReason: "STUDENT" | "TIME_UP" | "PROCTOR" = status === "SUBMITTED" ? "STUDENT" : "TIME_UP",
) {
  const before = await rawPrisma.attempt.findUnique({ where: { id: attemptId } })
  if (!before || before.status !== "IN_PROGRESS") return false
  const now = new Date()
  // Time left when it ended, so a proctor can reopen it fairly.
  const left = before.blockedAt ? (before.pausedRemainingMs ?? 0) : Math.max(0, before.deadline.getTime() - now.getTime())
  const ended = await prisma.attempt.updateMany({
    where: { id: attemptId, status: "IN_PROGRESS" },
    data: { status, submittedAt: now, endReason, pausedRemainingMs: left, blockedAt: null },
  })
  if (ended.count === 0) return false

  const attempt = await rawPrisma.attempt.findUniqueOrThrow({ where: { id: attemptId } })
  const questions = await examQuestions(attempt.examId)
  const answers = await rawPrisma.answer.findMany({ where: { attemptId } })
  const byQuestion = new Map(questions.map((q) => [q.id, q]))

  await rawPrisma.$transaction(
    answers
      .filter((a) => byQuestion.get(a.questionId)?.type !== "DESCRIPTIVE")
      .map((a) =>
        rawPrisma.answer.update({
          where: { attemptId_questionId: { attemptId, questionId: a.questionId } },
          data: { autoMark: byQuestion.has(a.questionId) ? scoreObjective(byQuestion.get(a.questionId)!, a.value) : 0 },
        }),
      ),
  )
  await recomputeResult(attemptId)
  await writeAudit({ action: endReason === "PROCTOR" ? "terminate" : status === "SUBMITTED" ? "submit" : "auto_submit", entity: "Attempt", entityId: attemptId })
  notifyProctors(attempt.examId, { type: "status", attemptId, status, endReason })
  notifyStudent(attemptId, { type: "ended", status, endReason })
  return true
}

// ---------- Evaluator routes (FR-17) ----------

export const gradingRouter = Router()
gradingRouter.use(requireRole("EVALUATOR", "ADMIN"))

/** Descriptive answers for an exam. Candidates are shown by attempt id only, to keep marking blind. */
gradingRouter.get("/exams/:examId", async (req, res) => {
  const examId = String(req.params.examId)
  const exam = await prisma.exam.findUnique({ where: { id: examId }, select: { id: true, title: true, resultsApprovedAt: true } })
  if (!exam) throw notFound()
  const descriptive = await prisma.examQuestion.findMany({
    where: { examId, question: { type: "DESCRIPTIVE" } },
    include: { question: { select: { id: true, code: true, text: true, marks: true, modelAnswer: true } } },
    orderBy: { order: "asc" },
  })
  const answers = await prisma.answer.findMany({
    where: { questionId: { in: descriptive.map((d) => d.questionId) }, attempt: { examId, status: { not: "IN_PROGRESS" } } },
    select: { attemptId: true, questionId: true, value: true, manualMark: true, comment: true },
    orderBy: [{ questionId: "asc" }, { attemptId: "asc" }],
  })
  res.json({ exam, questions: descriptive.map((d) => d.question), answers })
})

const Mark = z.object({ mark: z.number().min(0), comment: z.string().trim().max(2000).optional() }).strict()

gradingRouter.put("/attempts/:attemptId/answers/:questionId", validate({ body: Mark }), async (req, res) => {
  const { mark, comment } = req.body as z.infer<typeof Mark>
  const attemptId = String(req.params.attemptId)
  const questionId = String(req.params.questionId)
  const answer = await prisma.answer.findUnique({
    where: { attemptId_questionId: { attemptId, questionId } },
    include: { attempt: { include: { exam: true } } },
  })
  if (!answer) throw notFound("Answer not found")
  if (answer.attempt.status === "IN_PROGRESS") throw conflict("The attempt is still in progress")
  if (answer.attempt.exam.resultsApprovedAt) throw conflict("Results for this exam are already approved")
  const question = await prisma.question.findUniqueOrThrow({ where: { id: questionId } })
  if (question.type !== "DESCRIPTIVE") throw badRequest("Only descriptive answers are marked by hand")
  if (mark > Number(question.marks)) throw badRequest(`Mark cannot exceed ${question.marks}`)

  const before = { manualMark: answer.manualMark, comment: answer.comment }
  await rawPrisma.answer.update({
    where: { attemptId_questionId: { attemptId, questionId } },
    data: { manualMark: mark, comment: comment ?? null },
  })
  await writeAudit({ action: "evaluate", entity: "Answer", entityId: `${attemptId}/${questionId}`, before, after: { manualMark: mark, comment } })
  const result = await recomputeResult(attemptId)
  res.json({ ok: true, total: result.total })
})

// ---------- Results (FR-18) ----------

export const resultsRouter = Router()

/** Approves and publishes every result for an exam in one step. */
resultsRouter.post("/exams/:examId/approve", requireRole("ADMIN"), async (req, res) => {
  const examId = String(req.params.examId)
  const exam = await prisma.exam.findUnique({ where: { id: examId } })
  if (!exam) throw notFound()
  if (exam.resultsApprovedAt) throw conflict("Results are already approved")
  if (new Date() < exam.endTime) throw conflict("The exam window has not ended yet")
  const running = await prisma.attempt.count({ where: { examId, status: "IN_PROGRESS" } })
  if (running) throw conflict(`${running} attempt(s) are still in progress`)
  const ungraded = await prisma.answer.count({
    where: { attempt: { examId }, autoMark: null, manualMark: null },
  })
  if (ungraded) throw conflict(`${ungraded} descriptive answer(s) still need marks`)

  const attempts = await prisma.attempt.findMany({ where: { examId }, select: { id: true } })
  for (const a of attempts) await recomputeResult(a.id)
  await prisma.result.updateMany({ where: { attempt: { examId } }, data: { status: "APPROVED" } })
  await prisma.exam.update({ where: { id: examId }, data: { resultsApprovedAt: new Date() } })
  await writeAudit({ action: "approve_results", entity: "Exam", entityId: examId, after: { results: attempts.length } })
  res.json({ approved: attempts.length })
})

/** Student scorecards. Only approved results are ever returned. */
resultsRouter.get("/mine", requireRole("STUDENT"), async (req, res) => {
  const user = currentUser(req)
  const attempts = await prisma.attempt.findMany({
    where: { userId: user.id, result: { status: "APPROVED" } },
    include: {
      result: true,
      answers: { select: { questionId: true, autoMark: true, manualMark: true, comment: true } },
      exam: { select: { title: true, questions: { include: { question: { select: { id: true, code: true, text: true, marks: true, type: true } } }, orderBy: { order: "asc" } } } },
    },
    orderBy: { startedAt: "desc" },
  })
  res.json({
    results: attempts.map((a) => {
      const marks = new Map(a.answers.map((x) => [x.questionId, x]))
      const questions = a.exam.questions.map(({ question: q }) => {
        const ans = marks.get(q.id)
        return { code: q.code, text: q.text, type: q.type, max: Number(q.marks), mark: Number(ans?.manualMark ?? ans?.autoMark ?? 0), comment: ans?.comment ?? null }
      })
      return {
        attemptId: a.id,
        exam: a.exam.title,
        submittedAt: a.submittedAt,
        total: Number(a.result!.total),
        max: questions.reduce((s, q) => s + q.max, 0),
        questions,
      }
    }),
  })
})
