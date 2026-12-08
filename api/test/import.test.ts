import { beforeEach, describe, expect, it } from "vitest"
import ExcelJS from "exceljs"
import { db, makeQuestion, resetDb, signIn } from "./helpers.js"

beforeEach(resetDb)

const HEADER = "code,type,text,marks,topic,category,option_a,option_b,option_c,option_d,correct,model_answer"
const VALID = `${HEADER}
NET-101,SINGLE,Which port does SSH use?,2,Networking,Fundamentals,21,22,23,25,B,
NET-102,MULTIPLE,Private ranges?,3,Networking,Fundamentals,10/8,8.8.8/24,192.168/16,1.1.1/24,A;C,
SEC-101,DESCRIPTIVE,Explain CSRF.,5,Security,Web,,,,,,Forged request riding the session
`

async function upload(agent: any, content: string | Buffer, filename: string, contentType: string) {
  return agent.post("/api/questions/imports").attach("file", Buffer.isBuffer(content) ? content : Buffer.from(content), { filename, contentType })
}

describe("question import", () => {
  it("TC-04 a valid CSV is previewed, then saved in one transaction on confirm, and audited", async () => {
    const { agent } = await signIn("FACULTY")
    const preview = await upload(agent, VALID, "valid_questions.csv", "text/csv")
    expect(preview.status).toBe(201)
    expect(preview.body.valid).toHaveLength(3)
    expect(preview.body.errors).toHaveLength(0)
    expect(await db.question.count()).toBe(0) // nothing saved before confirm

    const confirm = await agent.post(`/api/questions/imports/${preview.body.importId}/confirm`)
    expect(confirm.status).toBe(200)
    expect(confirm.body.imported).toBe(3)
    const multi = await db.question.findUniqueOrThrow({ where: { code: "NET-102" }, include: { options: true } })
    expect(multi.options.filter((o) => o.isCorrect).map((o) => o.text).sort()).toEqual(["10/8", "192.168/16"])
    expect(await db.auditLog.count({ where: { action: "import_confirm" } })).toBe(1)

    expect((await agent.post(`/api/questions/imports/${preview.body.importId}/confirm`)).status).toBe(409)
  })

  it("TC-05 invalid rows are reported per row and skipped", async () => {
    const { agent } = await signIn("FACULTY")
    const csv = `${HEADER}
OK-1,SINGLE,Fine,1,T,C,a,b,,,A,
BAD-1,SINGLE,Two correct,1,T,C,a,b,,,A;B,
BAD-2,MULTIPLE,One option,1,T,C,a,,,,A,
BAD-3,SINGLE,,1,T,C,a,b,,,A,
BAD-4,DESCRIPTIVE,Negative marks,-2,T,C,,,,,,
BAD-5,ESSAY,Bad type,1,T,C,,,,,,
BAD-6,SINGLE,Missing letter,1,T,C,a,b,,,D,
`
    const res = await upload(agent, csv, "invalid_rows.csv", "text/csv")
    expect(res.status).toBe(201)
    expect(res.body.valid.map((v: any) => v.code)).toEqual(["OK-1"])
    expect(res.body.errors.map((e: any) => e.row)).toEqual([3, 4, 5, 6, 7, 8])
    expect(res.body.errors[0].messages.join()).toMatch(/exactly one correct/)
  })

  it("TC-06 an executable renamed to .csv is rejected", async () => {
    const { agent } = await signIn("FACULTY")
    const exe = Buffer.concat([Buffer.from([0x4d, 0x5a, 0x90, 0x00]), Buffer.alloc(200)])
    const res = await upload(agent, exe, "wrong_type.csv", "text/csv")
    expect(res.status).toBe(400)
  })

  it("rejects disallowed extensions and oversized files", async () => {
    const { agent } = await signIn("FACULTY")
    expect((await upload(agent, "x", "questions.pdf", "application/pdf")).status).toBe(400)
    expect((await upload(agent, Buffer.alloc(6 * 1024 * 1024, 65), "big.csv", "text/csv")).status).toBe(413)
    expect((await upload(agent, "not a zip", "fake.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")).status).toBe(400)
  })

  it("TC-07 duplicate codes are flagged within the file and against the bank", async () => {
    await makeQuestion("DUP-1", "SINGLE")
    const { agent } = await signIn("FACULTY")
    const csv = `${HEADER}
DUP-1,SINGLE,Already in bank,1,T,C,a,b,,,A,
NEW-1,SINGLE,First,1,T,C,a,b,,,A,
NEW-1,SINGLE,Repeated in file,1,T,C,a,b,,,A,
`
    const res = await upload(agent, csv, "dups.csv", "text/csv")
    expect(res.body.valid.map((v: any) => v.code)).toEqual(["NEW-1"])
    const messages = res.body.errors.flatMap((e: any) => e.messages).join("|")
    expect(messages).toMatch(/already exists/)
    expect(messages).toMatch(/duplicate code within this file/)
  })

  it("accepts JSON and XLSX with the same columns", async () => {
    const { agent } = await signIn("FACULTY")
    const json = JSON.stringify([{ code: "J-1", type: "MULTIPLE", text: "j", marks: 2, topic: "T", category: "C", options: ["a", "b", "c"], correct: ["A", "C"] }])
    const j = await upload(agent, json, "q.json", "application/json")
    expect(j.status).toBe(201)
    expect(j.body.valid[0].correct).toEqual([0, 2])

    const wb = new ExcelJS.Workbook()
    const ws = wb.addWorksheet("Questions")
    ws.addRow(HEADER.split(","))
    ws.addRow(["X-1", "SINGLE", "x", 1, "T", "C", "a", "b", "", "", "B", ""])
    const buf = Buffer.from(await wb.xlsx.writeBuffer())
    const x = await upload(agent, buf, "q.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
    expect(x.status).toBe(201)
    expect(x.body.valid[0]).toMatchObject({ code: "X-1", correct: [1] })
  })

  it("TC-24 search by topic and category, and editing increases the version", async () => {
    await makeQuestion("NET-1", "SINGLE")
    await makeQuestion("SEC-1", "SINGLE")
    const { agent } = await signIn("FACULTY")
    const res = await agent.get("/api/questions?topic=NET&category=Test")
    expect(res.body.questions.map((q: any) => q.code)).toEqual(["NET-1"])

    const id = res.body.questions[0].id
    const edit = await agent.patch(`/api/questions/${id}`).send({ text: "Updated text" })
    expect(edit.status).toBe(200)
    expect(edit.body.question.version).toBe(2)
  })

  it("editing a locked question creates a new question instead", async () => {
    const q = await makeQuestion("LOCK-1", "SINGLE")
    await db.question.update({ where: { id: q.id }, data: { locked: true } })
    const { agent } = await signIn("FACULTY")
    const res = await agent.patch(`/api/questions/${q.id}`).send({ text: "Changed" })
    expect(res.status).toBe(201)
    expect(res.body.copied).toBe(true)
    expect(res.body.question.code).toBe("LOCK-1-v2")
    expect((await db.question.findUniqueOrThrow({ where: { id: q.id } })).text).toBe("Question LOCK-1")
  })
})

describe("question tags", () => {
  it("imports tags (any separator, normalised), and falls back to topic + category", async () => {
    const { agent } = await signIn("FACULTY")
    const csv = `${HEADER},tags
T-1,SINGLE,Tagged,1,Deep Learning,AI,a,b,,,A,,Deep Learning; CNN|easy
T-2,SINGLE,Untagged,1,Machine Learning,AI,a,b,,,A,,
`
    const res = await upload(agent, csv, "tags.csv", "text/csv")
    expect(res.body.valid.map((v: any) => v.tags)).toEqual([["deep-learning", "cnn", "easy"], ["machine-learning", "ai"]])
    await agent.post(`/api/questions/imports/${res.body.importId}/confirm`).expect(200)
    expect((await db.question.findUniqueOrThrow({ where: { code: "T-1" } })).tags).toEqual(["deep-learning", "cnn", "easy"])
  })

  it("filters by tags (a question must have every selected tag) and returns tag counts", async () => {
    const { agent } = await signIn("FACULTY")
    for (const [code, tags] of [["A", ["deep-learning", "cnn"]], ["B", ["deep-learning", "rnn"]], ["C", ["machine-learning"]]] as const) {
      await db.question.create({ data: { code, type: "DESCRIPTIVE", text: code, marks: 1, topic: "t", category: "c", tags: [...tags] } })
    }
    const dl = await agent.get("/api/questions?tags=deep-learning")
    expect(dl.body.questions.map((q: any) => q.code)).toEqual(["A", "B"])
    const both = await agent.get("/api/questions?tags=deep-learning,cnn")
    expect(both.body.questions.map((q: any) => q.code)).toEqual(["A"])
    expect(dl.body.tags).toEqual([
      { tag: "cnn", count: 1 }, { tag: "deep-learning", count: 2 }, { tag: "machine-learning", count: 1 }, { tag: "rnn", count: 1 },
    ])
  })

  it("edits tags and normalises them", async () => {
    const q = await makeQuestion("E-1", "SINGLE")
    const { agent } = await signIn("FACULTY")
    const res = await agent.patch(`/api/questions/${q.id}`).send({ tags: ["Neural Networks", "HARD", "hard"] })
    expect(res.body.question.tags).toEqual(["neural-networks", "hard"])
  })
})
