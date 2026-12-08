import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"
import type { AddressInfo } from "node:net"
import type { Server } from "node:http"
import WebSocket from "ws"
import { attachLive } from "../src/live.js"
import { autoSubmitOverdue } from "../src/modules/attempts.js"
import { app, db, makeOpenExam, makeQuestion, resetDb, signIn } from "./helpers.js"

beforeEach(resetDb)

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 0xff, 0xd9]).toString("base64")

async function live() {
  const q = await makeQuestion("P-1", "SINGLE", 2, [1])
  const s = await signIn("STUDENT")
  const exam = await makeOpenExam([q.id], [s.user.id])
  const attemptId = (await s.agent.post(`/api/student/exams/${exam.id}/start`)).body.attemptId as string
  const inv = await signIn("INVIGILATOR")
  return { q, s, exam, attemptId, inv }
}

describe("detections", () => {
  it("records camera/mic detections with weights, keeps JPEG evidence, and serves it to staff only", async () => {
    const { s, attemptId, inv } = await live()
    await s.agent.post(`/api/student/attempts/${attemptId}/detections`).send({ type: "PHONE_DETECTED", snapshot: JPEG }).expect(200)
    await s.agent.post(`/api/student/attempts/${attemptId}/detections`).send({ type: "NO_FACE" }).expect(200)
    await s.agent.post(`/api/student/attempts/${attemptId}/detections`).send({ type: "TALKING" }).expect(200)

    const detail = (await inv.agent.get(`/api/review/attempts/${attemptId}`)).body
    expect(detail.activity).toMatchObject({ score: 5 + 3 + 1, counts: { PHONE_DETECTED: 1, NO_FACE: 1, TALKING: 1 } })
    const phone = detail.events.find((e: any) => e.type === "PHONE_DETECTED")
    expect(phone.hasSnapshot).toBe(true)

    const img = await inv.agent.get(`/api/snapshots/${phone.id}`)
    expect(img.status).toBe(200)
    expect(img.headers["content-type"]).toBe("image/jpeg")
    expect((await s.agent.get(`/api/snapshots/${phone.id}`)).status).toBe(403)
  })

  it("rejects non-JPEG snapshots and server-only signal types", async () => {
    const { s, attemptId } = await live()
    expect((await s.agent.post(`/api/student/attempts/${attemptId}/detections`).send({ type: "PHONE_DETECTED", snapshot: Buffer.from("hello").toString("base64") })).status).toBe(400)
    expect((await s.agent.post(`/api/student/attempts/${attemptId}/detections`).send({ type: "SECOND_SESSION" })).status).toBe(400)
  })

  it("a phone plus a face violation opens an incident (score reaches 10 with other flags)", async () => {
    const { s, attemptId } = await live()
    for (const type of ["PHONE_DETECTED", "MULTIPLE_FACES", "CAMERA_OFF"]) await s.agent.post(`/api/student/attempts/${attemptId}/detections`).send({ type })
    expect(await db.incident.count({ where: { attemptId } })).toBe(1)
  })
})

