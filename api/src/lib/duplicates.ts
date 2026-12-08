/**
 * AI duplicate-question detection.
 *
 * Each pair of questions gets one similarity score from four explainable signals:
 *
 *   meaning   cosine similarity of all-MiniLM-L6-v2 sentence embeddings of the question text
 *   wording   Dice coefficient of character trigrams (catches copy-paste with small edits)
 *   options   Jaccard overlap of the answer options (objective questions)
 *   answer    whether the correct answer is the same (objective: option text, descriptive: model answer)
 *
 *   score = meaning                                (1.0 when the normalised text is identical)
 *           + 0.08 when both are objective with the same correct answer and overlapping options
 *           − 0.15 when both are objective but the correct answers differ
 *           − 0.05 when the question types differ
 *
 * Wording and model-answer similarity are reported as reasons but do not move the score:
 * on the calibration set they added no ranking power over the embedding.
 *
 * Verdicts: ≥ 0.90 "duplicate", ≥ 0.80 "likely duplicate", ≥ 0.70 "similar".
 * The weights and cut-offs were calibrated on test/fixtures/duplicate-pairs.json
 * (see test/duplicates.test.ts, which also reports precision and recall).
 *
 * The result is advisory: it is shown to the faculty member, who decides what to import.
 */
import { cosine, embed } from "./embeddings.js"

export type Verdict = "DUPLICATE" | "LIKELY_DUPLICATE" | "SIMILAR"
export const CUTOFFS: Record<Verdict, number> = { DUPLICATE: 0.9, LIKELY_DUPLICATE: 0.8, SIMILAR: 0.7 }

export type Candidate = {
  key: string // code (or row id) used to refer back to the question
  type: "SINGLE" | "MULTIPLE" | "DESCRIPTIVE"
  text: string
  options: string[]
  correct: number[] // indexes into options
  modelAnswer?: string | null
  embedding?: ArrayLike<number> | null
}

export type Match = {
  key: string
  score: number
  verdict: Verdict
  signals: { meaning: number; wording: number; options: number | null; sameAnswer: boolean | null }
  reasons: string[]
}

