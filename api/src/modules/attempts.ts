import { Router } from "express"
import { z } from "zod"
import type { Attempt } from "../generated/prisma/client.js"
import { config } from "../config.js"
import { prisma, rawPrisma, writeAudit } from "../lib/db.js"
import { badRequest, conflict, forbidden, HttpError, notFound, validate } from "../lib/http.js"
import { currentUser, requireRole, submitLimiter } from "../middleware/security.js"
import { GADGETS, BROWSER_EVENTS, recordEvents, SNAPSHOT_EVENTS } from "./monitoring.js"
import { notifyProctors } from "../live.js"
import { currentProctorNote } from "./proctor.js"
import { finalizeAttempt } from "./scoring.js"

export const attemptsRouter = Router()
attemptsRouter.use(requireRole("STUDENT"))

const remainingMs = (a: Pick<Attempt, "deadline" | "blockedAt" | "pausedRemainingMs">) =>
  a.blockedAt ? (a.pausedRemainingMs ?? 0) : Math.max(0, a.deadline.getTime() - Date.now())

/** Loads an attempt and checks it belongs to the signed-in student (ownership check). */
async function ownAttempt(id: string, userId: string) {
  const attempt = await rawPrisma.attempt.findUnique({ where: { id } })
  if (!attempt) throw notFound("Attempt not found")
  if (attempt.userId !== userId) throw forbidden()
  return attempt
}

/**
 * Accepts a write only while the attempt is in progress and the server clock is before the deadline.
 * A late request ends the attempt (AUTO_SUBMITTED) and is rejected with 409 (FR-13).
 */
async function touchLive(attempt: Attempt) {
  if (attempt.blockedAt && attempt.status === "IN_PROGRESS") throw new HttpError(423, "Your exam has been paused by the proctor.")
  const now = new Date()
  const ok = await rawPrisma.attempt.updateMany({
    where: { id: attempt.id, status: "IN_PROGRESS", blockedAt: null, deadline: { gt: now } },
    data: { lastSeenAt: now },
  })
  if (ok.count === 0) {
    if (attempt.status === "IN_PROGRESS") {
      await finalizeAttempt(attempt.id, "AUTO_SUBMITTED")
      await writeAudit({ action: "late_request_rejected", entity: "Attempt", entityId: attempt.id })
      throw new HttpError(409, "Time is up. Your attempt has been submitted.")
    }
    throw conflict("This attempt has already been submitted")
  }
  // A long silence followed by activity is counted as a reconnection (server-side signal).
  if (now.getTime() - attempt.lastSeenAt.getTime() > config.reconnectGapMs) {
    await recordEvents(attempt.id, ["RECONNECT"])
  }
}

// ---------- Student exam list ----------

attemptsRouter.get("/exams", async (req, res) => {
  const user = currentUser(req)
  const enrolments = await prisma.enrolment.findMany({
    where: { userId: user.id, exam: { status: "PUBLISHED" } },
    include: {
      exam: {
        select: {
          id: true, title: true, startTime: true, endTime: true, durationMin: true, resultsApprovedAt: true,
          _count: { select: { questions: true } },
          questions: { select: { question: { select: { marks: true } } } },
          attempts: { where: { userId: user.id }, select: { id: true, status: true } },
        },
      },
    },
    orderBy: { exam: { startTime: "asc" } },
  })
  res.json({
    exams: enrolments.map(({ exam: { attempts, questions, ...e } }) => ({
      ...e,
      maxMarks: questions.reduce((s, q) => s + Number(q.question.marks), 0),
      attempt: attempts[0] ?? null,
    })),
    serverTime: new Date(),
  })
})

// ---------- Start ----------

const ExamParam = z.object({ examId: z.string().uuid() })