describe("proctor controls", () => {
  it("block pauses the attempt: saves get 423, the clock is frozen, and auto-submit skips it", async () => {
    const { q, s, attemptId, inv } = await live()
    const blocked = await inv.agent.post(`/api/proctor/attempts/${attemptId}/block`).send({ note: "Phone on desk" })
    expect(blocked.status).toBe(200)
    expect((await s.agent.put(`/api/student/attempts/${attemptId}/answers/${q.id}`).send({ value: q.options[1].id })).status).toBe(423)
    expect((await s.agent.post(`/api/student/attempts/${attemptId}/heartbeat`)).body.blocked).toBe(true)
    expect((await s.agent.get(`/api/student/attempts/${attemptId}`)).body.attempt.blocked).toBe(true)

    await db.attempt.update({ where: { id: attemptId }, data: { deadline: new Date(Date.now() - 1000) } })
    expect(await autoSubmitOverdue()).toBe(0)
  })

  it("unblock resumes with the same time left", async () => {
    const { q, s, attemptId, inv } = await live()
    const { remainingMs } = (await inv.agent.post(`/api/proctor/attempts/${attemptId}/block`).send({})).body
    await new Promise((r) => setTimeout(r, 300))
    const res = await inv.agent.post(`/api/proctor/attempts/${attemptId}/unblock`)
    expect(res.body.remainingMs).toBe(remainingMs)
    await s.agent.put(`/api/student/attempts/${attemptId}/answers/${q.id}`).send({ value: q.options[1].id }).expect(200)
  })

  it("terminate submits now; reopen restores the time that was left and keeps every warning", async () => {
    const { q, s, attemptId, inv } = await live()
    await s.agent.post(`/api/student/attempts/${attemptId}/events`).send({ types: ["TAB_SWITCH", "COPY"] })
    await inv.agent.post(`/api/proctor/attempts/${attemptId}/terminate`).send({ note: "Testing" }).expect(200)
    let a = await db.attempt.findUniqueOrThrow({ where: { id: attemptId } })
    expect(a).toMatchObject({ status: "AUTO_SUBMITTED", endReason: "PROCTOR" })
    expect(a.pausedRemainingMs).toBeGreaterThan(29 * 60_000)

    const reopened = await inv.agent.post(`/api/proctor/attempts/${attemptId}/reopen`).send({})
    expect(reopened.status).toBe(200)
    a = await db.attempt.findUniqueOrThrow({ where: { id: attemptId } })
    expect(a).toMatchObject({ status: "IN_PROGRESS", reopenCount: 1, endReason: null, submittedAt: null })

    const view = (await s.agent.get(`/api/student/attempts/${attemptId}`)).body
    expect(view.warnings).toEqual({ TAB_SWITCH: 1, COPY: 1 })
    await s.agent.put(`/api/student/attempts/${attemptId}/answers/${q.id}`).send({ value: q.options[1].id }).expect(200)
    await s.agent.post(`/api/student/attempts/${attemptId}/submit`).expect(200)
    expect(Number((await db.result.findUniqueOrThrow({ where: { attemptId } })).total)).toBe(2)
  })

  it("reopening a timed-out attempt needs extra minutes", async () => {
    const { s, attemptId, inv } = await live()
    await db.attempt.update({ where: { id: attemptId }, data: { deadline: new Date(Date.now() - 1000) } })
    await autoSubmitOverdue()
    expect((await inv.agent.post(`/api/proctor/attempts/${attemptId}/reopen`).send({})).status).toBe(400)
    const res = await inv.agent.post(`/api/proctor/attempts/${attemptId}/reopen`).send({ extraMinutes: 10 })
    expect(res.body.remainingMs).toBe(600_000)
    expect((await s.agent.get(`/api/student/attempts/${attemptId}`)).body.attempt.status).toBe("IN_PROGRESS")
  })

  it("cannot reopen after results are published; students and faculty cannot use controls", async () => {
    const { exam, s, attemptId, inv } = await live()
    await s.agent.post(`/api/student/attempts/${attemptId}/submit`).expect(200)
    const fac = await signIn("FACULTY")
    expect((await fac.agent.post(`/api/proctor/attempts/${attemptId}/reopen`).send({ extraMinutes: 5 })).status).toBe(403)
    expect((await s.agent.post(`/api/proctor/attempts/${attemptId}/block`).send({})).status).toBe(403)
    await db.exam.update({ where: { id: exam.id }, data: { resultsApprovedAt: new Date() } })
    expect((await inv.agent.post(`/api/proctor/attempts/${attemptId}/reopen`).send({ extraMinutes: 5 })).status).toBe(409)
  })

  it("every control is audited", async () => {
    const { attemptId, inv } = await live()
    await inv.agent.post(`/api/proctor/attempts/${attemptId}/block`).send({})
    await inv.agent.post(`/api/proctor/attempts/${attemptId}/unblock`)
    await inv.agent.post(`/api/proctor/attempts/${attemptId}/terminate`).send({})
    await inv.agent.post(`/api/proctor/attempts/${attemptId}/reopen`).send({})
    const actions = (await db.auditLog.findMany({ where: { entityId: attemptId }, orderBy: { id: "asc" } })).map((r) => r.action)
    expect(actions).toEqual(expect.arrayContaining(["block", "unblock", "terminate", "reopen"]))
  })
})

