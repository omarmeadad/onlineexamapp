import { beforeEach, describe, expect, it } from "vitest"
import pg from "pg"
import { scoreObjective } from "../src/modules/scoring.js"
import { suspicionScore, THRESHOLD } from "../src/modules/monitoring.js"
import { db, makeOpenExam, makeQuestion, resetDb, signIn } from "./helpers.js"

beforeEach(resetDb)

describe("objective scoring (unit)", () => {
  const single = { id: "q", type: "SINGLE" as const, marks: 2, correctIds: ["b"] }
  const multi = { id: "q", type: "MULTIPLE" as const, marks: 3, correctIds: ["a", "c"] }
  it("single choice: full marks only on an exact match", () => {
    expect(scoreObjective(single, "b")).toBe(2)
    expect(scoreObjective(single, "a")).toBe(0)
    expect(scoreObjective(single, "")).toBe(0)
  })
  it("multiple choice: all or nothing", () => {
    expect(scoreObjective(multi, ["c", "a"])).toBe(3)
    expect(scoreObjective(multi, ["a"])).toBe(0)
    expect(scoreObjective(multi, ["a", "b", "c"])).toBe(0)
    expect(scoreObjective(multi, [])).toBe(0)
  })
  it("suspicion score is the weighted sum of event counts", () => {
    expect(suspicionScore({ TAB_SWITCH: 2, COPY: 1, RIGHT_CLICK: 1 })).toBe(3 * 2 + 2 + 1)
    expect(THRESHOLD).toBe(10)
  })
})

/** Two students sit an exam with one single, one multiple and one descriptive question. */
async function sitExam() {
  const single = await makeQuestion("R-1", "SINGLE", 2, [1])
  const multi = await makeQuestion("R-2", "MULTIPLE", 3, [0, 2])
  const desc = await makeQuestion("R-3", "DESCRIPTIVE", 5)
  const s1 = await signIn("STUDENT")
  const s2 = await signIn("STUDENT")
  const exam = await makeOpenExam([single.id, multi.id, desc.id], [s1.user.id, s2.user.id])
  const opt = (q: typeof single, i: number) => q.options[i].id

  const a1 = (await s1.agent.post(`/api/student/exams/${exam.id}/start`)).body.attemptId
  await s1.agent.put(`/api/student/attempts/${a1}/answers/${single.id}`).send({ value: opt(single, 1) }) // correct: 2
  await s1.agent.put(`/api/student/attempts/${a1}/answers/${multi.id}`).send({ value: [opt(multi, 2), opt(multi, 0)] }) // correct: 3
  await s1.agent.put(`/api/student/attempts/${a1}/answers/${desc.id}`).send({ value: "Answer one" })
  await s1.agent.post(`/api/student/attempts/${a1}/submit`).expect(200)

  const a2 = (await s2.agent.post(`/api/student/exams/${exam.id}/start`)).body.attemptId
  await s2.agent.put(`/api/student/attempts/${a2}/answers/${single.id}`).send({ value: opt(single, 0) }) // wrong: 0
  await s2.agent.put(`/api/student/attempts/${a2}/answers/${multi.id}`).send({ value: [opt(multi, 0)] }) // partial: 0
  await s2.agent.put(`/api/student/attempts/${a2}/answers/${desc.id}`).send({ value: "Answer two" })
  await s2.agent.post(`/api/student/attempts/${a2}/submit`).expect(200)

  return { exam, single, multi, desc, s1, s2, a1, a2 }
}

