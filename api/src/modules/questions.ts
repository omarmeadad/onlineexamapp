import { Router } from "express"
import multer from "multer"
import { parse as parseCsv } from "csv-parse/sync"
import ExcelJS from "exceljs"
import { z } from "zod"
import { config } from "../config.js"
import { prisma, rawPrisma, writeAudit } from "../lib/db.js"
import { badRequest, conflict, notFound, q, validate } from "../lib/http.js"
import { currentUser, requireRole } from "../middleware/security.js"
import { cacheEmbeddings, reportForImport, scanQuestions, type DuplicateReport } from "./duplicates.js"

export const questionsRouter = Router()
questionsRouter.use(requireRole("FACULTY", "ADMIN"))

// ---------- Row schema (shared by CSV, XLSX and JSON) ----------

const LETTERS = ["A", "B", "C", "D", "E", "F"]

/** "Deep Learning" → "deep-learning". Tags are lowercase words joined by hyphens. */
export const slug = (s: string) => s.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40)
const Tag = z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/, "tags may contain letters, digits and hyphens")

export const QuestionRow = z
  .object({
    code: z.string().trim().regex(/^[A-Za-z0-9_-]{1,40}$/, "code must be 1-40 letters, digits, - or _"),
    type: z.enum(["SINGLE", "MULTIPLE", "DESCRIPTIVE"]),
    text: z.string().trim().min(1, "text is required").max(5000),
    marks: z.coerce.number().positive("marks must be greater than 0").max(999.99),
    topic: z.string().trim().min(1, "topic is required").max(100),
    category: z.string().trim().min(1, "category is required").max(100),
    options: z.array(z.string().trim().min(1).max(1000)).max(6),
    correct: z.array(z.number().int().min(0)),
    modelAnswer: z.string().trim().max(5000).optional(),
    tags: z.array(Tag).max(12, "at most 12 tags"),
  })
  .superRefine((row, ctx) => {
    const issue = (message: string) => ctx.addIssue({ code: z.ZodIssueCode.custom, message })
    if (row.type === "DESCRIPTIVE") {
      if (row.options.length) issue("descriptive questions cannot have options")
      return
    }
    if (row.options.length < 2) issue("objective questions need at least 2 options")
    if (row.correct.some((i) => i >= row.options.length)) issue("correct answer refers to a missing option")
    if (row.type === "SINGLE" && row.correct.length !== 1) issue("single-choice questions need exactly one correct option")
    if (row.type === "MULTIPLE" && row.correct.length < 1) issue("multiple-choice questions need at least one correct option")
  })

export type QuestionRowT = z.infer<typeof QuestionRow>

/** Turns a flat record (CSV/XLSX row or JSON object) into the shape QuestionRow expects. */
function normalise(rec: Record<string, unknown>) {
  const get = (k: string) => {
    const v = rec[k] ?? rec[k.toLowerCase()]
    return v === undefined || v === null ? "" : String(v).trim()
  }
  const options = Array.isArray(rec.options)
    ? (rec.options as unknown[]).map(String)
    : LETTERS.map((l) => get(`option_${l.toLowerCase()}`)).filter(Boolean)
  const correctRaw = Array.isArray(rec.correct) ? (rec.correct as unknown[]).map(String) : get("correct").split(/[;,|]/)
  const correct = correctRaw
    .map((c) => c.trim().toUpperCase())
    .filter(Boolean)
    .map((c) => LETTERS.indexOf(c))
  return {
    code: get("code"),
    type: get("type").toUpperCase(),
    text: get("text"),
    marks: get("marks"),
    topic: get("topic"),
    category: get("category"),
    options,
    correct: correct.map((i) => (i < 0 ? 99 : i)), // unknown letters become out-of-range and fail validation
    modelAnswer: get("model_answer") || get("modelAnswer") || undefined,
    tags: normaliseTags(Array.isArray(rec.tags) ? (rec.tags as unknown[]).map(String) : get("tags").split(/[;,|]/), get("topic"), get("category")),
  }
}

