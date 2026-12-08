/**
 * Sentence embeddings with all-MiniLM-L6-v2 (Sentence-BERT, 384 dimensions).
 *
 * The int8 ONNX model and its vocabulary are vendored in api/models/all-MiniLM-L6-v2,
 * so nothing is downloaded at runtime and question text never leaves the server.
 * The model runs on onnxruntime-node (CPU). Embeddings are mean-pooled over the
 * attention mask and L2-normalised, so the cosine similarity of two embeddings is
 * just their dot product.
 */
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

export const EMBEDDING_DIM = 384
const MAX_TOKENS = 256
const BATCH = 1 // int8 dynamic quantisation scales over the whole batch, so batching would make vectors depend on their neighbours

const MODEL_DIR = fileURLToPath(new URL("../../models/all-MiniLM-L6-v2/", import.meta.url))

// ---------- BERT uncased WordPiece tokenizer (same rules as the HF BertTokenizer) ----------

let vocab: Map<string, number> | null = null
function getVocab() {
  if (!vocab) {
    const words = readFileSync(`${MODEL_DIR}vocab.txt`, "utf8").split("\n")
    vocab = new Map()
    words.forEach((w, i) => w && vocab!.set(w, i))
  }
  return vocab
}

const isPunct = (ch: string) => {
  const cp = ch.codePointAt(0)!
  if ((cp >= 33 && cp <= 47) || (cp >= 58 && cp <= 64) || (cp >= 91 && cp <= 96) || (cp >= 123 && cp <= 126)) return true
  return /\p{P}/u.test(ch)
}
const isCjk = (cp: number) =>
  (cp >= 0x4e00 && cp <= 0x9fff) || (cp >= 0x3400 && cp <= 0x4dbf) || (cp >= 0x20000 && cp <= 0x2a6df) ||
  (cp >= 0x2a700 && cp <= 0x2b73f) || (cp >= 0x2b740 && cp <= 0x2b81f) || (cp >= 0x2b820 && cp <= 0x2ceaf) ||
  (cp >= 0xf900 && cp <= 0xfaff) || (cp >= 0x2f800 && cp <= 0x2fa1f)

/** Basic tokenizer: clean, lowercase, strip accents, split on whitespace and punctuation. */
export function basicTokens(text: string): string[] {
  let clean = ""
  for (const ch of text) {
    const cp = ch.codePointAt(0)!
    if (cp === 0 || cp === 0xfffd || (/\p{Cc}/u.test(ch) && !/\s/.test(ch))) continue
    clean += /\s/.test(ch) ? " " : isCjk(cp) ? ` ${ch} ` : ch
  }
  const lowered = clean.toLowerCase().normalize("NFD").replace(/\p{Mn}/gu, "")
  const out: string[] = []
  for (const word of lowered.split(" ")) {
    if (!word) continue
    let cur = ""
    for (const ch of word) {
      if (isPunct(ch)) {
        if (cur) out.push(cur)
        out.push(ch)
        cur = ""
      } else cur += ch
    }
    if (cur) out.push(cur)
  }
  return out
}

/** Greedy longest-match-first WordPiece. */
function wordPiece(word: string, v: Map<string, number>): number[] {
  const unk = v.get("[UNK]")!
  if ([...word].length > 100) return [unk]
  const ids: number[] = []
  let start = 0
  while (start < word.length) {
    let end = word.length
    let found: number | undefined
    while (start < end) {
      const piece = (start > 0 ? "##" : "") + word.slice(start, end)
      found = v.get(piece)
      if (found !== undefined) break
      end--
    }
    if (found === undefined) return [unk]
    ids.push(found)
    start = end
  }
  return ids
}

/** Token ids with [CLS] … [SEP], truncated to MAX_TOKENS. */
export function encode(text: string): number[] {
  const v = getVocab()
  const ids = basicTokens(text).flatMap((w) => wordPiece(w, v))
  return [v.get("[CLS]")!, ...ids.slice(0, MAX_TOKENS - 2), v.get("[SEP]")!]
}

// ---------- ONNX model ----------

type Ort = typeof import("onnxruntime-node")
let sessionPromise: Promise<{ ort: Ort; session: import("onnxruntime-node").InferenceSession }> | null = null

function getSession() {
  sessionPromise ??= (async () => {
    const ort = await import("onnxruntime-node")
    const session = await ort.InferenceSession.create(`${MODEL_DIR}model_quantized.onnx`, {
      executionProviders: ["cpu"],
      graphOptimizationLevel: "all",
      intraOpNumThreads: 2,
    })
    return { ort, session }
  })()
  return sessionPromise
}

/** Embeds texts in batches. Returns one unit-length Float32Array (384) per text. */
export async function embed(texts: string[]): Promise<Float32Array[]> {
  const { ort, session } = await getSession()
  const out: Float32Array[] = []
  for (let b = 0; b < texts.length; b += BATCH) {
    const chunk = texts.slice(b, b + BATCH).map(encode)
    const len = Math.max(...chunk.map((c) => c.length))
    const n = chunk.length
    const ids = new BigInt64Array(n * len)
    const mask = new BigInt64Array(n * len)
    chunk.forEach((c, i) => c.forEach((id, j) => {
      ids[i * len + j] = BigInt(id)
      mask[i * len + j] = 1n
    }))
    const feeds = {
      input_ids: new ort.Tensor("int64", ids, [n, len]),
      attention_mask: new ort.Tensor("int64", mask, [n, len]),
      token_type_ids: new ort.Tensor("int64", new BigInt64Array(n * len), [n, len]),
    }
    const result = await session.run(feeds)
    const hidden = result.last_hidden_state.data as Float32Array // [n, len, 384]
    for (let i = 0; i < n; i++) {
      const v = new Float32Array(EMBEDDING_DIM)
      const tokens = chunk[i].length
      for (let j = 0; j < tokens; j++) {
        const base = (i * len + j) * EMBEDDING_DIM
        for (let k = 0; k < EMBEDDING_DIM; k++) v[k] += hidden[base + k]
      }
      let norm = 0
      for (let k = 0; k < EMBEDDING_DIM; k++) {
        v[k] /= tokens
        norm += v[k] * v[k]
      }
      norm = Math.sqrt(norm) || 1
      for (let k = 0; k < EMBEDDING_DIM; k++) v[k] /= norm
      out.push(v)
    }
  }
  return out
}

/** Cosine similarity of two unit vectors. */
export function cosine(a: ArrayLike<number>, b: ArrayLike<number>) {
  let s = 0
  for (let i = 0; i < a.length; i++) s += a[i] * b[i]
  return s
}