attemptsRouter.post("/exams/:examId/start", validate({ params: ExamParam }), async (req, res) => {
  const user = currentUser(req)
  const examId = String(req.params.examId)
  const exam = await prisma.exam.findUnique({ where: { id: examId } })
  const enrolled = await prisma.enrolment.findUnique({ where: { examId_userId: { examId, userId: user.id } } })
  if (!exam || exam.status !== "PUBLISHED" || !enrolled) throw notFound("Exam not found")

  const existing = await rawPrisma.attempt.findUnique({ where: { examId_userId: { examId, userId: user.id } } })
  if (existing) {
    if (existing.status !== "IN_PROGRESS") throw conflict("You have already submitted this exam")
    return res.json({ attemptId: existing.id })
  }

  const now = new Date()
  if (now < exam.startTime) throw forbidden("The exam has not started yet")
  if (now >= exam.endTime) throw conflict("The exam window has closed")

  // deadline = min(start + duration, window end)  (equation 1)
  const deadline = new Date(Math.min(now.getTime() + exam.durationMin * 60_000, exam.endTime.getTime()))
  try {
    const attempt = await prisma.attempt.create({ data: { examId, userId: user.id, startedAt: now, deadline, lastSeenAt: now } })
    notifyProctors(examId, { type: "status", attemptId: attempt.id, status: "IN_PROGRESS" })
    res.status(201).json({ attemptId: attempt.id })
  } catch (e) {
    if ((e as any)?.code !== "P2002") throw e
    const again = await rawPrisma.attempt.findUniqueOrThrow({ where: { examId_userId: { examId, userId: user.id } } })
    res.json({ attemptId: again.id })
  }
})

// ---------- Load / recover (FR-15) ----------

attemptsRouter.get("/attempts/:id", async (req, res) => {
  const user = currentUser(req)
  const attempt = await ownAttempt(String(req.params.id), user.id)
  if (attempt.status === "IN_PROGRESS" && !attempt.blockedAt && remainingMs(attempt) === 0) {
    await finalizeAttempt(attempt.id, "AUTO_SUBMITTED")
    attempt.status = "AUTO_SUBMITTED"
  }
  const exam = await rawPrisma.exam.findUniqueOrThrow({
    where: { id: attempt.examId },
    include: {
      questions: {
        orderBy: { order: "asc" },
        include: {
          // Answer keys are never selected for candidates.
          question: { select: { id: true, type: true, text: true, marks: true, options: { select: { id: true, text: true }, orderBy: { id: "asc" } } } },
        },
      },
    },
  })
  const answers = await rawPrisma.answer.findMany({ where: { attemptId: attempt.id }, select: { questionId: true, value: true, savedAt: true } })
  const warnings = await rawPrisma.event.groupBy({ by: ["type"], where: { attemptId: attempt.id }, _count: true })
  res.json({
    attempt: {
      id: attempt.id, status: attempt.status, deadline: attempt.deadline, remainingMs: remainingMs(attempt),
      blocked: !!attempt.blockedAt, endReason: attempt.endReason,
      blockNote: attempt.blockedAt ? await currentProctorNote(attempt.id, attempt.blockedAt) : null,
    },
    // Warnings carry over across reloads and reopenings.
    warnings: Object.fromEntries(warnings.map((w) => [w.type, w._count])),
    exam: { id: exam.id, title: exam.title, durationMin: exam.durationMin },
    questions: attempt.status === "IN_PROGRESS" ? exam.questions.map((q) => ({ ...q.question, marks: Number(q.question.marks) })) : [],
    answers: Object.fromEntries(answers.map((a) => [a.questionId, a.value])),
  })
})

// ---------- Autosave (FR-14) ----------

const SaveAnswer = z.object({ value: z.union([z.string().max(10000), z.array(z.string().max(200)).max(20)]) }).strict()

attemptsRouter.put("/attempts/:id/answers/:questionId", submitLimiter, validate({ body: SaveAnswer }), async (req, res) => {
  const user = currentUser(req)
  const attempt = await ownAttempt(String(req.params.id), user.id)
  const questionId = String(req.params.questionId)
  const link = await rawPrisma.examQuestion.findUnique({
    where: { examId_questionId: { examId: attempt.examId, questionId } },
    include: { question: { include: { options: { select: { id: true } } } } },
  })
  if (!link) throw notFound("Question is not part of this exam")

  const { value } = req.body as z.infer<typeof SaveAnswer>
  const q = link.question
  const optionIds = new Set(q.options.map((o) => o.id))
  if (q.type === "DESCRIPTIVE" && typeof value !== "string") throw badRequest("Answer must be text")
  if (q.type === "SINGLE" && (typeof value !== "string" || (value !== "" && !optionIds.has(value)))) throw badRequest("Invalid option")
  if (q.type === "MULTIPLE" && (!Array.isArray(value) || value.some((v) => !optionIds.has(v)))) throw badRequest("Invalid options")

  await touchLive(attempt)
  const savedAt = new Date()
  await rawPrisma.answer.upsert({
    where: { attemptId_questionId: { attemptId: attempt.id, questionId } },
    create: { attemptId: attempt.id, questionId, value, savedAt },
    update: { value, savedAt },
  })
  res.json({ savedAt, remainingMs: remainingMs(attempt) })
})