/** Slugs and de-duplicates tags; questions without tags get their topic and category. */
export function normaliseTags(raw: string[], topic = "", category = "") {
  const tags = raw.map(slug).filter(Boolean)
  const base = tags.length ? tags : [slug(topic), slug(category)].filter(Boolean)
  return [...new Set(base)]
}

// ---------- File checks ----------

const ALLOWED: Record<string, string[]> = {
  csv: ["text/csv", "application/vnd.ms-excel", "text/plain", "application/csv"],
  json: ["application/json", "text/json", "text/plain"],
  xlsx: ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "application/octet-stream"],
}

function checkFile(file: Express.Multer.File): "csv" | "json" | "xlsx" {
  const ext = file.originalname.toLowerCase().split(".").pop() ?? ""
  if (!(ext in ALLOWED)) throw badRequest("Only CSV, XLSX and JSON files are accepted")
  if (!ALLOWED[ext].includes(file.mimetype)) throw badRequest(`Unexpected file type ${file.mimetype} for .${ext}`)
  const head = file.buffer.subarray(0, 4)
  const isZip = head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04
  if (ext === "xlsx") {
    if (!isZip) throw badRequest("File content is not a valid XLSX workbook")
  } else {
    // Text formats: must be valid UTF-8 with no binary content (catches renamed executables).
    try {
      new TextDecoder("utf-8", { fatal: true }).decode(file.buffer)
    } catch {
      throw badRequest("File content is not valid text")
    }
    if (file.buffer.includes(0) || isZip || (head[0] === 0x4d && head[1] === 0x5a)) {
      throw badRequest("File content is not valid text")
    }
  }
  return ext as "csv" | "json" | "xlsx"
}

async function readRecords(kind: "csv" | "json" | "xlsx", buffer: Buffer): Promise<Record<string, unknown>[]> {
  if (kind === "csv") {
    return parseCsv(buffer, { columns: (h: string[]) => h.map((c) => c.trim().toLowerCase()), skip_empty_lines: true, bom: true, trim: true })
  }
  if (kind === "json") {
    const data = JSON.parse(buffer.toString("utf8"))
    const rows = Array.isArray(data) ? data : data?.questions
    if (!Array.isArray(rows)) throw badRequest("JSON must be an array of questions (or { questions: [...] })")
    return rows
  }
  // XLSX: read cell values only. ExcelJS never executes macros; formulas are read as their cached result.
  const wb = new ExcelJS.Workbook()
  await wb.xlsx.load(buffer as any)
  const sheet = wb.worksheets[0]
  if (!sheet) throw badRequest("Workbook has no sheets")
  const headers: string[] = []
  const records: Record<string, unknown>[] = []
  sheet.eachRow((row, n) => {
    const values = (row.values as unknown[]).slice(1).map((v: any) => (v && typeof v === "object" ? (v.result ?? v.text ?? "") : v))
    if (n === 1) headers.push(...values.map((h) => String(h ?? "").trim().toLowerCase()))
    else records.push(Object.fromEntries(headers.map((h, i) => [h, values[i]])))
  })
  return records
}

