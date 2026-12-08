import { beforeEach, describe, expect, it } from "vitest"
import { autoSubmitOverdue } from "../src/modules/attempts.js"
import { db, makeOpenExam, makeQuestion, resetDb, signIn } from "./helpers.js"

beforeEach(resetDb)

const hours = (h: number) => new Date(Date.now() + h * 3600_000).toISOString()

describe("exams and enrolment", () => {
  it("rejects an end time before the start time and a duration longer than the window", async () => {
    const { agent } = await signIn("FACULTY")
    expect((await agent.post("/api/exams").send({ title: "x", startTime: hours(2), endTime: hours(1), durationMin: 10 })).status).toBe(400)
    expect((await agent.post("/api/exams").send({ title: "x", startTime: hours(1), endTime: hours(2), durationMin: 90 })).status).toBe(400)
  })

  it("TC-08 publishing an exam with an empty question set is refused", async () => {
    const { agent } = await signIn("FACULTY")
    const exam = (await agent.post("/api/exams").send({ title: "Empty", startTime: hours(1), endTime: hours(3), durationMin: 60 })).body.exam
    const res = await agent.post(`/api/exams/${exam.id}/publish`)
    expect(res.status).toBe(400)
    expect(res.body.error).toMatch(/at least one question/)
  })

  it("publishes a valid exam, locks its questions, and blocks further edits", async () => {
    const q = await makeQuestion("P-1", "SINGLE")
    const { agent } = await signIn("FACULTY")
    const exam = (await agent.post("/api/exams").send({ title: "Ok", startTime: hours(1), endTime: hours(3), durationMin: 60 })).body.exam
    await agent.put(`/api/exams/${exam.id}/questions`).send({ questionIds: [q.id] }).expect(200)
    await agent.post(`/api/exams/${exam.id}/publish`).expect(200)
    expect((await db.question.findUniqueOrThrow({ where: { id: q.id } })).locked).toBe(true)
    expect((await agent.patch(`/api/exams/${exam.id}`).send({ title: "Changed" })).status).toBe(409)
  })

  it("TC-09 enrolling the same candidate twice is refused", async () => {
    const admin = await signIn("ADMIN")
    const student = await signIn("STUDENT")
    const exam = await makeOpenExam([], [])
    await admin.agent.post(`/api/exams/${exam.id}/enrolments`).send({ emails: [student.user.email] }).expect(201)
    const again = await admin.agent.post(`/api/exams/${exam.id}/enrolments`).send({ emails: [student.user.email] })
    expect(again.status).toBe(409)
    expect(await db.enrolment.count({ where: { examId: exam.id } })).toBe(1)
  })

  it("enrols from a CSV file and reports unknown emails", async () => {
    const admin = await signIn("ADMIN")
    const s = await signIn("STUDENT")
    const exam = await makeOpenExam([], [])
    const res = await admin.agent
      .post(`/api/exams/${exam.id}/enrolments`)
      .attach("file", Buffer.from(`email\n${s.user.email}\nnobody@t.local\n`), { filename: "students.csv", contentType: "text/csv" })
    expect(res.status).toBe(201)
    expect(res.body).toMatchObject({ added: 1, notFound: ["nobody@t.local"] })
  })
})

