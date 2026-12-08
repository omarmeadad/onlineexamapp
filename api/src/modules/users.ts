import { Router } from "express"
import multer from "multer"
import { parse as parseCsv } from "csv-parse/sync"
import { z } from "zod"
import { prisma, rawPrisma, writeAudit } from "../lib/db.js"
import { badRequest, notFound, validate } from "../lib/http.js"
import { requireRole } from "../middleware/security.js"
import { endSessionsFor, hashPassword } from "./auth.js"

export const usersRouter = Router()
usersRouter.use(requireRole("ADMIN"))

const RoleEnum = z.enum(["ADMIN", "FACULTY", "INVIGILATOR", "EVALUATOR", "STUDENT"])
const publicFields = { id: true, email: true, name: true, roles: true, batch: true, isActive: true, lockedUntil: true, createdAt: true }

/** Batch names: trimmed, 1-60 chars. An empty string clears the batch. */
const Batch = z
  .string()
  .trim()
  .max(60)
  .regex(/^[\w .\-/]*$/, "batch may contain letters, digits, spaces and . - _ /")
  .transform((b) => b || null)

const CreateUser = z
  .object({
    email: z.string().email().max(254).transform((e) => e.toLowerCase()),
    name: z.string().trim().min(1).max(120),
    password: z.string().min(8).max(200),
    roles: z.array(RoleEnum).min(1),
    batch: Batch.nullable().optional(),
  })
  .strict()

const UpdateUser = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    password: z.string().min(8).max(200).optional(),
    roles: z.array(RoleEnum).min(1).optional(),
    batch: Batch.nullable().optional(),
    isActive: z.boolean().optional(),
  })
  .strict()

usersRouter.get("/", async (_req, res) => {
  const users = await prisma.user.findMany({ select: publicFields, orderBy: [{ batch: "asc" }, { name: "asc" }] })
  res.json({ users })
})

/** Distinct student batches with member counts (used by dropdowns and the Students page). */
usersRouter.get("/batches", async (_req, res) => {
  const rows = await prisma.user.groupBy({
    by: ["batch"],
    where: { roles: { has: "STUDENT" }, batch: { not: null } },
    _count: { _all: true },
    orderBy: { batch: "asc" },
  })
  res.json({ batches: rows.map((r) => ({ name: r.batch!, students: r._count._all })) })
})

usersRouter.post("/", validate({ body: CreateUser }), async (req, res) => {
  const { password, ...data } = req.body as z.infer<typeof CreateUser>
  const user = await prisma.user.create({
    data: { ...data, passwordHash: await hashPassword(password) },
    select: publicFields,
  })
  res.status(201).json({ user })
})

/** Renames a batch for every student in it. */
usersRouter.patch("/batches/:name", validate({ body: z.object({ name: Batch }).strict() }), async (req, res) => {
  const from = String(req.params.name)
  const to = (req.body as { name: string | null }).name
  if (!to) throw badRequest("New batch name is required")
  const result = await prisma.user.updateMany({ where: { batch: from }, data: { batch: to } })
  if (result.count === 0) throw notFound("Batch not found")
  res.json({ renamed: result.count })
})

usersRouter.patch("/:id", validate({ body: UpdateUser }), async (req, res) => {
  const { password, ...data } = req.body as z.infer<typeof UpdateUser>
  const user = await prisma.user.update({
    where: { id: String(req.params.id) },
    data: {
      ...data,
      ...(password ? { passwordHash: await hashPassword(password), failedLogins: 0, lockedUntil: null } : {}),
    },
    select: publicFields,
  })
  if (password || data.isActive === false || data.roles) await endSessionsFor(user.id)
  res.json({ user })
})

// ---------- Bulk student upload ----------

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 1024 * 1024, files: 1 } })

const ImportFields = z.object({
  password: z.string().min(8, "Initial password must be at least 8 characters").max(200),
  batch: Batch.optional(),
})
const StudentRow = z.object({
  name: z.string().trim().min(1, "name is required").max(120),
  email: z.string().trim().toLowerCase().email("invalid email").max(254),
  batch: Batch.optional(),
})

/**
 * Creates student accounts from a CSV with columns name,email[,batch].
 * The batch chosen in the form applies to rows that don't name their own.
 * Every account gets the same initial password; rows with problems are skipped and reported.
 */
usersRouter.post("/import", upload.single("file"), async (req, res) => {
  if (!req.file) throw badRequest("Attach a CSV file in the 'file' field")
  if (!/\.(csv|txt)$/i.test(req.file.originalname)) throw badRequest("Upload a .csv file")
  const fields = ImportFields.parse(req.body ?? {})

  let records: Record<string, string>[]
  try {
    records = parseCsv(req.file.buffer, { columns: (h: string[]) => h.map((c) => c.trim().toLowerCase()), skip_empty_lines: true, bom: true, trim: true })
  } catch {
    throw badRequest("Could not read the CSV file")
  }
  if (records.length === 0) throw badRequest("The file has no rows")
  if (records.length > 2000) throw badRequest("The file has more than 2000 rows")

  const errors: { row: number; email?: string; messages: string[] }[] = []
  const valid: { name: string; email: string; batch: string | null }[] = []
  const seen = new Set<string>()
  records.forEach((rec, i) => {
    const row = i + 2
    const parsed = StudentRow.safeParse(rec)
    if (!parsed.success) return errors.push({ row, email: rec.email, messages: parsed.error.issues.map((x) => x.message) })
    if (seen.has(parsed.data.email)) return errors.push({ row, email: parsed.data.email, messages: ["duplicate email in file"] })
    seen.add(parsed.data.email)
    valid.push({ ...parsed.data, batch: parsed.data.batch ?? fields.batch ?? null })
  })

  const existing = await prisma.user.findMany({ where: { email: { in: valid.map((v) => v.email) } }, select: { email: true } })
  const taken = new Set(existing.map((e) => e.email))
  const toCreate = valid.filter((v) => {
    if (!taken.has(v.email)) return true
    errors.push({ row: records.findIndex((r) => r.email?.trim().toLowerCase() === v.email) + 2, email: v.email, messages: ["an account with this email already exists"] })
    return false
  })

  if (toCreate.length) {
    const passwordHash = await hashPassword(fields.password)
    await rawPrisma.user.createMany({ data: toCreate.map((v) => ({ ...v, roles: ["STUDENT"], passwordHash })) })
    await writeAudit({ action: "import_students", entity: "User", after: { count: toCreate.length, emails: toCreate.map((v) => v.email) } })
  }
  errors.sort((a, b) => a.row - b.row)
  res.status(201).json({ created: toCreate.length, errors })
})
