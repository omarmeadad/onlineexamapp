import { Router } from "express"
import multer from "multer"
import { z } from "zod"
import { prisma, rawPrisma, writeAudit } from "../lib/db.js"
import { badRequest, conflict, notFound, validate } from "../lib/http.js"
import { currentUser, requireRole } from "../middleware/security.js"
import { examSummaries } from "./overview.js"
import { scanQuestions } from "./duplicates.js"

export const examsRouter = Router()

const ExamFields = z.object({
  title: z.string().trim().min(1).max(200),
  startTime: z.coerce.date(),
  endTime: z.coerce.date(),
  durationMin: z.number().int().min(1).max(600),
})

function checkTimes(e: { startTime: Date; endTime: Date; durationMin: number }) {
  if (e.endTime <= e.startTime) throw badRequest("End time must be after start time")
  if (e.durationMin * 60_000 > e.endTime.getTime() - e.startTime.getTime()) {
    throw badRequest("Duration does not fit inside the exam window")
  }
}

async function getDraft(id: string) {
  const exam = await prisma.exam.findUnique({ where: { id } })
  if (!exam) throw notFound("Exam not found")
  if (exam.status !== "DRAFT") throw conflict("Published exams cannot be changed")
  return exam
}

examsRouter.get("/", requireRole("FACULTY", "ADMIN", "EVALUATOR", "INVIGILATOR"), async (_req, res) => {
  res.json({ exams: await examSummaries() })
})

examsRouter.post("/", requireRole("FACULTY"), validate({ body: ExamFields.strict() }), async (req, res) => {
  const body = req.body as z.infer<typeof ExamFields>
  checkTimes(body)
  const exam = await prisma.exam.create({ data: { ...body, createdById: currentUser(req).id } })
  res.status(201).json({ exam })
})

examsRouter.get("/:id", requireRole("FACULTY", "ADMIN", "EVALUATOR", "INVIGILATOR"), async (req, res) => {
  const exam = await prisma.exam.findUnique({
    where: { id: String(req.params.id) },
    include: {
      questions: { include: { question: { include: { options: true } } }, orderBy: { order: "asc" } },
      _count: { select: { enrolments: true, attempts: true } },
    },
  })
  if (!exam) throw notFound()
  const [summary] = await examSummaries({ id: exam.id })
  res.json({ exam, summary })
})

examsRouter.patch("/:id", requireRole("FACULTY"), validate({ body: ExamFields.partial().strict() }), async (req, res) => {
  const current = await getDraft(String(req.params.id))
  const merged = { ...current, ...(req.body as Partial<z.infer<typeof ExamFields>>) }
  checkTimes(merged)
  const exam = await prisma.exam.update({ where: { id: current.id }, data: req.body })
  res.json({ exam })
})

const SetQuestions = z.object({ questionIds: z.array(z.string().uuid()).max(500) }).strict()

examsRouter.put("/:id/questions", requireRole("FACULTY"), validate({ body: SetQuestions }), async (req, res) => {
  const exam = await getDraft(String(req.params.id))
  const ids = [...new Set((req.body as z.infer<typeof SetQuestions>).questionIds)]
  const found = await prisma.question.count({ where: { id: { in: ids } } })
  if (found !== ids.length) throw badRequest("Some questions do not exist")
  await rawPrisma.$transaction([
    rawPrisma.examQuestion.deleteMany({ where: { examId: exam.id } }),
    rawPrisma.examQuestion.createMany({ data: ids.map((questionId, order) => ({ examId: exam.id, questionId, order })) }),
  ])
  await writeAudit({ action: "set_questions", entity: "Exam", entityId: exam.id, after: { questionIds: ids } })
  res.json({ count: ids.length })
})

/** AI scan of one exam paper: questions on it that repeat each other. */
examsRouter.get("/:id/duplicates", requireRole("FACULTY", "ADMIN"), async (req, res) => {
  const links = await prisma.examQuestion.findMany({ where: { examId: String(req.params.id) }, select: { questionId: true } })
  if (!links.length) return res.json({ scanned: 0, pairs: [] })
  res.json(await scanQuestions(links.map((l) => l.questionId)))
})

/** Publishing validates the question set (FR-11) and locks the questions it uses. */
examsRouter.post("/:id/publish", requireRole("FACULTY"), async (req, res) => {
  const exam = await getDraft(String(req.params.id))
  const links = await prisma.examQuestion.findMany({ where: { examId: exam.id }, include: { question: { include: { options: true } } } })
  if (links.length === 0) throw badRequest("Add at least one question before publishing")
  const broken = links.filter(({ question: q }) => q.type !== "DESCRIPTIVE" && !q.options.some((o) => o.isCorrect))
  if (broken.length) throw badRequest(`Questions without a correct answer: ${broken.map((b) => b.question.code).join(", ")}`)
  if (exam.endTime <= new Date()) throw badRequest("The exam window has already ended")

  await prisma.question.updateMany({ where: { id: { in: links.map((l) => l.questionId) } }, data: { locked: true } })
  const published = await prisma.exam.update({ where: { id: exam.id }, data: { status: "PUBLISHED" } })
  res.json({ exam: published })
})