export const normaliseText = (s: string) =>
  s.toLowerCase().normalize("NFKD").replace(/\p{Mn}/gu, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim()

function trigrams(s: string) {
  const t = ` ${normaliseText(s)} `
  const grams = new Map<string, number>()
  for (let i = 0; i < t.length - 2; i++) {
    const g = t.slice(i, i + 3)
    grams.set(g, (grams.get(g) ?? 0) + 1)
  }
  return grams
}

/** Dice coefficient over character trigram multisets (0..1). */
export function wordingSimilarity(a: string, b: string) {
  const ga = trigrams(a)
  const gb = trigrams(b)
  let inter = 0
  let total = 0
  for (const [g, n] of ga) {
    inter += Math.min(n, gb.get(g) ?? 0)
    total += n
  }
  for (const n of gb.values()) total += n
  return total ? (2 * inter) / total : 0
}

const optionSet = (c: Candidate) => new Set(c.options.map(normaliseText))
const answerSet = (c: Candidate) => new Set(c.correct.map((i) => normaliseText(c.options[i] ?? "")))

function jaccard(a: Set<string>, b: Set<string>) {
  if (!a.size && !b.size) return 0
  let inter = 0
  for (const x of a) if (b.has(x)) inter++
  return inter / (a.size + b.size - inter)
}
const sameSet = (a: Set<string>, b: Set<string>) => a.size === b.size && [...a].every((x) => b.has(x))

export function verdictFor(score: number): Verdict | null {
  if (score >= CUTOFFS.DUPLICATE) return "DUPLICATE"
  if (score >= CUTOFFS.LIKELY_DUPLICATE) return "LIKELY_DUPLICATE"
  if (score >= CUTOFFS.SIMILAR) return "SIMILAR"
  return null
}

const round = (x: number) => Math.round(x * 1000) / 1000

/** Scores one pair. Both candidates must already carry an embedding. */
export function comparePair(a: Candidate, b: Candidate, answerSims?: number): Omit<Match, "key" | "verdict"> & { verdict: Verdict | null } {
  const exact = normaliseText(a.text) === normaliseText(b.text)
  const meaning = exact ? 1 : Math.max(0, cosine(a.embedding!, b.embedding!))
  const wording = exact ? 1 : wordingSimilarity(a.text, b.text)
  let score = meaning
  const reasons: string[] = []
  if (exact) reasons.push("Identical question text")
  else if (wording >= 0.85) reasons.push("Almost the same wording")
  if (!exact && meaning >= 0.85) reasons.push(`Same meaning (AI similarity ${Math.round(meaning * 100)}%)`)
  else if (!exact && meaning >= 0.7) reasons.push(`Close meaning (AI similarity ${Math.round(meaning * 100)}%)`)

  let options: number | null = null
  let sameAnswer: boolean | null = null
  const objA = a.type !== "DESCRIPTIVE"
  const objB = b.type !== "DESCRIPTIVE"
  if (objA && objB) {
    options = jaccard(optionSet(a), optionSet(b))
    sameAnswer = sameSet(answerSet(a), answerSet(b))
    if (sameAnswer && options >= 0.5) {
      score += 0.08
      reasons.push(options === 1 ? "Same options and same correct answer" : "Same correct answer")
    } else if (!sameAnswer) {
      score -= 0.15
      reasons.push("Different correct answer")
    }
  } else if (!objA && !objB && answerSims !== undefined) {
    sameAnswer = answerSims >= 0.8
    if (sameAnswer) reasons.push("Model answers say the same thing")
  }
  if (exact) score = 1
  if (a.type !== b.type) {
    score -= 0.05
    reasons.push(`Different type (${a.type.toLowerCase()} vs ${b.type.toLowerCase()})`)
  }
  score = Math.min(1, Math.max(0, score))
  return { score: round(score), verdict: verdictFor(score), signals: { meaning: round(meaning), wording: round(wording), options: options === null ? null : round(options), sameAnswer }, reasons }
}

/** Fills in missing embeddings (question text only). */
export async function ensureEmbeddings(items: Candidate[]) {
  const missing = items.filter((c) => !c.embedding || c.embedding.length === 0)
  if (missing.length) {
    const vecs = await embed(missing.map((c) => c.text))
    missing.forEach((c, i) => (c.embedding = vecs[i]))
  }
}

async function modelAnswerSim(a: Candidate, b: Candidate, cache: Map<string, Float32Array>) {
  if (!a.modelAnswer || !b.modelAnswer) return undefined
  for (const t of [a.modelAnswer, b.modelAnswer]) if (!cache.has(t)) cache.set(t, (await embed([t]))[0])
  return cosine(cache.get(a.modelAnswer)!, cache.get(b.modelAnswer)!)
}

/**
 * For every incoming question, the closest existing questions (bank) and earlier rows in the same file.
 * Returns only pairs at or above the "similar" cut-off, best first, at most `limit` per question.
 */
export async function findDuplicates(incoming: Candidate[], bank: Candidate[], limit = 3) {
  await ensureEmbeddings([...incoming, ...bank])
  const answerCache = new Map<string, Float32Array>()
  const result = new Map<string, (Match & { source: "bank" | "file" })[]>()
  for (let i = 0; i < incoming.length; i++) {
    const a = incoming[i]
    const matches: (Match & { source: "bank" | "file" })[] = []
    const consider = async (b: Candidate, source: "bank" | "file") => {
      // Cheap pre-filter: meaning alone must be close before the full comparison runs.
      if (normaliseText(a.text) !== normaliseText(b.text) && cosine(a.embedding!, b.embedding!) < 0.55) return
      const r = comparePair(a, b, a.type === "DESCRIPTIVE" && b.type === "DESCRIPTIVE" ? await modelAnswerSim(a, b, answerCache) : undefined)
      if (r.verdict) matches.push({ ...r, verdict: r.verdict, key: b.key, source })
    }
    for (const b of bank) await consider(b, "bank")
    for (let j = 0; j < i; j++) await consider(incoming[j], "file")
    matches.sort((x, y) => y.score - x.score)
    if (matches.length) result.set(a.key, matches.slice(0, limit))
  }
  return result
}

/** All flagged pairs inside one set of questions (an exam paper or the whole bank), best first. */
export async function duplicatePairs(items: Candidate[]) {
  await ensureEmbeddings(items)
  const answerCache = new Map<string, Float32Array>()
  const pairs: { a: string; b: string; score: number; verdict: Verdict; reasons: string[]; signals: Match["signals"] }[] = []
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      const a = items[i]
      const b = items[j]
      if (normaliseText(a.text) !== normaliseText(b.text) && cosine(a.embedding!, b.embedding!) < 0.55) continue
      const r = comparePair(a, b, a.type === "DESCRIPTIVE" && b.type === "DESCRIPTIVE" ? await modelAnswerSim(a, b, answerCache) : undefined)
      if (r.verdict) pairs.push({ a: a.key, b: b.key, score: r.score, verdict: r.verdict, reasons: r.reasons, signals: r.signals })
    }
  }
  return pairs.sort((x, y) => y.score - x.score)
}
