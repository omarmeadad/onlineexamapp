import { Router } from "express"
import { prisma } from "../lib/db.js"
import { notFound } from "../lib/http.js"
import { requireRole } from "../middleware/security.js"
import { activityFor, THRESHOLD, WEIGHTS, withSnapshotFlags } from "./monitoring.js"
import { phaseOf } from "./overview.js"

/** Staff views of attempts: the per-exam list (live monitor / results) and one attempt in full. */
export const reviewRouter = Router()
reviewRouter.use(requireRole("ADMIN", "FACULTY", "INVIGILATOR"))

reviewRouter.get("/exams/:examId/attempts", async (req, res) => {
  const examId = String(req.params.examId)
  const exam = await prisma.exam.findUnique({
    where: { id: examId },
    include: { questions: { include: { question: { select: { marks: true } } } } },
  })
  if (!exam) throw notFound()
  const maxMarks = exam.questions.reduce((s, q) => s + Number(q.question.marks), 0)

  const attempts = await prisma.attempt.findMany({
    where: { examId },
    include: {
      user: { select: { id: true, name: true, email: true, batch: true } },
      result: true,
      incident: { select: { score: true, decision: true, reviewedAt: true } },
      _count: { select: { answers: true } },
    },
    orderBy: [{ user: { batch: "asc" } }, { user: { name: "asc" } }],
  })
  const activity = await activityFor(attempts.map((a) => a.id))

  // Enrolled students who have not started yet, so the live view shows everyone.
  const notStarted = await prisma.enrolment.findMany({
    where: { examId, userId: { notIn: attempts.map((a) => a.userId) } },
    include: { user: { select: { id: true, name: true, email: true, batch: true } } },
    orderBy: [{ user: { batch: "asc" } }, { user: { name: "asc" } }],
  })

  res.json({
    exam: { id: exam.id, title: exam.title, phase: phaseOf(exam), maxMarks, questions: exam.questions.length, endTime: exam.endTime },
    threshold: THRESHOLD,
    attempts: attempts.map((a) => ({
      id: a.id,
      user: a.user,
      status: a.status,
      blocked: !!a.blockedAt,
      endReason: a.endReason,
      reopenCount: a.reopenCount,
      remainingMs: a.status !== "IN_PROGRESS" ? (a.pausedRemainingMs ?? 0) : a.blockedAt ? (a.pausedRemainingMs ?? 0) : Math.max(0, a.deadline.getTime() - Date.now()),
      startedAt: a.startedAt,
      submittedAt: a.submittedAt,
      deadline: a.deadline,
      answered: a._count.answers,
      // A reopened attempt keeps an old draft result until it ends again.
      total: a.result && a.status !== "IN_PROGRESS" ? Number(a.result.total) : null,
      resultStatus: a.status !== "IN_PROGRESS" ? (a.result?.status ?? null) : null,
      activity: activity.get(a.id) ?? { counts: {}, score: 0 },
      incident: a.incident,
    })),
    notStarted: notStarted.map((n) => n.user),
  })
})

/** Everything about one attempt: answers against the key, marks, and the activity timeline. */
reviewRouter.get("/attempts/:id", async (req, res) => {
  const attempt = await prisma.attempt.findUnique({
    where: { id: String(req.params.id) },
    include: {
      user: { select: { name: true, email: true, batch: true } },
      exam: { include: { questions: { include: { question: { include: { options: true } } }, orderBy: { order: "asc" } } } },
      answers: true,
      result: true,
      incident: true,
      events: { orderBy: { occurredAt: "asc" }, select: { id: true, type: true, occurredAt: true, detail: true } },
    },
  })
  if (!attempt) throw notFound()
  const answers = new Map(attempt.answers.map((a) => [a.questionId, a]))
  const activity = (await activityFor([attempt.id])).get(attempt.id) ?? { counts: {}, score: 0 }
  const questions = attempt.exam.questions.map(({ question: q }) => {
    const ans = answers.get(q.id)
    const mark = ans?.manualMark ?? ans?.autoMark
    return {
      id: q.id,
      code: q.code,
      type: q.type,
      text: q.text,
      marks: Number(q.marks),
      modelAnswer: q.modelAnswer,
      options: q.options.map((o) => ({ id: o.id, text: o.text, isCorrect: o.isCorrect })),
      answer: ans?.value ?? null,
      savedAt: ans?.savedAt ?? null,
      mark: mark === null || mark === undefined ? null : Number(mark),
      comment: ans?.comment ?? null,
    }
  })
  res.json({
    attempt: {
      id: attempt.id,
      status: attempt.status,
      startedAt: attempt.startedAt,
      submittedAt: attempt.submittedAt,
      deadline: attempt.deadline,
      user: attempt.user,
      blocked: !!attempt.blockedAt,
      endReason: attempt.endReason,
      reopenCount: attempt.reopenCount,
      remainingMs: attempt.status !== "IN_PROGRESS" || attempt.blockedAt ? (attempt.pausedRemainingMs ?? 0) : Math.max(0, attempt.deadline.getTime() - Date.now()),
    },
    exam: { id: attempt.exam.id, title: attempt.exam.title, phase: phaseOf(attempt.exam), resultsApprovedAt: attempt.exam.resultsApprovedAt },
    result: attempt.result ? { total: Number(attempt.result.total), status: attempt.result.status } : null,
    maxMarks: questions.reduce((s, q) => s + q.marks, 0),
    questions,
    activity: { ...activity, threshold: THRESHOLD, weights: WEIGHTS },
    events: await withSnapshotFlags(attempt.events),
    incident: attempt.incident,
  })
})
