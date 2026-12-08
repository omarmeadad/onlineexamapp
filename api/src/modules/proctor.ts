import { Router } from "express"
import { z } from "zod"
import { prisma, rawPrisma, writeAudit } from "../lib/db.js"
import { badRequest, conflict, notFound, validate } from "../lib/http.js"
import { requireRole } from "../middleware/security.js"
import { notifyProctors, notifyStudent } from "../live.js"
import { finalizeAttempt } from "./scoring.js"

/**
 * Proctor controls. Nothing here runs automatically: every action is a person's decision and is audited.
 * Block = pause (timer frozen, questions hidden). Unblock = resume with the same time left.
 * Terminate = submit now. Reopen = give a finished attempt back its remaining time (plus optional extra).
 * Warnings and flag points are never reset.
 */
export const proctorRouter = Router()
proctorRouter.use(requireRole("ADMIN", "INVIGILATOR"))

const Note = z.object({ note: z.string().trim().max(500).optional() }).strict()

async function load(id: string) {
  const attempt = await rawPrisma.attempt.findUnique({ where: { id }, include: { exam: true } })
  if (!attempt) throw notFound("Attempt not found")
  return attempt
}

proctorRouter.post("/attempts/:id/block", validate({ body: Note }), async (req, res) => {
  const a = await load(String(req.params.id))
  if (a.status !== "IN_PROGRESS") throw conflict("Only an attempt in progress can be blocked")
  if (a.blockedAt) throw conflict("This attempt is already blocked")
  const left = Math.max(0, a.deadline.getTime() - Date.now())
  await prisma.attempt.update({ where: { id: a.id }, data: { blockedAt: new Date(), pausedRemainingMs: left } })
  await writeAudit({ action: "block", entity: "Attempt", entityId: a.id, after: { note: req.body.note, remainingMs: left } })
  notifyStudent(a.id, { type: "blocked", note: req.body.note ?? null })
  notifyProctors(a.examId, { type: "status", attemptId: a.id, status: a.status, blocked: true })
  res.json({ blocked: true, remainingMs: left })
})

const Message = z.object({ note: z.string().trim().min(1, "Write a message").max(500) }).strict()

/** Sends a message to a student who is writing or paused. Shown in their pause screen or as a toast. */
proctorRouter.post("/attempts/:id/message", validate({ body: Message }), async (req, res) => {
  const a = await load(String(req.params.id))
  if (a.status !== "IN_PROGRESS") throw conflict("This attempt has already ended")
  await writeAudit({ action: "proctor_message", entity: "Attempt", entityId: a.id, after: { note: req.body.note } })
  notifyStudent(a.id, { type: "message", note: req.body.note, blocked: !!a.blockedAt })
  res.json({ ok: true })
})

proctorRouter.post("/attempts/:id/unblock", async (req, res) => {
  const a = await load(String(req.params.id))
  if (a.status !== "IN_PROGRESS" || !a.blockedAt) throw conflict("This attempt is not blocked")
  const left = a.pausedRemainingMs ?? 0
  await prisma.attempt.update({
    where: { id: a.id },
    data: { blockedAt: null, pausedRemainingMs: null, deadline: new Date(Date.now() + left), lastSeenAt: new Date() },
  })
  await writeAudit({ action: "unblock", entity: "Attempt", entityId: a.id, after: { remainingMs: left } })
  notifyStudent(a.id, { type: "unblocked", remainingMs: left })
  notifyProctors(a.examId, { type: "status", attemptId: a.id, status: a.status, blocked: false })
  res.json({ blocked: false, remainingMs: left })
})

proctorRouter.post("/attempts/:id/terminate", validate({ body: Note }), async (req, res) => {
  const a = await load(String(req.params.id))
  if (a.status !== "IN_PROGRESS") throw conflict("This attempt has already ended")
  await finalizeAttempt(a.id, "AUTO_SUBMITTED", "PROCTOR")
  await writeAudit({ action: "terminate_note", entity: "Attempt", entityId: a.id, after: { note: req.body.note } })
  res.json({ status: "AUTO_SUBMITTED" })
})

const Reopen = z.object({ extraMinutes: z.number().int().min(0).max(180).default(0), note: z.string().trim().max(500).optional() }).strict()

proctorRouter.post("/attempts/:id/reopen", validate({ body: Reopen }), async (req, res) => {
  const { extraMinutes, note } = req.body as z.infer<typeof Reopen>
  const a = await load(String(req.params.id))
  if (a.status === "IN_PROGRESS") throw conflict("This attempt is still in progress")
  if (a.exam.resultsApprovedAt) throw conflict("Results for this exam are already published")
  const left = (a.pausedRemainingMs ?? 0) + extraMinutes * 60_000
  if (left <= 0) throw badRequest("No time was left on this attempt. Add extra minutes to reopen it.")

  await prisma.attempt.update({
    where: { id: a.id },
    data: {
      status: "IN_PROGRESS",
      submittedAt: null,
      endReason: null,
      blockedAt: null,
      pausedRemainingMs: null,
      deadline: new Date(Date.now() + left),
      lastSeenAt: new Date(),
      reopenCount: { increment: 1 },
    },
  })
  await writeAudit({ action: "reopen", entity: "Attempt", entityId: a.id, after: { remainingMs: left, extraMinutes, note } })
  notifyStudent(a.id, { type: "reopened", remainingMs: left })
  notifyProctors(a.examId, { type: "status", attemptId: a.id, status: "IN_PROGRESS", blocked: false })
  res.json({ status: "IN_PROGRESS", remainingMs: left })
})

/** Evidence snapshot for a flagged event (JPEG). */
export const snapshotsRouter = Router()
snapshotsRouter.get("/:eventId", requireRole("ADMIN", "INVIGILATOR", "FACULTY"), async (req, res) => {
  const event = await rawPrisma.event.findUnique({ where: { id: String(req.params.eventId) }, select: { snapshot: true } })
  if (!event?.snapshot) throw notFound()
  res.setHeader("Content-Type", "image/jpeg")
  res.setHeader("Cache-Control", "private, max-age=3600")
  res.send(Buffer.from(event.snapshot))
})

/** The latest proctor note since the attempt was paused (kept in the audit log, so it survives reloads). */
export async function currentProctorNote(attemptId: string, since: Date) {
  const row = await rawPrisma.auditLog.findFirst({
    where: { entity: "Attempt", entityId: attemptId, action: { in: ["block", "proctor_message"] }, at: { gte: new Date(since.getTime() - 1000) } },
    orderBy: { id: "desc" },
  })
  const note = (row?.after as { note?: string } | null)?.note
  return note || null
}
