import { beforeEach, describe, expect, it } from "vitest"
import { db, makeOpenExam, makeQuestion, resetDb, signIn } from "./helpers.js"

beforeEach(resetDb)

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 0xff, 0xd9]).toString("base64")
const phone = { device: "PHONE", label: "cell phone", confidence: 0.82, box: [0.6, 0.5, 0.15, 0.3] }
const tablet = { device: "TABLET", label: "cell phone", confidence: 0.71, box: [0.5, 0.45, 0.35, 0.4] }

async function writing() {
  const q = await makeQuestion("G-1", "SINGLE", 2, [0])
  const s = await signIn("STUDENT")
  const exam = await makeOpenExam([q.id], [s.user.id])
  const attemptId = (await s.agent.post(`/api/student/exams/${exam.id}/start`)).body.attemptId as string
  return { s, exam, attemptId }
}

const detect = (agent: any, attemptId: string, body: object) => agent.post(`/api/student/attempts/${attemptId}/detections`).send(body)

describe("AI gadget detection events", () => {
  it("stores the device, confidence and annotated camera frame, and scores 5 points each", async () => {
    const { s, attemptId } = await writing()
    expect((await detect(s.agent, attemptId, { type: "GADGET_DETECTED", detail: phone, snapshot: JPEG })).status).toBe(200)
    const event = await db.event.findFirstOrThrow({ where: { attemptId } })
    expect(event).toMatchObject({ type: "GADGET_DETECTED", detail: phone })
    expect(event.snapshot?.length).toBeGreaterThan(4)

    const inv = await signIn("INVIGILATOR")
    const detail = (await inv.agent.get(`/api/review/attempts/${attemptId}`)).body
    expect(detail.activity).toMatchObject({ score: 5, counts: { GADGET_DETECTED: 1 } })
    expect(detail.events[0]).toMatchObject({ type: "GADGET_DETECTED", detail: phone, hasSnapshot: true })
  })

  it("two gadget sightings reach the incident threshold (10) for human review", async () => {
    const { s, attemptId } = await writing()
    await detect(s.agent, attemptId, { type: "GADGET_DETECTED", detail: phone }).expect(200)
    expect(await db.incident.count()).toBe(0)
    await detect(s.agent, attemptId, { type: "GADGET_DETECTED", detail: tablet }).expect(200)
    const incident = await db.incident.findUniqueOrThrow({ where: { attemptId } })
    expect(incident).toMatchObject({ score: 10, decision: null })
    // Advisory only: the attempt keeps running (FR-21).
    expect((await db.attempt.findUniqueOrThrow({ where: { id: attemptId } })).status).toBe("IN_PROGRESS")
  })

  it("validates the detail: required for gadgets, known device kinds only, fractions in 0..1", async () => {
    const { s, attemptId } = await writing()
    expect((await detect(s.agent, attemptId, { type: "GADGET_DETECTED" })).status).toBe(400)
    expect((await detect(s.agent, attemptId, { type: "GADGET_DETECTED", detail: { ...phone, device: "TOASTER" } })).status).toBe(400)
    expect((await detect(s.agent, attemptId, { type: "GADGET_DETECTED", detail: { ...phone, confidence: 3 } })).status).toBe(400)
    expect((await detect(s.agent, attemptId, { type: "GADGET_DETECTED", detail: { ...phone, box: [0, 0, 2, 1] } })).status).toBe(400)
    expect((await detect(s.agent, attemptId, { type: "GADGET_DETECTED", detail: phone, snapshot: Buffer.from("not a jpeg").toString("base64") })).status).toBe(400)
    expect(await db.event.count()).toBe(0)
  })

  it("a student cannot log events against someone else's attempt", async () => {
    const { attemptId } = await writing()
    const other = await signIn("STUDENT")
    expect((await detect(other.agent, attemptId, { type: "GADGET_DETECTED", detail: phone })).status).toBe(403)
  })
})

describe("gadget evidence log", () => {
  it("lists every sighting with student, exam, device and snapshot; filters by device and exam", async () => {
    const { s, exam, attemptId } = await writing()
    await detect(s.agent, attemptId, { type: "GADGET_DETECTED", detail: phone, snapshot: JPEG })
    await detect(s.agent, attemptId, { type: "GADGET_DETECTED", detail: tablet, snapshot: JPEG })
    await detect(s.agent, attemptId, { type: "NO_FACE" })

    const inv = await signIn("INVIGILATOR")
    const all = (await inv.agent.get("/api/evidence")).body
    expect(all.items).toHaveLength(2)
    expect(all.byDevice).toMatchObject({ PHONE: 1, TABLET: 1, LAPTOP: 0, SCREEN: 0 })
    expect(all.items.find((i: any) => i.device === "TABLET")).toMatchObject({ deviceLabel: "Tablet / iPad", confidence: 0.71, hasSnapshot: true, attempt: { id: attemptId, exam: { id: exam.id } } })

    const phones = (await inv.agent.get("/api/evidence?device=PHONE")).body
    expect(phones.items).toHaveLength(1)
    expect(phones.items[0].deviceLabel).toBe("Mobile phone")
    expect((await inv.agent.get(`/api/evidence?examId=${exam.id}`)).body.items).toHaveLength(2)
    expect((await inv.agent.get("/api/evidence?device=FRIDGE")).status).toBe(400)

    const img = await inv.agent.get(`/api/snapshots/${phones.items[0].id}`)
    expect(img.headers["content-type"]).toBe("image/jpeg")
  })

  it("is open to admins and invigilators only", async () => {
    expect((await (await signIn("ADMIN")).agent.get("/api/evidence")).status).toBe(200)
    for (const role of ["STUDENT", "FACULTY", "EVALUATOR"] as const) {
      expect((await (await signIn(role)).agent.get("/api/evidence")).status).toBe(403)
    }
  })

  it("older phone-only detections still appear, as mobile phones", async () => {
    const { s, attemptId } = await writing()
    await detect(s.agent, attemptId, { type: "PHONE_DETECTED", snapshot: JPEG })
    const inv = await signIn("INVIGILATOR")
    const items = (await inv.agent.get("/api/evidence")).body.items
    expect(items[0]).toMatchObject({ device: "PHONE", deviceLabel: "Mobile phone", hasSnapshot: true })
  })
})