describe("evaluation and results", () => {
  it("TC-16 objective totals match the reference calculation", async () => {
    const { a1, a2 } = await sitExam()
    const r1 = await db.result.findUniqueOrThrow({ where: { attemptId: a1 } })
    const r2 = await db.result.findUniqueOrThrow({ where: { attemptId: a2 } })
    expect(Number(r1.objectiveTotal)).toBe(5)
    expect(Number(r2.objectiveTotal)).toBe(0)
    expect(r1.status).toBe("DRAFT")
  })

  it("TC-17 evaluator marks and comments update the total; marks cannot exceed the maximum", async () => {
    const { a1, desc } = await sitExam()
    const ev = await signIn("EVALUATOR")
    const list = await ev.agent.get(`/api/grading/exams/${(await db.attempt.findUniqueOrThrow({ where: { id: a1 } })).examId}`)
    expect(list.body.answers).toHaveLength(2)
    expect(JSON.stringify(list.body.answers)).not.toMatch(/email|name/)

    expect((await ev.agent.put(`/api/grading/attempts/${a1}/answers/${desc.id}`).send({ mark: 6 })).status).toBe(400)
    const res = await ev.agent.put(`/api/grading/attempts/${a1}/answers/${desc.id}`).send({ mark: 4, comment: "Good" })
    expect(res.status).toBe(200)
    expect(Number(res.body.total)).toBe(9)
    expect(await db.auditLog.count({ where: { action: "evaluate" } })).toBe(1)
  })

  it("TC-18 results stay hidden until approved; approval needs every descriptive answer marked", async () => {
    const { exam, desc, s1, a1, a2 } = await sitExam()
    expect((await s1.agent.get("/api/results/mine")).body.results).toHaveLength(0)

    const admin = await signIn("ADMIN")
    await db.exam.update({ where: { id: exam.id }, data: { endTime: new Date(Date.now() - 1000) } })
    const blocked = await admin.agent.post(`/api/results/exams/${exam.id}/approve`)
    expect(blocked.status).toBe(409)
    expect(blocked.body.error).toMatch(/descriptive/)

    const ev = await signIn("EVALUATOR")
    await ev.agent.put(`/api/grading/attempts/${a1}/answers/${desc.id}`).send({ mark: 4 }).expect(200)
    await ev.agent.put(`/api/grading/attempts/${a2}/answers/${desc.id}`).send({ mark: 1 }).expect(200)
    await admin.agent.post(`/api/results/exams/${exam.id}/approve`).expect(200)

    const mine = (await s1.agent.get("/api/results/mine")).body.results
    expect(mine).toHaveLength(1)
    expect(mine[0]).toMatchObject({ total: 9, max: 10 })
    expect((await ev.agent.put(`/api/grading/attempts/${a1}/answers/${desc.id}`).send({ mark: 5 })).status).toBe(409)
  })
})

describe("monitoring", () => {
  async function liveAttempt() {
    const q = await makeQuestion("M-1", "SINGLE")
    const s = await signIn("STUDENT")
    const exam = await makeOpenExam([q.id], [s.user.id])
    const attemptId = (await s.agent.post(`/api/student/exams/${exam.id}/start`)).body.attemptId
    return { ...s, attemptId }
  }

  it("TC-19 browser events are stored with type and server time", async () => {
    const { agent, attemptId } = await liveAttempt()
    await agent.post(`/api/student/attempts/${attemptId}/events`).send({ types: ["TAB_SWITCH", "FULLSCREEN_EXIT"] }).expect(200)
    const events = await db.event.findMany({ where: { attemptId } })
    expect(events.map((e) => e.type).sort()).toEqual(["FULLSCREEN_EXIT", "TAB_SWITCH"])
    expect(Math.abs(events[0].occurredAt.getTime() - Date.now())).toBeLessThan(10_000)
  })

  it("clients cannot report server-only signals", async () => {
    const { agent, attemptId } = await liveAttempt()
    expect((await agent.post(`/api/student/attempts/${attemptId}/events`).send({ types: ["SECOND_SESSION"] })).status).toBe(400)
  })

  it("TC-20 one incident is created at the threshold with the weights in force", async () => {
    const { agent, attemptId } = await liveAttempt()
    await agent.post(`/api/student/attempts/${attemptId}/events`).send({ types: ["TAB_SWITCH", "TAB_SWITCH", "COPY"] }) // 8
    expect(await db.incident.count()).toBe(0)
    await agent.post(`/api/student/attempts/${attemptId}/events`).send({ types: ["PASTE"] }) // 10
    await agent.post(`/api/student/attempts/${attemptId}/events`).send({ types: ["RIGHT_CLICK"] }) // 11
    const incidents = await db.incident.findMany()
    expect(incidents).toHaveLength(1)
    expect(incidents[0]).toMatchObject({ score: 11, threshold: 10 })
    expect((incidents[0].weights as any).TAB_SWITCH).toBe(3)
  })

  it("TC-21 an incident never changes the result or status; only a recorded decision closes it", async () => {
    const { agent, attemptId } = await liveAttempt()
    await agent.post(`/api/student/attempts/${attemptId}/events`).send({ types: Array(4).fill("TAB_SWITCH") })
    await agent.post(`/api/student/attempts/${attemptId}/submit`).expect(200)
    const before = await db.result.findUniqueOrThrow({ where: { attemptId } })
    const attempt = await db.attempt.findUniqueOrThrow({ where: { id: attemptId } })
    expect(attempt.status).toBe("SUBMITTED")

    const inv = await signIn("INVIGILATOR")
    expect((await inv.agent.post(`/api/incidents/${attemptId}/decision`).send({ decision: "WARNING", note: "" })).status).toBe(400)
    await inv.agent.post(`/api/incidents/${attemptId}/decision`).send({ decision: "WARNING", note: "Checked timeline" }).expect(200)

    const after = await db.result.findUniqueOrThrow({ where: { attemptId } })
    expect(after).toEqual(before)
    expect((await db.incident.findUniqueOrThrow({ where: { attemptId } })).reviewerId).toBe(inv.user.id)
  })

  it("a second login during an attempt records a SECOND_SESSION event", async () => {
    const { user, attemptId } = await liveAttempt()
    const { default: request } = await import("supertest")
    const { app, PASSWORD } = await import("./helpers.js")
    await request.agent(app).post("/api/auth/login").send({ email: user.email, password: PASSWORD }).expect(200)
    expect(await db.event.count({ where: { attemptId, type: "SECOND_SESSION" } })).toBe(1)
  })
})