// ---------- Enrolment (FR-12) ----------

/** Active students for the enrolment picker (name, email, batch only). */
examsRouter.get("/enrolment/students", requireRole("ADMIN", "FACULTY"), async (_req, res) => {
  const students = await prisma.user.findMany({
    where: { roles: { has: "STUDENT" }, isActive: true },
    select: { id: true, name: true, email: true, batch: true },
    orderBy: [{ batch: "asc" }, { name: "asc" }],
  })
  res.json({ students })
})

examsRouter.get("/:id/enrolments", requireRole("ADMIN", "FACULTY"), async (req, res) => {
  const enrolments = await prisma.enrolment.findMany({
    where: { examId: String(req.params.id) },
    include: { user: { select: { id: true, name: true, email: true, batch: true } } },
    orderBy: [{ user: { batch: "asc" } }, { user: { name: "asc" } }],
  })
  res.json({ enrolments: enrolments.map((e) => e.user) })
})

const SetEnrolment = z.object({ userIds: z.array(z.string().uuid()).max(5000) }).strict()

/**
 * Checkbox enrolment: makes the enrolled set equal to userIds.
 * Students who already started an attempt are never removed (their record must stay).
 */
examsRouter.put("/:id/enrolments", requireRole("ADMIN", "FACULTY"), validate({ body: SetEnrolment }), async (req, res) => {
  const exam = await prisma.exam.findUnique({ where: { id: String(req.params.id) } })
  if (!exam) throw notFound("Exam not found")
  const wanted = new Set((req.body as z.infer<typeof SetEnrolment>).userIds)

  const students = await prisma.user.findMany({ where: { id: { in: [...wanted] }, roles: { has: "STUDENT" }, isActive: true }, select: { id: true } })
  if (students.length !== wanted.size) throw badRequest("Only active student accounts can be enrolled")

  const current = await prisma.enrolment.findMany({ where: { examId: exam.id }, select: { userId: true } })
  const currentIds = new Set(current.map((c) => c.userId))
  const toAdd = [...wanted].filter((id) => !currentIds.has(id))
  const toRemove = [...currentIds].filter((id) => !wanted.has(id))

  const started = await prisma.attempt.findMany({ where: { examId: exam.id, userId: { in: toRemove } }, select: { user: { select: { id: true, email: true } } } })
  const keep = new Set(started.map((s) => s.user.id))
  const removable = toRemove.filter((id) => !keep.has(id))

  await rawPrisma.$transaction([
    rawPrisma.enrolment.createMany({ data: toAdd.map((userId) => ({ examId: exam.id, userId })) }),
    rawPrisma.enrolment.deleteMany({ where: { examId: exam.id, userId: { in: removable } } }),
  ])
  await writeAudit({ action: "set_enrolment", entity: "Exam", entityId: exam.id, after: { added: toAdd, removed: removable } })
  res.json({ added: toAdd.length, removed: removable.length, keptStarted: started.map((s) => s.user.email) })
})

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 1024 * 1024, files: 1 } })
const EmailList = z.array(z.string().trim().toLowerCase().email().max(254)).min(1).max(2000)

/** Enrol by JSON { emails: [...] } or a CSV/text file with one email per line. */
examsRouter.post("/:id/enrolments", requireRole("ADMIN", "FACULTY"), upload.single("file"), async (req, res) => {
  const exam = await prisma.exam.findUnique({ where: { id: String(req.params.id) } })
  if (!exam) throw notFound("Exam not found")

  let raw: string[]
  if (req.file) {
    if (!/\.(csv|txt)$/i.test(req.file.originalname)) throw badRequest("Upload a .csv or .txt file of emails")
    raw = req.file.buffer
      .toString("utf8")
      .split(/[\r\n,;]+/)
      .map((s) => s.trim())
      .filter((s) => s && s.toLowerCase() !== "email")
  } else {
    raw = Array.isArray(req.body?.emails) ? req.body.emails : []
  }
  const emails = EmailList.parse([...new Set(raw.map((e) => e.toLowerCase()))])

  const students = await prisma.user.findMany({ where: { email: { in: emails }, roles: { has: "STUDENT" }, isActive: true } })
  const already = await prisma.enrolment.findMany({ where: { examId: exam.id, userId: { in: students.map((s) => s.id) } } })
  const alreadyIds = new Set(already.map((a) => a.userId))
  const toAdd = students.filter((s) => !alreadyIds.has(s.id))

  if (emails.length === 1 && alreadyIds.size === 1) throw conflict("This student is already enrolled")

  if (toAdd.length) await prisma.enrolment.createMany({ data: toAdd.map((s) => ({ examId: exam.id, userId: s.id })) })
  const foundEmails = new Set(students.map((s) => s.email))
  res.status(201).json({
    added: toAdd.length,
    alreadyEnrolled: students.filter((s) => alreadyIds.has(s.id)).map((s) => s.email),
    notFound: emails.filter((e) => !foundEmails.has(e)),
  })
})