describe("live hub (WebSocket)", () => {
  let server: Server
  let base: string
  beforeAll(async () => {
    server = app.listen(0)
    attachLive(server, app.locals.sessionMiddleware)
    base = `ws://127.0.0.1:${(server.address() as AddressInfo).port}/api/live`
  })
  afterAll(() => new Promise<void>((r) => server.close(() => r())))

  const cookieOf = async (agent: any) => {
    const res = await agent.get("/api/auth/me")
    return (res.request as any).cookies ?? ""
  }

  function connect(url: string, cookie: string) {
    const ws = new WebSocket(url, { headers: { cookie } })
    const inbox: any[] = []
    ws.on("message", (m) => inbox.push(JSON.parse(String(m))))
    const next = (type: string) =>
      new Promise<any>((resolve, reject) => {
        const t = setTimeout(() => reject(new Error(`timeout waiting for ${type}`)), 3000)
        const check = () => {
          const i = inbox.findIndex((m) => m.type === type)
          if (i >= 0) { clearTimeout(t); resolve(inbox.splice(i, 1)[0]) } else setTimeout(check, 20)
        }
        check()
      })
    return { ws, next, opened: new Promise<void>((res, rej) => { ws.on("open", () => res()); ws.on("error", rej); ws.on("unexpected-response", (_r, resp) => rej(new Error(String(resp.statusCode)))) }) }
  }

  it("relays watch + signalling between proctor and student, and pushes flags and control messages", async () => {
    const { s, exam, attemptId, inv } = await live()
    const sc = await cookieOf(s.agent)
    const pc = await cookieOf(inv.agent)

    const proctor = connect(`${base}?role=proctor&examId=${exam.id}`, pc)
    await proctor.opened
    await proctor.next("hello")
    const student = connect(`${base}?role=student&attemptId=${attemptId}`, sc)
    await student.opened
    const hello = await student.next("hello")
    expect((await proctor.next("presence")).online).toBe(true)

    proctor.ws.send(JSON.stringify({ type: "watch", attemptId }))
    const watch = await student.next("watch")
    student.ws.send(JSON.stringify({ type: "signal", to: watch.viewer, data: { sdp: "offer" } }))
    const sig = await proctor.next("signal")
    expect(sig).toMatchObject({ from: hello.id, attemptId, data: { sdp: "offer" } })

    await s.agent.post(`/api/student/attempts/${attemptId}/detections`).send({ type: "PHONE_DETECTED" })
    const flags = await proctor.next("flags")
    expect(flags).toMatchObject({ attemptId, events: ["PHONE_DETECTED"], activity: { score: 5 } })

    await inv.agent.post(`/api/proctor/attempts/${attemptId}/block`).send({ note: "Look at the camera" })
    expect(await student.next("blocked")).toMatchObject({ note: "Look at the camera" })
    await inv.agent.post(`/api/proctor/attempts/${attemptId}/unblock`)
    await student.next("unblocked")

    student.ws.close()
    expect((await proctor.next("presence")).online).toBe(false)
    proctor.ws.close()
  })

  it("refuses students on someone else's attempt, students as proctors, and foreign origins", async () => {
    const { exam, attemptId } = await live()
    const other = await signIn("STUDENT")
    const oc = await cookieOf(other.agent)
    await expect(connect(`${base}?role=student&attemptId=${attemptId}`, oc).opened).rejects.toThrow("403")
    await expect(connect(`${base}?role=proctor&examId=${exam.id}`, oc).opened).rejects.toThrow("403")
    const evil = new WebSocket(`${base}?role=proctor&examId=${exam.id}`, { headers: { cookie: oc, origin: "https://evil.example" } })
    await expect(new Promise((res, rej) => { evil.on("open", res); evil.on("error", rej) })).rejects.toBeTruthy()
  })
})

describe("proctor messages", () => {
  it("keeps the pause note for the student across reloads and lets the proctor send more messages", async () => {
    const { s, attemptId, inv } = await live()
    await inv.agent.post(`/api/proctor/attempts/${attemptId}/block`).send({})
    expect((await s.agent.get(`/api/student/attempts/${attemptId}`)).body.attempt.blockNote).toBeNull()
    await inv.agent.post(`/api/proctor/attempts/${attemptId}/message`).send({ note: "Show your desk to the camera" }).expect(200)
    expect((await s.agent.get(`/api/student/attempts/${attemptId}`)).body.attempt.blockNote).toBe("Show your desk to the camera")
    expect((await s.agent.post(`/api/student/attempts/${attemptId}/heartbeat`)).body.note).toBe("Show your desk to the camera")
    expect((await inv.agent.post(`/api/proctor/attempts/${attemptId}/message`).send({ note: "" })).status).toBe(400)
    await inv.agent.post(`/api/proctor/attempts/${attemptId}/unblock`).expect(200)
    expect((await s.agent.get(`/api/student/attempts/${attemptId}`)).body.attempt.blockNote).toBeNull()
  })

  it("a note given with Block is shown immediately", async () => {
    const { s, attemptId, inv } = await live()
    await inv.agent.post(`/api/proctor/attempts/${attemptId}/block`).send({ note: "Phone on desk" })
    expect((await s.agent.get(`/api/student/attempts/${attemptId}`)).body.attempt.blockNote).toBe("Phone on desk")
  })
})
