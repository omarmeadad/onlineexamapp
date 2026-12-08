import { Router } from "express"
import { z } from "zod"
import { prisma } from "../lib/db.js"
import { q, validate } from "../lib/http.js"
import { requireRole } from "../middleware/security.js"
import { GADGET_LABEL, GADGETS, type Gadget } from "./monitoring.js"

/**
 * Gadget evidence log: every phone / tablet / laptop / second screen the AI detector saw
 * on a student's camera, with the annotated camera frame captured at that moment.
 */
export const evidenceRouter = Router()
evidenceRouter.use(requireRole("ADMIN", "INVIGILATOR"))

const Filter = z.object({
  examId: z.string().uuid().optional(),
  device: z.enum(GADGETS).optional(),
})

evidenceRouter.get("/", validate({ query: Filter }), async (req, res) => {
  const f = q(req, Filter)
  const events = await prisma.event.findMany({
    where: {
      type: { in: ["GADGET_DETECTED", "PHONE_DETECTED"] },
      ...(f.examId ? { attempt: { examId: f.examId } } : {}),
      ...(f.device ? { detail: { path: ["device"], equals: f.device } } : {}),
    },
    select: {
      id: true,
      type: true,
      occurredAt: true,
      detail: true,
      attempt: {
        select: {
          id: true,
          status: true,
          exam: { select: { id: true, title: true } },
          user: { select: { name: true, email: true, batch: true } },
          incident: { select: { decision: true, reviewedAt: true } },
        },
      },
    },
    orderBy: { occurredAt: "desc" },
    take: 500,
  })
  const ids = events.map((e) => e.id)
  const withImg = ids.length ? await prisma.$queryRaw<{ id: string }[]>`SELECT id FROM "Event" WHERE id = ANY(${ids}) AND snapshot IS NOT NULL` : []
  const has = new Set(withImg.map((r) => r.id))

  const items = events.map((e) => {
    // Older phone-only detections have no detail; they were always phones.
    const d = (e.detail ?? { device: "PHONE", label: "cell phone" }) as { device: Gadget; label?: string; confidence?: number; box?: number[] }
    return {
      id: e.id,
      occurredAt: e.occurredAt,
      device: d.device,
      deviceLabel: GADGET_LABEL[d.device] ?? d.device,
      modelLabel: d.label ?? null,
      confidence: d.confidence ?? null,
      hasSnapshot: has.has(e.id),
      attempt: e.attempt,
    }
  })
  const byDevice = Object.fromEntries(GADGETS.map((g) => [g, items.filter((i) => i.device === g).length]))
  const exams = await prisma.exam.findMany({ where: { status: "PUBLISHED" }, select: { id: true, title: true }, orderBy: { startTime: "desc" } })
  res.json({ items, byDevice, labels: GADGET_LABEL, exams })
})
