import { useCallback, useEffect, useState, type ReactNode } from "react"
import { errorText } from "./api"

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="page-header">
      <div>
        <h1>{title}</h1>
        {subtitle && <p>{subtitle}</p>}
      </div>
      {actions && <div className="row">{actions}</div>}
    </div>
  )
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      {children}
      {hint && <span className="field-hint">{hint}</span>}
    </label>
  )
}

export function Alert({ kind = "danger", children }: { kind?: "danger" | "success" | "warning"; children: ReactNode }) {
  if (!children) return null
  return (
    <div className={`alert alert-${kind}`} role={kind === "danger" ? "alert" : "status"}>
      {children}
    </div>
  )
}

const BADGE: Record<string, string> = {
  PUBLISHED: "success", APPROVED: "success", SUBMITTED: "success", NO_ACTION: "success",
  DRAFT: "neutral", IN_PROGRESS: "accent", AUTO_SUBMITTED: "warning", WARNING: "warning",
  OPEN: "danger", ESCALATED: "danger", LOCKED: "danger", INACTIVE: "danger",
}

export function Badge({ value, kind }: { value: string; kind?: string }) {
  const k = kind ?? BADGE[value] ?? "neutral"
  return <span className={`badge ${k === "neutral" ? "" : `badge-${k}`}`}>{value.replace(/_/g, " ").toLowerCase()}</span>
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="empty">{children}</div>
}

/** Loads data on mount and exposes reload. Keeps pages free of fetch boilerplate. */
export function useLoad<T>(loader: () => Promise<T>, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState("")
  const [loading, setLoading] = useState(true)
  const reload = useCallback(() => {
    setLoading(true)
    return loader()
      .then((d) => {
        setData(d)
        setError("")
      })
      .catch((e) => setError(errorText(e)))
      .finally(() => setLoading(false))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps)
  useEffect(() => {
    reload()
  }, [reload])
  return { data, error, loading, reload, setData }
}

/** Wraps an async action with busy + error state. */
export function useAction() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const run = useCallback(async <T,>(fn: () => Promise<T>): Promise<T | undefined> => {
    setBusy(true)
    setError("")
    try {
      return await fn()
    } catch (e) {
      setError(errorText(e))
      return undefined
    } finally {
      setBusy(false)
    }
  }, [])
  return { busy, error, setError, run }
}

export function Loading() {
  return <div className="empty">Loading…</div>
}

/** Batch picker: existing batches, "no batch", or type a new one. */
export function BatchSelect({ value, onChange, batches, id }: { value: string; onChange: (v: string) => void; batches: string[]; id?: string }) {
  const known = value === "" || batches.includes(value)
  const [adding, setAdding] = useState(!known)
  if (adding) {
    return (
      <div className="row">
        <input id={id} className="input grow" placeholder="New batch name, e.g. BSIT-2026-C" value={value} autoFocus onChange={(e) => onChange(e.target.value)} />
        <button type="button" className="btn btn-sm btn-ghost" onClick={() => { setAdding(false); onChange("") }}>Cancel</button>
      </div>
    )
  }
  return (
    <select id={id} className="select" value={value} onChange={(e) => (e.target.value === "__new" ? (setAdding(true), onChange("")) : onChange(e.target.value))}>
      <option value="">No batch</option>
      {batches.map((b) => <option key={b} value={b}>{b}</option>)}
      <option value="__new">+ New batch…</option>
    </select>
  )
}

/** Tri-state checkbox (checked / unchecked / some selected). */
export function TriCheckbox({ checked, indeterminate, onChange, label }: { checked: boolean; indeterminate: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <input
      type="checkbox"
      aria-label={label}
      checked={checked}
      ref={(el) => { if (el) el.indeterminate = indeterminate }}
      onChange={(e) => onChange(e.target.checked)}
    />
  )
}

/** Groups items by batch; students without a batch come last. */
export function groupByBatch<T extends { batch: string | null }>(items: T[]): [string, T[]][] {
  const map = new Map<string, T[]>()
  for (const it of items) map.set(it.batch ?? "", [...(map.get(it.batch ?? "") ?? []), it])
  return [...map].sort(([a], [b]) => (a === "" ? 1 : b === "" ? -1 : a.localeCompare(b)))
}
