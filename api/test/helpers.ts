import request from "supertest"
import bcrypt from "bcryptjs"
import { createApp } from "../src/app.js"
import { rawPrisma } from "../src/lib/db.js"
import type { Role } from "../src/generated/prisma/client.js"

export const app = createApp()
export const db = rawPrisma
export const PASSWORD = "Password123!"
const hash = bcrypt.hashSync(PASSWORD, 4)

export async function resetDb() {
  await db.$executeRawUnsafe(`
    TRUNCATE "audit_log", "session", "Incident", "Event", "Result", "Answer", "Attempt", "Enrolment",
      "ExamQuestion", "Exam", "ImportBatch", "Option", "Question", "User" RESTART IDENTITY CASCADE`)
}

export async function makeUser(role: Role, email = `${role.toLowerCase()}-${Math.random().toString(36).slice(2, 8)}@t.local`) {
  return db.user.create({ data: { email, name: role, roles: [role], passwordHash: hash } })
}

/** Returns a supertest agent signed in as a new user with the given role. */
export async function signIn(role: Role) {
  const user = await makeUser(role)
  const agent = request.agent(app)
  const res = await agent.post("/api/auth/login").send({ email: user.email, password: PASSWORD })
  if (res.status !== 200) throw new Error(`login failed: ${res.status} ${JSON.stringify(res.body)}`)
  return { agent, user }
}

export async function makeQuestion(code: string, type: "SINGLE" | "MULTIPLE" | "DESCRIPTIVE", marks = 2, correct: number[] = [0]) {
  return db.question.create({
    data: {
      code, type, marks, text: `Question ${code}`, topic: code.split("-")[0], category: "Test",
      options: type === "DESCRIPTIVE" ? undefined : { create: ["A", "B", "C", "D"].map((t, i) => ({ text: t, isCorrect: correct.includes(i) })) },
    },
    include: { options: { orderBy: { text: "asc" } } },
  })
}

/** A published exam whose window is open now, with the given questions and students enrolled. */
export async function makeOpenExam(questionIds: string[], studentIds: string[], opts: { durationMin?: number; endsInMin?: number } = {}) {
  const creator = await makeUser("FACULTY")
  const now = Date.now()
  return db.exam.create({
    data: {
      title: "Open exam",
      startTime: new Date(now - 60_000),
      endTime: new Date(now + (opts.endsInMin ?? 120) * 60_000),
      durationMin: opts.durationMin ?? 30,
      status: "PUBLISHED",
      createdById: creator.id,
      questions: { create: questionIds.map((questionId, order) => ({ questionId, order })) },
      enrolments: { create: studentIds.map((userId) => ({ userId })) },
    },
  })
}
