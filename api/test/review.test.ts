import { beforeEach, describe, expect, it } from "vitest"
import { phaseOf } from "../src/modules/overview.js"
import { db, makeOpenExam, makeQuestion, resetDb, signIn } from "./helpers.js"

beforeEach(resetDb)

describe("exam lifecycle", () => {
  const h = (n: number) => new Date(Date.now() + n * 3600_000)
  it("derives the phase from status, window and approval", () => {
    expect(phaseOf({ status: "DRAFT", startTime: h(-1), endTime: h(1), resultsApprovedAt: null })).toBe("DRAFT")
    expect(phaseOf({ status: "PUBLISHED", startTime: h(1), endTime: h(2), resultsApprovedAt: null })).toBe("SCHEDULED")
    expect(phaseOf({ status: "PUBLISHED", startTime: h(-1), endTime: h(1), resultsApprovedAt: null })).toBe("LIVE")
    expect(phaseOf({ status: "PUBLISHED", startTime: h(-2), endTime: h(-1), resultsApprovedAt: null })).toBe("MARKING")
    expect(phaseOf({ status: "PUBLISHED", startTime: h(-2), endTime: h(-1), resultsApprovedAt: new Date() })).toBe("RESULTS")
  })
})

async function liveExamWithAttempt() {
  const single = await makeQuestion("V-1", "SINGLE", 2, [1])
  const desc = await makeQuestion("V-2", "DESCRIPTIVE", 5)
  const s = await signIn("STUDENT")
  await db.user.update({ where: { id: s.user.id }, data: { batch: "BSIT-A" } })
  const other = await signIn("STUDENT")
  const exam = await makeOpenExam([single.id, desc.id], [s.user.id, other.user.id])
  const attemptId = (await s.agent.post(`/api/student/exams/${exam.id}/start`)).body.attemptId
  await s.agent.put(`/api/student/attempts/${attemptId}/answers/${single.id}`).send({ value: single.options[0].id })
  await s.agent.put(`/api/student/attempts/${attemptId}/answers/${desc.id}`).send({ value: "Essay" })
  await s.agent.post(`/api/student/attempts/${attemptId}/events`).send({ types: ["TAB_SWITCH", "TAB_SWITCH", "COPY"] })
  return { exam, single, desc, s, other, attemptId }
}

describe("overview and summaries", () => {
  it("summarises each exam with phase, counts, max marks and marking progress", async () => {
    const { exam, s, attemptId } = await liveExamWithAttempt()
    const fac = await signIn("FACULTY")
    let row = (await fac.agent.get("/api/overview")).body.exams.find((e: any) => e.id === exam.id)
    expect(row).toMatchObject({ phase: "LIVE", enrolled: 2, started: 1, inProgress: 1, submitted: 0, maxMarks: 7, descriptiveQuestions: 1 })

    await s.agent.post(`/api/student/attempts/${attemptId}/submit`).expect(200)
    await db.exam.update({ where: { id: exam.id }, data: { endTime: new Date(Date.now() - 1000) } })
    row = (await fac.agent.get("/api/overview")).body.exams.find((e: any) => e.id === exam.id)
    expect(row).toMatchObject({ phase: "MARKING", submitted: 1, toMark: 1, marked: 0 })
  })

  it("students cannot read the overview", async () => {
    const { agent } = await signIn("STUDENT")
    expect((await agent.get("/api/overview")).status).toBe(403)
  })
})

describe("review: attempts list and detail", () => {
  it("lists attempts with activity even below the incident threshold, plus students who haven't started", async () => {
    const { exam, other } = await liveExamWithAttempt()
    const inv = await signIn("INVIGILATOR")
    const res = await inv.agent.get(`/api/review/exams/${exam.id}/attempts`)
    expect(res.status).toBe(200)
    expect(res.body.exam.maxMarks).toBe(7)
    const a = res.body.attempts[0]
    expect(a).toMatchObject({ status: "IN_PROGRESS", answered: 2, user: { batch: "BSIT-A" }, incident: null })
    expect(a.activity).toEqual({ counts: { TAB_SWITCH: 2, COPY: 1 }, score: 8 })
    expect(res.body.notStarted.map((u: any) => u.id)).toEqual([other.user.id])
  })

  it("attempt detail shows answers against the key, marks, and the timeline", async () => {
    const { attemptId, single, s } = await liveExamWithAttempt()
    await s.agent.post(`/api/student/attempts/${attemptId}/submit`).expect(200)
    const fac = await signIn("FACULTY")
    const res = await fac.agent.get(`/api/review/attempts/${attemptId}`)
    expect(res.status).toBe(200)
    expect(res.body.maxMarks).toBe(7)
    expect(res.body.result.total).toBe(0)
    const q1 = res.body.questions.find((q: any) => q.id === single.id)
    expect(q1.answer).toBe(single.options[0].id)
    expect(q1.mark).toBe(0)
    expect(q1.options.find((o: any) => o.isCorrect).id).toBe(single.options[1].id)
    expect(res.body.events).toHaveLength(3)
    expect(res.body.activity).toMatchObject({ score: 8, threshold: 10 })
  })

  it("students and evaluators cannot use review endpoints", async () => {
    const { attemptId, s } = await liveExamWithAttempt()
    expect((await s.agent.get(`/api/review/attempts/${attemptId}`)).status).toBe(403)
    const ev = await signIn("EVALUATOR")
    expect((await ev.agent.get(`/api/review/attempts/${attemptId}`)).status).toBe(403)
  })

  it("faculty can list students and enrol them", async () => {
    const { exam, other } = await liveExamWithAttempt()
    const fac = await signIn("FACULTY")
    const list = await fac.agent.get("/api/exams/enrolment/students")
    expect(list.body.students.length).toBeGreaterThanOrEqual(2)
    expect(Object.keys(list.body.students[0]).sort()).toEqual(["batch", "email", "id", "name"])
    const res = await fac.agent.put(`/api/exams/${exam.id}/enrolments`).send({ userIds: [other.user.id] })
    expect(res.status).toBe(200)
  })
})