export async function analyseFile(file: Express.Multer.File) {
  const kind = checkFile(file)
  let records: Record<string, unknown>[]
  try {
    records = await readRecords(kind, file.buffer)
  } catch (e) {
    if ((e as any)?.status) throw e
    throw badRequest(`Could not read the ${kind.toUpperCase()} file`)
  }
  if (records.length === 0) throw badRequest("The file has no question rows")
  if (records.length > config.upload.maxRows) throw badRequest(`The file has more than ${config.upload.maxRows} rows`)

  const valid: QuestionRowT[] = []
  const errors: { row: number; code?: string; messages: string[] }[] = []
  const seen = new Set<string>()

  records.forEach((rec, i) => {
    const row = i + 2 // +1 for header, +1 for 1-based numbering (matches spreadsheet line numbers)
    const parsed = QuestionRow.safeParse(normalise(rec))
    if (!parsed.success) {
      errors.push({ row, code: String(rec.code ?? ""), messages: parsed.error.issues.map((x) => (x.path.length ? `${x.path[0]}: ${x.message}` : x.message)) })
      return
    }
    if (seen.has(parsed.data.code)) {
      errors.push({ row, code: parsed.data.code, messages: ["duplicate code within this file"] })
      return
    }
    seen.add(parsed.data.code)
    valid.push(parsed.data)
  })

  const existing = await prisma.question.findMany({ where: { code: { in: valid.map((v) => v.code) } }, select: { code: true } })
  const taken = new Set(existing.map((e) => e.code))
  const finalValid = valid.filter((v) => {
    if (!taken.has(v.code)) return true
    errors.push({ row: records.findIndex((r) => String(r.code ?? "").trim() === v.code) + 2, code: v.code, messages: ["code already exists in the question bank"] })
    return false
  })
  errors.sort((a, b) => a.row - b.row)
  return { valid: finalValid, errors, total: records.length }
}

// ---------- Routes ----------

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: config.upload.maxBytes, files: 1 } })

/** A draft exam the current user may add questions to (its creator, or an admin). */
async function targetExam(examId: string, user: { id: string; roles: string[] }) {
  const exam = await prisma.exam.findUnique({ where: { id: examId } })
  if (!exam) throw notFound("Exam not found")
  if (exam.status !== "DRAFT") throw conflict("Questions can only be added to a draft exam")
  if (exam.createdById !== user.id && !user.roles.includes("ADMIN")) throw notFound("Exam not found")
  return exam
}

const ImportFields = z.object({ examId: z.string().uuid().optional() }).strict()

/**
 * Step 1: upload and validate (FR-05..FR-08), then run the AI duplicate check against
 * the question bank and earlier rows of the same file. Nothing is written to the bank yet.
 */
questionsRouter.post("/imports", upload.single("file"), async (req, res) => {
  if (!req.file) throw badRequest("Attach a file in the 'file' field")
  const fields = ImportFields.safeParse({ examId: req.body?.examId || undefined })
  if (!fields.success) throw badRequest("Invalid exam")
  const user = currentUser(req)
  const exam = fields.data.examId ? await targetExam(fields.data.examId, user) : null
  const { valid, errors, total } = await analyseFile(req.file)
  const duplicates = await reportForImport(valid)
  const batch = await prisma.importBatch.create({
    data: {
      uploadedById: user.id,
      filename: req.file.originalname.slice(0, 200),
      validRows: valid as any,
      errors: errors as any,
      duplicates: duplicates as any,
      examId: exam?.id ?? null,
    },
  })
  const flagged = Object.values(duplicates).filter((m) => m[0].verdict !== "SIMILAR").length
  res.status(201).json({ importId: batch.id, total, valid, errors, duplicates, flagged, exam: exam && { id: exam.id, title: exam.title } })
})

const Confirm = z
  .object({
    // Per-row decision after the duplicate review. Rows without a decision are imported.
    decisions: z.record(z.string().max(40), z.enum(["IMPORT", "SKIP", "USE_EXISTING"])).optional(),
  })
  .strict()
  .optional()

/**
 * Step 2: confirm. Rows the reviewer chose to skip are left out; "use existing" (exam imports only)
 * puts the matching bank question on the paper instead. All writes happen in one transaction.
 */
