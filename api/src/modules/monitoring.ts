import { Router } from "express"
import { z } from "zod"
import type { EventType } from "../generated/prisma/client.js"
import { prisma, rawPrisma } from "../lib/db.js"
import { badRequest, notFound, validate } from "../lib/http.js"
import { currentUser, requireRole } from "../middleware/security.js"
import { notifyProctors } from "../live.js"

/**
 * Suspicion score S = Σ w_i · n_i (Table 14). Defaults are fixed in code for the pilot;
 * the weights in force are copied into every incident so each score can be explained later.
 * The score is advisory only: nothing in this module changes a result or attempt status (FR-21).
 */
export const WEIGHTS: Record<EventType, number> = {
  TAB_SWITCH: 3,
  FULLSCREEN_EXIT: 2,
  COPY: 2,
  PASTE: 2,
  RIGHT_CLICK: 1,
  REFRESH: 1,
  RECONNECT: 1,
  SECOND_SESSION: 5,
  // On-device camera / mic detection and device checks
  PHONE_DETECTED: 5, // legacy rows (before gadget detection); new detections use GADGET_DETECTED
  GADGET_DETECTED: 5, // phone, tablet, laptop or second screen seen by the camera (AI object detector)
  NO_FACE: 3,
  MULTIPLE_FACES: 3,
  LOOKING_AWAY: 1,
  TALKING: 1,
  CAMERA_OFF: 3,
  MIC_OFF: 3,
  SCREEN_SHARE_STOPPED: 3,
}
export const THRESHOLD = 10

/** Signals the student's browser may report. RECONNECT and SECOND_SESSION are only ever recorded by the server. */
export const BROWSER_EVENTS = [
  "TAB_SWITCH", "FULLSCREEN_EXIT", "COPY", "PASTE", "RIGHT_CLICK", "REFRESH",
  "PHONE_DETECTED", "GADGET_DETECTED", "NO_FACE", "MULTIPLE_FACES", "LOOKING_AWAY", "TALKING",
  "CAMERA_OFF", "MIC_OFF", "SCREEN_SHARE_STOPPED",
] as const
/** Detections that may carry a camera snapshot as evidence. */
export const SNAPSHOT_EVENTS = ["PHONE_DETECTED", "GADGET_DETECTED", "NO_FACE", "MULTIPLE_FACES"] as const

/** Kinds of device the gadget detector reports (see web/src/proctor/gadgets.ts). */
export const GADGETS = ["PHONE", "TABLET", "LAPTOP", "SCREEN"] as const
export type Gadget = (typeof GADGETS)[number]
export const GADGET_LABEL: Record<Gadget, string> = { PHONE: "Mobile phone", TABLET: "Tablet / iPad", LAPTOP: "Laptop", SCREEN: "Second screen" }

export function suspicionScore(counts: Partial<Record<EventType, number>>) {
  return Object.entries(counts).reduce((s, [type, n]) => s + WEIGHTS[type as EventType] * (n ?? 0), 0)
}

/** Event counts and suspicion score for each attempt (shown even when no incident was opened). */
export async function activityFor(attemptIds: string[]) {
  const map = new Map<string, { counts: Partial<Record<EventType, number>>; score: number }>()
  if (attemptIds.length === 0) return map
  const grouped = await rawPrisma.event.groupBy({ by: ["attemptId", "type"], where: { attemptId: { in: attemptIds } }, _count: true })
  for (const g of grouped) {
    const entry = map.get(g.attemptId) ?? { counts: {}, score: 0 }
    entry.counts[g.type] = g._count
    map.set(g.attemptId, entry)
  }
  for (const entry of map.values()) entry.score = suspicionScore(entry.counts)
  return map
}

/** Adds hasSnapshot (without loading the image bytes) to timeline events. */
export async function withSnapshotFlags<E extends { id: string; type: string; occurredAt: Date; detail?: unknown }>(events: E[]) {
  if (!events.length) return []
  const withImg = await prisma.$queryRaw<{ id: string }[]>`SELECT id FROM "Event" WHERE id = ANY(${events.map((e) => e.id)}) AND snapshot IS NOT NULL`
  const has = new Set(withImg.map((r) => r.id))
  return events.map((e) => ({ id: e.id, type: e.type, occurredAt: e.occurredAt, detail: e.detail ?? null, hasSnapshot: has.has(e.id) }))
}