// ---------- Heartbeat, events, submit ----------

attemptsRouter.post("/attempts/:id/heartbeat", async (req, res) => {
  const attempt = await ownAttempt(String(req.params.id), currentUser(req).id)
  if (attempt.blockedAt && attempt.status === "IN_PROGRESS") {
    return res.json({ blocked: true, remainingMs: remainingMs(attempt), note: await currentProctorNote(attempt.id, attempt.blockedAt) })
  }
  await touchLive(attempt)
  res.json({ remainingMs: remainingMs(attempt) })
})

const Events = z.object({ types: z.array(z.enum(BROWSER_EVENTS)).min(1).max(50) }).strict()

attemptsRouter.post("/attempts/:id/events", validate({ body: Events }), async (req, res) => {
  const attempt = await ownAttempt(String(req.params.id), currentUser(req).id)
  if (attempt.status !== "IN_PROGRESS") return res.json({ ok: false })
  await recordEvents(attempt.id, (req.body as z.infer<typeof Events>).types)
  res.json({ ok: true })
})

const Detection = z
  .object({
    type: z.enum(BROWSER_EVENTS),
    snapshot: z.string().max(400_000).optional(), // base64 JPEG
    // What the on-device object detector saw (gadget detections only).
    detail: z
      .object({
        device: z.enum(GADGETS),
        label: z.string().max(40),
        confidence: z.number().min(0).max(1),
        box: z.array(z.number().min(0).max(1)).length(4).optional(), // x, y, w, h as fractions of the frame
      })
      .strict()
      .optional(),
  })
  .strict()
  .refine((d) => d.type !== "GADGET_DETECTED" || d.detail, { message: "Gadget detections need a detail", path: ["detail"] })

/** One camera/mic/device detection, optionally with a small JPEG snapshot as evidence. */
attemptsRouter.post("/attempts/:id/detections", validate({ body: Detection }), async (req, res) => {
  const attempt = await ownAttempt(String(req.params.id), currentUser(req).id)
  if (attempt.status !== "IN_PROGRESS") return res.json({ ok: false })
  const { type, snapshot, detail } = req.body as z.infer<typeof Detection>
  let image: Uint8Array<ArrayBuffer> | undefined
  if (snapshot && (SNAPSHOT_EVENTS as readonly string[]).includes(type)) {
    const buf = Buffer.from(snapshot.replace(/^data:image\/jpeg;base64,/, ""), "base64")
    if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) throw badRequest("Snapshot must be a JPEG image")
    image = new Uint8Array(buf)
  }
  await recordEvents(attempt.id, [type], image, type === "GADGET_DETECTED" ? detail : undefined)
  res.json({ ok: true })
})

attemptsRouter.post("/attempts/:id/submit", submitLimiter, async (req, res) => {
  const attempt = await ownAttempt(String(req.params.id), currentUser(req).id)
  await touchLive(attempt)
  await finalizeAttempt(attempt.id, "SUBMITTED")
  res.json({ status: "SUBMITTED" })
})

/** Ends attempts whose deadline passed without a submit (e.g. browser closed). Runs every 30 s. */
export async function autoSubmitOverdue() {
  // Blocked attempts are paused: their clock is frozen until a proctor unblocks them.
  const overdue = await rawPrisma.attempt.findMany({ where: { status: "IN_PROGRESS", blockedAt: null, deadline: { lte: new Date() } }, select: { id: true } })
  for (const a of overdue) await finalizeAttempt(a.id, "AUTO_SUBMITTED")
  return overdue.length
}