questionsRouter.post("/imports/:id/confirm", validate({ body: Confirm }), async (req, res) => {
  const user = currentUser(req)
  const batch = await prisma.importBatch.findUnique({ where: { id: String(req.params.id) } })
  if (!batch || batch.uploadedById !== user.id) throw notFound("Import not found")
  if (batch.confirmedAt) throw conflict("This import was already confirmed")
  const rows = batch.validRows as unknown as QuestionRowT[]
  if (rows.length === 0) throw badRequest("There are no valid rows to import")

  const decisions = (req.body as z.infer<typeof Confirm>)?.decisions ?? {}
  const report = (batch.duplicates ?? {}) as DuplicateReport
  const codes = new Set(rows.map((r) => r.code))
  const reuse = new Map<string, string>() // row code -> existing bank question id
  for (const [code, d] of Object.entries(decisions)) {
    if (!codes.has(code)) throw badRequest(`Unknown row ${code}`)
    if (d === "USE_EXISTING") {
      const match = report[code]?.find((m) => m.source === "bank" && m.id)
      if (!batch.examId) throw badRequest("“Use existing” is only available when importing into an exam")
      if (!match) throw badRequest(`Row ${code} has no matching bank question`)
      reuse.set(code, match.id!)
    }
  }
  const toCreate = rows.filter((r) => (decisions[r.code] ?? "IMPORT") === "IMPORT")
  const skipped = rows.filter((r) => decisions[r.code] === "SKIP").map((r) => r.code)
  const exam = batch.examId ? await targetExam(batch.examId, user) : null

  let created: { id: string; code: string; text: string }[] = []
  try {
    created = await rawPrisma.$transaction(async (tx) => {
      const out: { id: string; code: string; text: string }[] = []
      for (const r of toCreate) {
        const q = await tx.question.create({
          data: {
            code: r.code, type: r.type, text: r.text, marks: r.marks, topic: r.topic, category: r.category, modelAnswer: r.modelAnswer, tags: r.tags,
            options: { create: r.options.map((text, i) => ({ text, isCorrect: r.correct.includes(i) })) },
          },
          select: { id: true, code: true, text: true },
        })
        out.push(q)
      }
      if (exam) {
        // Paper order follows the file; reused bank questions take the place of their row.
        const ids = rows.flatMap((r) => {
          const made = out.find((q) => q.code === r.code)
          return made ? [made.id] : reuse.has(r.code) ? [reuse.get(r.code)!] : []
        })
        const existing = await tx.examQuestion.findMany({ where: { examId: exam.id }, orderBy: { order: "asc" } })
        const have = new Set(existing.map((e) => e.questionId))
        const add = [...new Set(ids)].filter((id) => !have.has(id))
        await tx.examQuestion.createMany({ data: add.map((questionId, i) => ({ examId: exam.id, questionId, order: existing.length + i })) })
      }
      await tx.importBatch.update({ where: { id: batch.id }, data: { confirmedAt: new Date() } })
      return out
    })
  } catch (e) {
    if ((e as any)?.code === "P2002") throw conflict("A question code was added to the bank after the preview. Upload the file again.")
    throw e
  }
  await cacheEmbeddings(created)
  await writeAudit({
    action: "import_confirm",
    entity: "ImportBatch",
    entityId: batch.id,
    after: {
      filename: batch.filename,
      codes: created.map((r) => r.code),
      skippedAsDuplicate: skipped,
      usedExisting: Object.fromEntries(reuse),
      aiFlagged: Object.keys(report),
      examId: exam?.id ?? null,
    },
  })
  res.json({ imported: created.length, skipped: skipped.length, usedExisting: reuse.size, addedToExam: exam ? created.length + reuse.size : 0 })
})

/** AI scan of the whole question bank for duplicate or near-duplicate questions. */
questionsRouter.get("/duplicates", async (_req, res) => {
  res.json(await scanQuestions())
})

const SearchQuery = z.object({
  q: z.string().max(100).optional(),
  tags: z.string().max(500).optional(), // comma-separated; a question must have all of them
  topic: z.string().max(100).optional(),
  category: z.string().max(100).optional(),
  type: z.enum(["SINGLE", "MULTIPLE", "DESCRIPTIVE"]).optional(),
})