export async function recordEvents(attemptId: string, types: EventType[], snapshot?: Uint8Array<ArrayBuffer>, detail?: Record<string, unknown>) {
  if (types.length === 0) return
  let eventId: string | undefined
  if (types.length === 1) {
    const e = await rawPrisma.event.create({ data: { attemptId, type: types[0], snapshot, detail: detail as any }, select: { id: true } })
    eventId = e.id
  } else {
    await rawPrisma.event.createMany({ data: types.map((type, i) => ({ attemptId, type, snapshot: i === 0 ? snapshot : undefined, detail: i === 0 ? (detail as any) : undefined })) })
  }
  const incident = await evaluateIncident(attemptId)
  // Live feed for proctors watching this exam.
  const attempt = await rawPrisma.attempt.findUnique({ where: { id: attemptId }, select: { examId: true } })
  if (attempt) {
    const activity = (await activityFor([attemptId])).get(attemptId)
    notifyProctors(attempt.examId, { type: "flags", attemptId, events: types, at: new Date(), activity, incident: !!incident, eventId, detail, hasSnapshot: !!snapshot })
  }
}

/** Creates one incident per attempt when the score first reaches the threshold; later events update its counts. */
export async function evaluateIncident(attemptId: string) {
  const grouped = await rawPrisma.event.groupBy({ by: ["type"], where: { attemptId }, _count: true })
  const counts = Object.fromEntries(grouped.map((g) => [g.type, g._count])) as Partial<Record<EventType, number>>
  const score = suspicionScore(counts)
  if (score < THRESHOLD) return null

  const existing = await rawPrisma.incident.findUnique({ where: { attemptId } })
  if (existing) {
    return rawPrisma.incident.update({ where: { attemptId }, data: { score, counts } })
  }
  try {
    return await prisma.incident.create({ data: { attemptId, score, threshold: THRESHOLD, weights: WEIGHTS, counts } })
  } catch (e) {
    if ((e as any)?.code === "P2002") return null // created concurrently
    throw e
  }
}

/** Called on student login: another live session for the same student is a server-side signal. */
export async function recordSecondSession(userId: string, currentSid: string) {
  const rows = await rawPrisma.$queryRaw<{ n: bigint }[]>`
    SELECT count(*) AS n FROM "session"
    WHERE sess->'user'->>'id' = ${userId} AND sid <> ${currentSid} AND expire > now()`
  if (Number(rows[0]?.n ?? 0) === 0) return
  const attempts = await rawPrisma.attempt.findMany({ where: { userId, status: "IN_PROGRESS" }, select: { id: true } })
  for (const a of attempts) await recordEvents(a.id, ["SECOND_SESSION"])
}

// ---------- Invigilator routes ----------

export const incidentsRouter = Router()
incidentsRouter.use(requireRole("INVIGILATOR", "ADMIN"))

incidentsRouter.get("/", async (_req, res) => {
  const incidents = await prisma.incident.findMany({
    include: { attempt: { select: { id: true, status: true, exam: { select: { title: true } }, user: { select: { name: true, email: true } } } } },
    orderBy: [{ reviewedAt: { sort: "asc", nulls: "first" } }, { score: "desc" }],
  })
  res.json({ incidents })
})

incidentsRouter.get("/:attemptId", async (req, res) => {
  const attemptId = String(req.params.attemptId)
  const incident = await prisma.incident.findUnique({
    where: { attemptId },
    include: { attempt: { select: { id: true, status: true, startedAt: true, submittedAt: true, exam: { select: { title: true } }, user: { select: { name: true, email: true } } } } },
  })
  if (!incident) throw notFound()
  const events = await prisma.event.findMany({ where: { attemptId }, orderBy: { occurredAt: "asc" }, select: { id: true, type: true, occurredAt: true, detail: true } })
  res.json({ incident, events: await withSnapshotFlags(events) })
})

const Decision = z
  .object({
    decision: z.enum(["NO_ACTION", "WARNING", "ESCALATED"]),
    note: z.string().trim().min(1, "A note is required").max(2000),
  })
  .strict()

/** Records the reviewer's decision. Any follow-up action is taken by staff, never automatically. */
incidentsRouter.post("/:attemptId/decision", validate({ body: Decision }), async (req, res) => {
  const body = req.body as z.infer<typeof Decision>
  const existing = await prisma.incident.findUnique({ where: { attemptId: String(req.params.attemptId) } })
  if (!existing) throw notFound()
  if (existing.reviewedAt) throw badRequest("This incident has already been reviewed")
  const incident = await prisma.incident.update({
    where: { attemptId: existing.attemptId },
    data: { ...body, reviewerId: currentUser(req).id, reviewedAt: new Date() },
  })
  res.json({ incident })
})
