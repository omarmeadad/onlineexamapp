import { readFileSync } from "node:fs"
import { beforeEach, describe, expect, it } from "vitest"
import { encode, embed, cosine } from "../src/lib/embeddings.js"
import { comparePair, CUTOFFS, ensureEmbeddings, type Candidate } from "../src/lib/duplicates.js"
import { db, makeUser, resetDb, signIn } from "./helpers.js"

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8"))

describe("AI model: all-MiniLM-L6-v2", () => {
  it("tokenises exactly like the Hugging Face BERT tokenizer", () => {
    for (const { text, ids } of fixture("tokenizer-reference.json")) expect(encode(text)).toEqual(ids)
  })

  it("gives unit-length 384-d vectors where paraphrases are closer than unrelated questions", async () => {
    const [a, b, c] = await embed([
      "What is overfitting in machine learning?",
      "Explain what overfitting means in machine learning.",
      "Which port does SSH use?",
    ])
    expect(a).toHaveLength(384)
    expect(cosine(a, a)).toBeCloseTo(1, 4)
    expect(cosine(a, b)).toBeGreaterThan(0.85)
    expect(cosine(a, c)).toBeLessThan(0.3)
  })

  it("is deterministic: the same text always gets the same vector", async () => {
    const [x] = await embed(["Define gradient descent."])
    const [, y] = await embed(["Something else entirely", "Define gradient descent."])
    expect(cosine(x, y)).toBeCloseTo(1, 6)
  })
})

describe("duplicate scoring", () => {
  it("reaches the target precision and recall on the labelled calibration set", async () => {
    const pairs = fixture("duplicate-pairs.json") as { label: string; a: Omit<Candidate, "key">; b: Omit<Candidate, "key"> }[]
    let tp = 0, fp = 0, fn = 0, tn = 0
    for (const [i, p] of pairs.entries()) {
      const a = { key: `a${i}`, ...p.a }
      const b = { key: `b${i}`, ...p.b }
      await ensureEmbeddings([a, b])
      const flagged = comparePair(a, b).score >= CUTOFFS.LIKELY_DUPLICATE
      const dup = p.label === "duplicate"
      if (flagged && dup) tp++
      else if (flagged) fp++
      else if (dup) fn++
      else tn++
    }
    const precision = tp / (tp + fp)
    const recall = tp / (tp + fn)
    console.info(`duplicate detector on ${pairs.length} labelled pairs: precision ${precision.toFixed(2)}, recall ${recall.toFixed(2)} (tp ${tp}, fp ${fp}, fn ${fn}, tn ${tn})`)
    expect(precision).toBeGreaterThanOrEqual(0.9)
    expect(recall).toBeGreaterThanOrEqual(0.85)
  })

  it("explains its verdicts: same answer lifts the score, a different answer lowers it", async () => {
    const opts = ["21", "22", "23", "25"]
    const a: Candidate = { key: "a", type: "SINGLE", text: "Which port does SSH use?", options: opts, correct: [1] }
    const same: Candidate = { key: "b", type: "SINGLE", text: "What port number is used by SSH?", options: opts, correct: [1] }
    const other: Candidate = { key: "c", type: "SINGLE", text: "Which port does SMTP use?", options: opts, correct: [3] }
    await ensureEmbeddings([a, same, other])
    const dup = comparePair(a, same)
    expect(dup.verdict).toBe("DUPLICATE")
    expect(dup.reasons).toContain("Same options and same correct answer")
    const diff = comparePair(a, other)
    expect(diff.verdict).toBeNull()
    expect(diff.reasons).toContain("Different correct answer")
  })

  it("flags identical text as a duplicate even when the options are shuffled", async () => {
    const a: Candidate = { key: "a", type: "SINGLE", text: "Which port does SSH use?", options: ["21", "22", "23"], correct: [1] }
    const b: Candidate = { key: "b", type: "SINGLE", text: "which port does ssh use ?", options: ["22", "23", "21"], correct: [0] }
    await ensureEmbeddings([a, b])
    expect(comparePair(a, b)).toMatchObject({ score: 1, verdict: "DUPLICATE" })
  })
})

// ---------- Import preview, review decisions, and scans ----------

beforeEach(resetDb)

