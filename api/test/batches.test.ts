import { beforeEach, describe, expect, it } from "vitest"
import { db, makeOpenExam, makeQuestion, makeUser, resetDb, signIn } from "./helpers.js"

beforeEach(resetDb)

async function student(batch: string | null, isActive = true) {
  const u = await makeUser("STUDENT")
  return db.user.update({ where: { id: u.id }, data: { batch, isActive } })
}

describe("student batches", () => {
  it("creates a student with a batch and lists batches with counts", async () => {
    const { agent } = await signIn("ADMIN")
    await agent.post("/api/users").send({ email: "a@t.local", name: "A", password: "Password-1", roles: ["STUDENT"], batch: "BSIT-A" }).expect(201)
    await student("BSIT-A")
    await student("BSIT-B")
    await student(null)
    const res = await agent.get("/api/users/batches")
    expect(res.body.batches).toEqual([{ name: "BSIT-A", students: 2 }, { name: "BSIT-B", students: 1 }])
  })

  it("moves a student to another batch, clears it with an empty string, and rejects odd names", async () => {
    const { agent } = await signIn("ADMIN")
    const s = await student("BSIT-A")
    expect((await agent.patch(`/api/users/${s.id}`).send({ batch: "BSIT-B" })).body.user.batch).toBe("BSIT-B")
    expect((await agent.patch(`/api/users/${s.id}`).send({ batch: "" })).body.user.batch).toBeNull()
    expect((await agent.patch(`/api/users/${s.id}`).send({ batch: "<script>" })).status).toBe(400)
  })

  it("renames a batch for all its students", async () => {
    const { agent } = await signIn("ADMIN")
    await student("Old")
    await student("Old")
    const res = await agent.patch("/api/users/batches/Old").send({ name: "New" })
    expect(res.body.renamed).toBe(2)
    expect(await db.user.count({ where: { batch: "New" } })).toBe(2)
    expect((await agent.patch("/api/users/batches/Missing").send({ name: "X" })).status).toBe(404)
  })

  it("non-admins cannot read or change batches", async () => {
    const { agent } = await signIn("FACULTY")
    expect((await agent.get("/api/users/batches")).status).toBe(403)
    expect((await agent.post("/api/users/import")).status).toBe(403)
  })
})

describe("bulk student upload", () => {
  it("creates students with the chosen batch unless a row names its own, and reports bad rows", async () => {
    await makeUser("STUDENT", "taken@t.local")
    const { agent } = await signIn("ADMIN")
    const csv = "name,email,batch\nAli,ali@t.local,\nBea,bea@t.local,BSIT-B\n,noname@t.local,\nCal,not-an-email,\nDup,taken@t.local,\nAli Again,ali@t.local,\n"
    const res = await agent
      .post("/api/users/import")
      .field("password", "Initial-123")
      .field("batch", "BSIT-A")
      .attach("file", Buffer.from(csv), { filename: "students.csv", contentType: "text/csv" })
    expect(res.status).toBe(201)
    expect(res.body.created).toBe(2)
    expect(res.body.errors.map((e: any) => e.row)).toEqual([4, 5, 6, 7])
    const ali = await db.user.findUniqueOrThrow({ where: { email: "ali@t.local" } })
    expect(ali).toMatchObject({ batch: "BSIT-A", roles: ["STUDENT"] })
    expect((await db.user.findUniqueOrThrow({ where: { email: "bea@t.local" } })).batch).toBe("BSIT-B")
  })

  it("requires an initial password of at least 8 characters", async () => {
    const { agent } = await signIn("ADMIN")
    const res = await agent.post("/api/users/import").field("password", "short").attach("file", Buffer.from("name,email\nA,a@t.local\n"), { filename: "s.csv", contentType: "text/csv" })
    expect(res.status).toBe(400)
  })
})

describe("checkbox enrolment", () => {
  it("sets the enrolled list exactly: adds ticked, removes unticked", async () => {
    const { agent } = await signIn("ADMIN")
    const [a, b, c] = [await student("A"), await student("A"), await student("B")]
    const exam = await makeOpenExam([], [a.id])

    const res = await agent.put(`/api/exams/${exam.id}/enrolments`).send({ userIds: [b.id, c.id] })
    expect(res.body).toMatchObject({ added: 2, removed: 1, keptStarted: [] })
    const ids = (await db.enrolment.findMany({ where: { examId: exam.id } })).map((e) => e.userId).sort()
    expect(ids).toEqual([b.id, c.id].sort())
    expect(await db.auditLog.count({ where: { action: "set_enrolment" } })).toBe(1)
  })

  it("never removes a student who already started the exam", async () => {
    const q = await makeQuestion("E-1", "SINGLE")
    const s = await signIn("STUDENT")
    const exam = await makeOpenExam([q.id], [s.user.id])
    await s.agent.post(`/api/student/exams/${exam.id}/start`).expect(201)

    const admin = await signIn("ADMIN")
    const res = await admin.agent.put(`/api/exams/${exam.id}/enrolments`).send({ userIds: [] })
    expect(res.body).toMatchObject({ removed: 0, keptStarted: [s.user.email] })
    expect(await db.enrolment.count({ where: { examId: exam.id } })).toBe(1)
  })

  it("only accepts active student accounts", async () => {
    const { agent } = await signIn("ADMIN")
    const inactive = await student("A", false)
    const faculty = await makeUser("FACULTY")
    const exam = await makeOpenExam([], [])
    expect((await agent.put(`/api/exams/${exam.id}/enrolments`).send({ userIds: [inactive.id] })).status).toBe(400)
    expect((await agent.put(`/api/exams/${exam.id}/enrolments`).send({ userIds: [faculty.id] })).status).toBe(400)
  })

  it("enrolment list and reports include the batch", async () => {
    const { agent } = await signIn("ADMIN")
    const s = await student("BSIT-A")
    const exam = await makeOpenExam([], [s.id])
    const list = await agent.get(`/api/exams/${exam.id}/enrolments`)
    expect(list.body.enrolments[0].batch).toBe("BSIT-A")
  })
})
