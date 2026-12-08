import { useState } from "react"
import { api } from "./api"
import { Alert, Empty, useAction } from "./ui"
import { pct, VERDICT_KIND, VERDICT_TEXT, type Verdict } from "./pages/Import"

type Brief = { id: string; code: string; type: string; text: string; topic: string }
type Scan = { scanned: number; pairs: { a: Brief; b: Brief; score: number; verdict: Verdict; reasons: string[] }[] }

/**
 * Runs the AI duplicate scan on demand (whole bank or one exam paper) and lists the pairs it found.
 * `url` is the API path, e.g. "/questions/duplicates" or "/exams/:id/duplicates".
 */
export function DuplicateScan({ url, label = "Scan for duplicates", scope }: { url: string; label?: string; scope: string }) {
  const [scan, setScan] = useState<Scan | null>(null)
  const run = useAction()
  return (
    <div className="stack-sm">
      <div className="row">
        <button className="btn btn-sm" disabled={run.busy} onClick={async () => {
          const r = await run.run(() => api.get<Scan>(url))
          if (r) setScan(r)
        }}>{run.busy ? "AI is comparing questions…" : label}</button>
        {scan && <span className="meta">{scan.scanned} questions in {scope} compared · {scan.pairs.length} possible duplicate pair(s)</span>}
      </div>
      <Alert>{run.error}</Alert>
      {scan && (scan.pairs.length === 0 ? <Empty>No duplicate questions found in {scope}.</Empty> : (
        <div className="list" aria-label="Possible duplicates">
          {scan.pairs.map((p) => (
            <div key={`${p.a.id}-${p.b.id}`} className={`list-item dup-pair dup-${p.verdict.toLowerCase()}`}>
              <span className={`badge badge-${VERDICT_KIND[p.verdict]}`}>{VERDICT_TEXT[p.verdict]} · {pct(p.score)}</span>
              <div className="grow stack-sm">
                <div><span className="mono meta">{p.a.code}</span> {p.a.text}</div>
                <div><span className="mono meta">{p.b.code}</span> {p.b.text}</div>
                <div className="small muted">{p.reasons.join(" · ")}</div>
              </div>
            </div>
          ))}
        </div>
      ))}
    </div>
  )
}
