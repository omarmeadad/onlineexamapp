/** Demo data: one account per role, a small question bank and two exams. Safe to run twice. */
import "dotenv/config"
import { PrismaPg } from "@prisma/adapter-pg"
import bcrypt from "bcryptjs"
import { PrismaClient, type Role } from "../src/generated/prisma/client.js"
import { SEED_QUESTIONS } from "./seed-questions.js"

const slug = (s: string) => s.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "")

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL! }) })
const PASSWORD = process.env.SEED_PASSWORD ?? "Password123!"

const users: { email: string; name: string; roles: Role[]; batch?: string }[] = [
  { email: "admin@exam.local", name: "Aisha Admin", roles: ["ADMIN"] },
  { email: "faculty@exam.local", name: "Faris Faculty", roles: ["FACULTY"] },
  { email: "invigilator@exam.local", name: "Iman Invigilator", roles: ["INVIGILATOR"] },
  { email: "evaluator@exam.local", name: "Elias Evaluator", roles: ["EVALUATOR"] },
  { email: "student@exam.local", name: "Sara Student", roles: ["STUDENT"], batch: "BSIT-2026-A" },
  { email: "student2@exam.local", name: "Sami Student", roles: ["STUDENT"], batch: "BSIT-2026-A" },
  { email: "student3@exam.local", name: "Lina Haddad", roles: ["STUDENT"], batch: "BSIT-2026-A" },
  { email: "student4@exam.local", name: "Omar Khalil", roles: ["STUDENT"], batch: "BSIT-2026-B" },
  { email: "student5@exam.local", name: "Noor Saleh", roles: ["STUDENT"], batch: "BSIT-2026-B" },
  { email: "student6@exam.local", name: "Yousef Amin", roles: ["STUDENT"], batch: "BSIT-2026-B" },
]

// The demo exam uses only the original six questions; the rest are in the bank for building new exams.
const DEMO_EXAM_CODES = ["DB-001", "NET-001", "NET-002", "SEC-001", "SEC-002", "SEC-003"]

async function main() {
  const hash = await bcrypt.hash(PASSWORD, 12)
  for (const u of users) {
    await prisma.user.upsert({ where: { email: u.email }, update: {}, create: { ...u, passwordHash: hash } })
    // Backfill: students created before batches existed get their demo batch (never overwrites a set batch).
    if (u.batch) await prisma.user.updateMany({ where: { email: u.email, batch: null }, data: { batch: u.batch } })
  }
  for (const q of SEED_QUESTIONS) {
    const existing = await prisma.question.findUnique({ where: { code: q.code } })
    if (existing) {
      // Give older copies of the demo questions their curated tags (never overwrites tags someone edited).
      const autoTags = existing.tags.length === 0 || existing.tags.every((t) => [slug(existing.topic), slug(existing.category)].includes(t))
      if (autoTags && existing.tags.join() !== q.tags.join()) await prisma.question.update({ where: { id: existing.id }, data: { tags: q.tags } })
      continue
    }
    await prisma.question.create({
      data: {
        code: q.code, type: q.type, topic: q.topic, category: q.category, marks: q.marks, text: q.text,
        modelAnswer: q.modelAnswer, tags: q.tags,
        options: { create: q.options.map((text, i) => ({ text, isCorrect: q.correct.includes(i) })) },
      },
    })
  }

  const faculty = await prisma.user.findUniqueOrThrow({ where: { email: "faculty@exam.local" } })
  const students = await prisma.user.findMany({ where: { roles: { has: "STUDENT" } } })
  const all = await prisma.question.findMany({ where: { code: { in: DEMO_EXAM_CODES } }, orderBy: { code: "asc" } })

  if (!(await prisma.exam.findFirst({ where: { title: "Demo: Web Security Quiz" } }))) {
    const now = Date.now()
    await prisma.exam.create({
      data: {
        title: "Demo: Web Security Quiz",
        startTime: new Date(now - 10 * 60_000),
        endTime: new Date(now + 7 * 24 * 3600_000),
        durationMin: 30,
        status: "PUBLISHED",
        createdById: faculty.id,
        questions: { create: all.map((q, order) => ({ questionId: q.id, order })) },
        enrolments: { create: students.map((s) => ({ userId: s.id })) },
      },
    })
    await prisma.question.updateMany({ where: { id: { in: all.map((q) => q.id) } }, data: { locked: true } })
    await prisma.exam.create({
      data: {
        title: "Draft: Networking Midterm",
        startTime: new Date(now + 2 * 24 * 3600_000),
        endTime: new Date(now + 2 * 24 * 3600_000 + 2 * 3600_000),
        durationMin: 60,
        createdById: faculty.id,
      },
    })
  }
  console.log(`Seeded. Every demo account uses the password: ${PASSWORD}`)
}

main().finally(() => prisma.$disconnect())