const HEADER = "code,type,text,marks,topic,category,option_a,option_b,option_c,option_d,correct,model_answer"

async function bankQuestion(code: string, text: string, options: string[], correct: number[]) {
  return db.question.create({
    data: { code, type: correct.length > 1 ? "MULTIPLE" : "SINGLE", text, marks: 2, topic: "T", category: "C", options: { create: options.map((t, i) => ({ text: t, isCorrect: correct.includes(i) })) } },
  })
}

const upload = (agent: any, csv: string, examId?: string) => {
  const req = agent.post("/api/questions/imports")
  if (examId) req.field("examId", examId)
  return req.attach("file", Buffer.from(csv), { filename: "paper.csv", contentType: "text/csv" })
}

const PAPER = `${HEADER}
NEW-1,SINGLE,What port number is used by SSH?,2,Net,Fund,21,22,23,25,B,
NEW-2,SINGLE,Which HTTP status code means Not Found?,2,Web,Fund,200,301,404,500,C,
NEW-3,SINGLE,What does the HTTP 404 status code indicate?,2,Web,Fund,200,301,404,500,C,
NEW-4,DESCRIPTIVE,Explain the bias-variance trade-off.,5,ML,Theory,,,,,,Balance model complexity
`

describe("AI duplicate check on upload", () => {
  it("highlights rows that repeat a bank question or an earlier row, with reasons", async () => {
    await bankQuestion("NET-101", "Which port does SSH use?", ["21", "22", "23", "25"], [1])
    const { agent } = await signIn("FACULTY")
    const res = await upload(agent, PAPER)
    expect(res.status).toBe(201)
    const d = res.body.duplicates
    expect(d["NEW-1"][0]).toMatchObject({ source: "bank", code: "NET-101", text: "Which port does SSH use?", verdict: "DUPLICATE" })
    expect(d["NEW-1"][0].reasons).toContain("Same options and same correct answer")
    expect(d["NEW-3"][0]).toMatchObject({ source: "file", code: "NEW-2" })
    expect(d["NEW-2"]).toBeUndefined() // first occurrence is not a duplicate
    expect(d["NEW-4"]).toBeUndefined() // unrelated
    expect(res.body.flagged).toBe(2)
  })

  it("skips rows the reviewer marks as duplicates and records the decision in the audit log", async () => {
    await bankQuestion("NET-101", "Which port does SSH use?", ["21", "22", "23", "25"], [1])
    const { agent } = await signIn("FACULTY")
    const preview = await upload(agent, PAPER)
    const confirm = await agent.post(`/api/questions/imports/${preview.body.importId}/confirm`).send({ decisions: { "NEW-1": "SKIP", "NEW-3": "SKIP" } })
    expect(confirm.status).toBe(200)
    expect(confirm.body).toMatchObject({ imported: 2, skipped: 2 })
    expect(await db.question.findUnique({ where: { code: "NEW-1" } })).toBeNull()
    const audit = await db.auditLog.findFirstOrThrow({ where: { action: "import_confirm" } })
    expect(audit.after).toMatchObject({ skippedAsDuplicate: ["NEW-1", "NEW-3"], aiFlagged: expect.arrayContaining(["NEW-1", "NEW-3"]) })
    // Embeddings are cached for the new questions (used by later checks).
    const saved = await db.question.findUniqueOrThrow({ where: { code: "NEW-2" }, select: { embedding: true } })
    expect(saved.embedding).toHaveLength(384)
  })

  it("rejects unknown rows and “use existing” outside an exam import", async () => {
    await bankQuestion("NET-101", "Which port does SSH use?", ["21", "22", "23", "25"], [1])
    const { agent } = await signIn("FACULTY")
    const preview = await upload(agent, PAPER)
    expect((await agent.post(`/api/questions/imports/${preview.body.importId}/confirm`).send({ decisions: { "NOPE-9": "SKIP" } })).status).toBe(400)
    expect((await agent.post(`/api/questions/imports/${preview.body.importId}/confirm`).send({ decisions: { "NEW-1": "USE_EXISTING" } })).status).toBe(400)
  })
})