describe("exam attempts", () => {
  async function setup(opts?: { durationMin?: number; endsInMin?: number }) {
    const single = await makeQuestion("A-1", "SINGLE", 2, [1])
    const desc = await makeQuestion("A-2", "DESCRIPTIVE", 5)
    const { agent, user } = await signIn("STUDENT")
    const exam = await makeOpenExam([single.id, desc.id], [user.id], opts)
    const start = await agent.post(`/api/student/exams/${exam.id}/start`)
    return { agent, user, exam, single, desc, attemptId: start.body.attemptId as string, startStatus: start.status }
  }

  it("TC-10 starting before the window opens is refused", async () => {
    const { agent, user } = await signIn("STUDENT")
    const exam = await makeOpenExam([], [user.id])
    await db.exam.update({ where: { id: exam.id }, data: { startTime: new Date(Date.now() + 3600_000), endTime: new Date(Date.now() + 7200_000) } })
    expect((await agent.post(`/api/student/exams/${exam.id}/start`)).status).toBe(403)
  })

  it("students who are not enrolled cannot start", async () => {
    const { agent } = await signIn("STUDENT")
    const exam = await makeOpenExam([], [])
    expect((await agent.post(`/api/student/exams/${exam.id}/start`)).status).toBe(404)
  })

  it("deadline = min(start + duration, window end)", async () => {
    const { attemptId } = await setup({ durationMin: 60, endsInMin: 10 })
    const a = await db.attempt.findUniqueOrThrow({ where: { id: attemptId } })
    const minutesLeft = (a.deadline.getTime() - Date.now()) / 60_000
    expect(minutesLeft).toBeGreaterThan(9)
    expect(minutesLeft).toBeLessThanOrEqual(10)
  })

  it("never sends answer keys to the candidate", async () => {
    const { agent, attemptId } = await setup()
    const res = await agent.get(`/api/student/attempts/${attemptId}`)
    expect(res.status).toBe(200)
    expect(JSON.stringify(res.body)).not.toMatch(/isCorrect|modelAnswer/)
  })

  it("TC-11 an answer is saved and the save time returned", async () => {
    const { agent, attemptId, single } = await setup()
    const res = await agent.put(`/api/student/attempts/${attemptId}/answers/${single.id}`).send({ value: single.options[1].id })
    expect(res.status).toBe(200)
    expect(res.body.savedAt).toBeTruthy()
    expect(res.body.remainingMs).toBeGreaterThan(0)
  })

  it("rejects option ids that do not belong to the question", async () => {
    const { agent, attemptId, single } = await setup()
    const other = await makeQuestion("O-1", "SINGLE")
    expect((await agent.put(`/api/student/attempts/${attemptId}/answers/${single.id}`).send({ value: other.options[0].id })).status).toBe(400)
  })

  it("TC-12 reloading restores saved answers and remaining time; starting again resumes", async () => {
    const { agent, attemptId, single, desc, exam } = await setup()
    await agent.put(`/api/student/attempts/${attemptId}/answers/${single.id}`).send({ value: single.options[1].id })
    await agent.put(`/api/student/attempts/${attemptId}/answers/${desc.id}`).send({ value: "My essay" })
    const res = await agent.get(`/api/student/attempts/${attemptId}`)
    expect(res.body.answers).toEqual({ [single.id]: single.options[1].id, [desc.id]: "My essay" })
    expect(res.body.attempt.remainingMs).toBeGreaterThan(0)
    expect((await agent.post(`/api/student/exams/${exam.id}/start`)).body.attemptId).toBe(attemptId)
  })

  it("TC-13 activity after a long gap records a reconnection", async () => {
    const { agent, attemptId } = await setup()
    await db.attempt.update({ where: { id: attemptId }, data: { lastSeenAt: new Date(Date.now() - 90_000) } })
    await agent.post(`/api/student/attempts/${attemptId}/heartbeat`).expect(200)
    expect(await db.event.count({ where: { attemptId, type: "RECONNECT" } })).toBe(1)
  })

  it("TC-14 an answer sent after the deadline gets 409, auto-submits the attempt, and is audited", async () => {
    const { agent, attemptId, single } = await setup()
    await db.attempt.update({ where: { id: attemptId }, data: { deadline: new Date(Date.now() - 1000) } })
    const res = await agent.put(`/api/student/attempts/${attemptId}/answers/${single.id}`).send({ value: single.options[1].id })
    expect(res.status).toBe(409)
    expect((await db.attempt.findUniqueOrThrow({ where: { id: attemptId } })).status).toBe("AUTO_SUBMITTED")
    expect(await db.answer.count({ where: { attemptId } })).toBe(0)
    expect(await db.auditLog.count({ where: { entityId: attemptId, action: "late_request_rejected" } })).toBe(1)
  })

  it("TC-15 the scheduled job auto-submits attempts past their deadline", async () => {
    const { attemptId } = await setup()
    await db.attempt.update({ where: { id: attemptId }, data: { deadline: new Date(Date.now() - 1000) } })
    expect(await autoSubmitOverdue()).toBe(1)
    const a = await db.attempt.findUniqueOrThrow({ where: { id: attemptId }, include: { result: true } })
    expect(a.status).toBe("AUTO_SUBMITTED")
    expect(a.result).not.toBeNull()
    expect(await autoSubmitOverdue()).toBe(0)
  })

  it("a student cannot read or write another student's attempt", async () => {
    const { attemptId, single } = await setup()
    const other = await signIn("STUDENT")
    expect((await other.agent.get(`/api/student/attempts/${attemptId}`)).status).toBe(403)
    expect((await other.agent.put(`/api/student/attempts/${attemptId}/answers/${single.id}`).send({ value: "x" })).status).toBe(403)
  })

  it("submitting twice is refused", async () => {
    const { agent, attemptId } = await setup()
    await agent.post(`/api/student/attempts/${attemptId}/submit`).expect(200)
    expect((await agent.post(`/api/student/attempts/${attemptId}/submit`)).status).toBe(409)
  })
})