describe("audit and reports", () => {
  it("TC-22 create, modify, publish and approve actions each write an audit row with before/after", async () => {
    const q = await makeQuestion("AU-1", "SINGLE")
    const { agent, user } = await signIn("FACULTY")
    const exam = (await agent.post("/api/exams").send({ title: "Audited", startTime: new Date(Date.now() + 3600_000), endTime: new Date(Date.now() + 7200_000), durationMin: 30 })).body.exam
    await agent.patch(`/api/exams/${exam.id}`).send({ title: "Audited 2" }).expect(200)
    await agent.put(`/api/exams/${exam.id}/questions`).send({ questionIds: [q.id] }).expect(200)
    await agent.post(`/api/exams/${exam.id}/publish`).expect(200)

    const rows = await db.auditLog.findMany({ where: { entity: "Exam", entityId: exam.id }, orderBy: { id: "asc" } })
    expect(rows.map((r) => r.action)).toEqual(["create", "update", "set_questions", "update"])
    expect(rows.every((r) => r.actorId === user.id)).toBe(true)
    expect((rows[1].before as any).title).toBe("Audited")
    expect((rows[1].after as any).title).toBe("Audited 2")
    expect((rows[3].after as any).status).toBe("PUBLISHED")
  })

  it("audit rows never contain password hashes", async () => {
    const admin = await signIn("ADMIN")
    await admin.agent.post("/api/users").send({ email: "new@t.local", name: "New", password: "Secret-123", roles: ["STUDENT"] }).expect(201)
    const row = await db.auditLog.findFirstOrThrow({ where: { entity: "User", action: "create" } })
    expect(JSON.stringify(row.after)).not.toMatch(/passwordHash|Secret-123/)
  })

  it("the runtime database role cannot update or delete audit rows", async () => {
    const admin = await signIn("ADMIN")
    expect(await db.auditLog.count()).toBeGreaterThan(0)
    void admin
    const url = new URL(process.env.DATABASE_URL!)
    url.username = "exam_app"
    url.password = "exam_app_test"
    const client = new pg.Client({ connectionString: url.toString() })
    await client.connect()
    try {
      await expect(client.query(`UPDATE audit_log SET action = 'tampered'`)).rejects.toThrow(/permission denied/)
      await expect(client.query(`DELETE FROM audit_log`)).rejects.toThrow(/permission denied/)
      const ok = await client.query(`INSERT INTO audit_log (action, entity) VALUES ('probe', 'Test') RETURNING id`)
      expect(ok.rowCount).toBe(1)
    } finally {
      await client.end()
    }
  })

  it("TC-23 exam and question reports match the data and export as CSV", async () => {
    const { exam, desc, a1, a2 } = await sitExam()
    const ev = await signIn("EVALUATOR")
    await ev.agent.put(`/api/grading/attempts/${a1}/answers/${desc.id}`).send({ mark: 4 })
    await ev.agent.put(`/api/grading/attempts/${a2}/answers/${desc.id}`).send({ mark: 1 })

    const fac = await signIn("FACULTY")
    const report = (await fac.agent.get(`/api/reports/exams/${exam.id}`)).body
    expect(report.summary).toMatchObject({ candidates: 2, average: 5, highest: 9, lowest: 1, passRate: 50 })

    const byQ = (await fac.agent.get(`/api/reports/exams/${exam.id}/questions`)).body.rows
    expect(byQ.find((r: any) => r.code === "R-1")).toMatchObject({ average: 1, full_marks_percent: 50 })
    const byTopic = (await fac.agent.get(`/api/reports/exams/${exam.id}/questions?groupBy=topic`)).body.rows
    expect(byTopic).toEqual([expect.objectContaining({ topic: "R", questions: 3, max_marks: 10, average: 5 })])

    const csv = await fac.agent.get(`/api/reports/exams/${exam.id}?format=csv`)
    expect(csv.headers["content-type"]).toMatch(/text\/csv/)
    expect(csv.text.split("\n")[0]).toBe("name,email,batch,status,objective,descriptive,total,percent,result_status,incident_score,incident_decision")
    expect(csv.text.split("\n")).toHaveLength(3)
  })
})