describe("uploading a question paper straight into an exam", () => {
  async function draftExam(createdById: string) {
    const now = Date.now()
    return db.exam.create({ data: { title: "Midterm", startTime: new Date(now + 86_400_000), endTime: new Date(now + 2 * 86_400_000), durationMin: 60, createdById } })
  }

  it("adds new rows to the paper, and “use existing” puts the matching bank question on it instead", async () => {
    const bank = await bankQuestion("NET-101", "Which port does SSH use?", ["21", "22", "23", "25"], [1])
    const { agent, user } = await signIn("FACULTY")
    const exam = await draftExam(user.id)
    const preview = await upload(agent, PAPER, exam.id)
    expect(preview.status).toBe(201)
    expect(preview.body.exam).toMatchObject({ id: exam.id, title: "Midterm" })
    const confirm = await agent.post(`/api/questions/imports/${preview.body.importId}/confirm`).send({ decisions: { "NEW-1": "USE_EXISTING", "NEW-3": "SKIP" } })
    expect(confirm.body).toMatchObject({ imported: 2, usedExisting: 1, addedToExam: 3 })
    const paper = await db.examQuestion.findMany({ where: { examId: exam.id }, include: { question: { select: { code: true } } }, orderBy: { order: "asc" } })
    expect(paper.map((p) => p.question.code)).toEqual(["NET-101", "NEW-2", "NEW-4"])
    expect(paper[0].questionId).toBe(bank.id)
  })

  it("only the exam's creator (or an admin) can upload into it, and only while it is a draft", async () => {
    const owner = await makeUser("FACULTY")
    const exam = await draftExam(owner.id)
    const other = await signIn("FACULTY")
    expect((await upload(other.agent, PAPER, exam.id)).status).toBe(404)
    await db.exam.update({ where: { id: exam.id }, data: { status: "PUBLISHED" } })
    const admin = await signIn("ADMIN")
    expect((await upload(admin.agent, PAPER, exam.id)).status).toBe(409)
  })
})

describe("duplicate scans", () => {
  it("finds repeated questions in the bank and on an exam paper; staff without question rights are refused", async () => {
    const a = await bankQuestion("Q-1", "Which data structure uses FIFO order?", ["Stack", "Queue", "Tree", "Graph"], [1])
    const b = await bankQuestion("Q-2", "Which data structure follows first-in, first-out ordering?", ["Stack", "Queue", "Tree", "Graph"], [1])
    await bankQuestion("Q-3", "What is the time complexity of binary search?", ["O(1)", "O(log n)", "O(n)", "O(n²)"], [1])
    const { agent, user } = await signIn("FACULTY")
    const bankScan = await agent.get("/api/questions/duplicates")
    expect(bankScan.status).toBe(200)
    expect(bankScan.body.scanned).toBe(3)
    expect(bankScan.body.pairs).toHaveLength(1)
    expect(bankScan.body.pairs[0]).toMatchObject({ a: { code: "Q-1" }, b: { code: "Q-2" } })

    const exam = await db.exam.create({
      data: { title: "E", startTime: new Date(), endTime: new Date(Date.now() + 3_600_000), durationMin: 30, createdById: user.id, questions: { create: [{ questionId: a.id, order: 0 }, { questionId: b.id, order: 1 }] } },
    })
    const paperScan = await agent.get(`/api/exams/${exam.id}/duplicates`)
    expect(paperScan.body.pairs).toHaveLength(1)

    for (const role of ["STUDENT", "INVIGILATOR", "EVALUATOR"] as const) {
      const s = await signIn(role)
      expect((await s.agent.get("/api/questions/duplicates")).status).toBe(403)
      expect((await s.agent.get(`/api/exams/${exam.id}/duplicates`)).status).toBe(403)
    }
  })

  it("editing a question's wording clears its cached embedding so the next scan uses the new text", async () => {
    const q = await bankQuestion("Q-1", "Which data structure uses FIFO order?", ["Stack", "Queue"], [1])
    const { agent } = await signIn("FACULTY")
    await agent.get("/api/questions/duplicates").expect(200)
    expect((await db.question.findUniqueOrThrow({ where: { id: q.id }, select: { embedding: true } })).embedding).toHaveLength(384)
    await agent.patch(`/api/questions/${q.id}`).send({ text: "Which data structure uses LIFO order?" }).expect(200)
    expect((await db.question.findUniqueOrThrow({ where: { id: q.id }, select: { embedding: true } })).embedding).toHaveLength(0)
  })
})
