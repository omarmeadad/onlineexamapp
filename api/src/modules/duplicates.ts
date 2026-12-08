/**
 * Glue between the duplicate detector (lib/duplicates.ts) and the question bank:
 * loads questions with their cached embeddings, fills in missing ones, and serves
 * the bank-wide and exam-paper duplicate scans.
 */
import { rawPrisma } from "../lib/db.js"
import { duplicatePairs, findDuplicates, type Candidate } from "../lib/duplicates.js"
import { embed } from "../lib/embeddings.js"

type BankQuestion = {
  id: string
  code: string
  type: "SINGLE" | "MULTIPLE" | "DESCRIPTIVE"
  text: string
  topic: string
  modelAnswer: string | null
  embedding: number[]
  options: { text: string; isCorrect: boolean }[]
}

const toCandidate = (q: BankQuestion): Candidate & { id: string } => ({
  id: q.id,
  key: q.code,
  type: q.type,
  text: q.text,
  options: q.options.map((o) => o.text),
  correct: q.options.flatMap((o, i) => (o.isCorrect ? [i] : [])),
  modelAnswer: q.modelAnswer,
  embedding: q.embedding?.length ? q.embedding : null,
})

/** Loads questions (all, or by id) with embeddings, computing and caching any that are missing. */
export async function loadCandidates(ids?: string[]) {
  const rows = (await rawPrisma.question.findMany({
    where: ids ? { id: { in: ids } } : undefined,
    select: { id: true, code: true, type: true, text: true, topic: true, modelAnswer: true, embedding: true, options: { select: { text: true, isCorrect: true }, orderBy: { id: "asc" } } },
    orderBy: { code: "asc" },
  })) as BankQuestion[]
  const missing = rows.filter((r) => !r.embedding?.length)
  if (missing.length) {
    const vecs = await embed(missing.map((r) => r.text))
    for (let i = 0; i < missing.length; i++) {
      missing[i].embedding = Array.from(vecs[i])
      // Not audited: a cache of derived data, not examination data.
      await rawPrisma.question.update({ where: { id: missing[i].id }, data: { embedding: missing[i].embedding } })
    }
  }
  return { rows, candidates: rows.map(toCandidate) }
}

/** Stores embeddings for questions that were just created. */
export async function cacheEmbeddings(questions: { id: string; text: string }[]) {
  if (!questions.length) return
  const vecs = await embed(questions.map((q) => q.text))
  for (let i = 0; i < questions.length; i++) {
    await rawPrisma.question.update({ where: { id: questions[i].id }, data: { embedding: Array.from(vecs[i]) } })
  }
}

export type DuplicateReport = Record<
  string,
  {
    source: "bank" | "file"
    code: string
    id?: string
    text: string
    type: string
    topic?: string
    score: number
    verdict: "DUPLICATE" | "LIKELY_DUPLICATE" | "SIMILAR"
    reasons: string[]
    signals: { meaning: number; wording: number; options: number | null; sameAnswer: boolean | null }
  }[]
>

/** Duplicate report for rows about to be imported: each row against the bank and earlier rows in the file. */
export async function reportForImport(rows: { code: string; type: Candidate["type"]; text: string; options: string[]; correct: number[]; modelAnswer?: string }[]) {
  if (!rows.length) return {} as DuplicateReport
  const { rows: bank, candidates } = await loadCandidates()
  const byCode = new Map(bank.map((b) => [b.code, b]))
  const incoming: Candidate[] = rows.map((r) => ({ key: r.code, type: r.type, text: r.text, options: r.options, correct: r.correct, modelAnswer: r.modelAnswer }))
  const rowByCode = new Map(rows.map((r) => [r.code, r]))
  const found = await findDuplicates(incoming, candidates)
  const report: DuplicateReport = {}
  for (const [code, matches] of found) {
    report[code] = matches.map((m) => {
      const bankQ = m.source === "bank" ? byCode.get(m.key) : undefined
      const fileQ = m.source === "file" ? rowByCode.get(m.key) : undefined
      return {
        source: m.source,
        code: m.key,
        id: bankQ?.id,
        text: bankQ?.text ?? fileQ?.text ?? "",
        type: bankQ?.type ?? fileQ?.type ?? "",
        topic: bankQ?.topic,
        score: m.score,
        verdict: m.verdict,
        reasons: m.reasons,
        signals: m.signals,
      }
    })
  }
  return report
}

/** Flagged pairs inside a set of existing questions (whole bank, or one exam paper). */
export async function scanQuestions(ids?: string[]) {
  const { rows, candidates } = await loadCandidates(ids)
  const byCode = new Map(rows.map((r) => [r.code, r]))
  const pairs = await duplicatePairs(candidates)
  const brief = (code: string) => {
    const q = byCode.get(code)!
    return { id: q.id, code: q.code, type: q.type, text: q.text, topic: q.topic }
  }
  return { scanned: rows.length, pairs: pairs.map((p) => ({ a: brief(p.a), b: brief(p.b), score: p.score, verdict: p.verdict, reasons: p.reasons, signals: p.signals })) }
}