/** Question bank search (FR-09). */
questionsRouter.get("/", validate({ query: SearchQuery }), async (req, res) => {
  const f = q(req, SearchQuery)
  const tags = (f.tags ?? "").split(",").map(slug).filter(Boolean)
  const questions = await prisma.question.findMany({
    where: {
      ...(tags.length ? { tags: { hasEvery: tags } } : {}),
      topic: f.topic || undefined,
      category: f.category || undefined,
      type: f.type,
      ...(f.q ? { OR: [{ code: { contains: f.q, mode: "insensitive" } }, { text: { contains: f.q, mode: "insensitive" } }] } : {}),
    },
    include: { options: true },
    orderBy: { code: "asc" },
    take: 500,
  })
  const facets = await prisma.question.groupBy({ by: ["topic", "category"] })
  const tagCounts = await prisma.$queryRaw<{ tag: string; n: bigint }[]>`
    SELECT tag, count(*) AS n FROM "Question", unnest(tags) AS tag GROUP BY tag ORDER BY tag`
  res.json({
    questions,
    topics: [...new Set(facets.map((x) => x.topic))].sort(),
    categories: [...new Set(facets.map((x) => x.category))].sort(),
    tags: tagCounts.map((t) => ({ tag: t.tag, count: Number(t.n) })),
  })
})

const EditQuestion = z
  .object({
    text: z.string().trim().min(1).max(5000).optional(),
    marks: z.number().positive().max(999.99).optional(),
    topic: z.string().trim().min(1).max(100).optional(),
    category: z.string().trim().min(1).max(100).optional(),
    modelAnswer: z.string().trim().max(5000).nullable().optional(),
    options: z.array(z.object({ text: z.string().trim().min(1).max(1000), isCorrect: z.boolean() })).max(6).optional(),
    tags: z.array(z.string().max(40)).max(12).optional(),
  })
  .strict()

/**
 * Edit a question. The version number increases on every edit.
 * Questions used by a published exam are locked: editing creates a new question instead,
 * so published papers never change underneath candidates.
 */
questionsRouter.patch("/:id", validate({ body: EditQuestion }), async (req, res) => {
  const body = req.body as z.infer<typeof EditQuestion>
  const current = await prisma.question.findUnique({ where: { id: String(req.params.id) }, include: { options: true } })
  if (!current) throw notFound()

  const options = body.options ?? current.options.map((o) => ({ text: o.text, isCorrect: o.isCorrect }))
  const merged = {
    code: current.code,
    type: current.type,
    text: body.text ?? current.text,
    marks: body.marks ?? Number(current.marks),
    topic: body.topic ?? current.topic,
    category: body.category ?? current.category,
    options: options.map((o) => o.text),
    correct: options.flatMap((o, i) => (o.isCorrect ? [i] : [])),
    modelAnswer: body.modelAnswer === null ? undefined : (body.modelAnswer ?? current.modelAnswer ?? undefined),
    tags: body.tags ? normaliseTags(body.tags, body.topic ?? current.topic, body.category ?? current.category) : current.tags,
  }
  const check = QuestionRow.safeParse(merged)
  if (!check.success) throw badRequest("Invalid question", check.error.issues.map((i) => i.message))

  const data = {
    text: merged.text, marks: merged.marks, topic: merged.topic, category: merged.category,
    modelAnswer: body.modelAnswer === null ? null : merged.modelAnswer,
    tags: merged.tags,
    version: current.version + 1,
    // New wording needs a new embedding; it is recomputed on the next duplicate check.
    ...(merged.text !== current.text ? { embedding: [] } : {}),
  }

  if (current.locked) {
    const code = `${current.code.replace(/-v\d+$/, "")}-v${current.version + 1}`.slice(0, 40)
    const created = await prisma.question.create({
      data: { ...data, code, type: current.type, options: { create: options } },
      include: { options: true },
    })
    return res.status(201).json({ question: created, copied: true })
  }

  const updated = await rawPrisma.$transaction(async (tx) => {
    if (body.options) {
      await tx.option.deleteMany({ where: { questionId: current.id } })
      await tx.option.createMany({ data: options.map((o) => ({ ...o, questionId: current.id })) })
    }
    return tx.question.update({ where: { id: current.id }, data, include: { options: true } })
  })
  await writeAudit({ action: "update", entity: "Question", entityId: current.id, before: current, after: updated })
  res.json({ question: updated, copied: false })
})
