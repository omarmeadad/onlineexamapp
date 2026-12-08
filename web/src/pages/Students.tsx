import { useRef, useState, type FormEvent } from "react"
import { api, type Role } from "../api"
import { Alert, Badge, BatchSelect, Empty, Field, groupByBatch, Loading, PageHeader, useAction, useLoad } from "../ui"

export type StudentRow = { id: string; email: string; name: string; roles: Role[]; batch: string | null; isActive: boolean; lockedUntil: string | null }

/** Loads all users plus the batch list. Students = users with the STUDENT role. */
export function useStudents() {
  const users = useLoad(() => api.get<{ users: StudentRow[] }>("/users"))
  const batches = useLoad(() => api.get<{ batches: { name: string; students: number }[] }>("/users/batches"))
  const students = users.data?.users.filter((u) => u.roles.includes("STUDENT")) ?? []
  return {
    students,
    batches: batches.data?.batches.map((b) => b.name) ?? [],
    loading: users.loading && !users.data,
    error: users.error || batches.error,
    reload: () => Promise.all([users.reload(), batches.reload()]),
  }
}

export default function Students() {
  const { students, batches, loading, error, reload } = useStudents()
  const [q, setQ] = useState("")
  const [showInactive, setShowInactive] = useState(true)
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())

  const filtered = students.filter(
    (s) => (showInactive || s.isActive) && (!q || `${s.name} ${s.email}`.toLowerCase().includes(q.toLowerCase())),
  )
  const groups = groupByBatch(filtered)
  const toggle = (b: string) => setCollapsed((c) => { const n = new Set(c); n.has(b) ? n.delete(b) : n.add(b); return n })

  return (
    <div className="stack">
      <PageHeader title="Students" subtitle="Students grouped by batch. Edit, move between batches, or deactivate here." />
      <AddStudents batches={batches} onDone={reload} />

      <div className="row-between">
        <input className="input grow" placeholder="Search name or email" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search students" />
        <label className="checkbox"><input type="checkbox" checked={showInactive} onChange={(e) => setShowInactive(e.target.checked)} /> Show deactivated</label>
      </div>

      <Alert>{error}</Alert>
      {loading ? <Loading /> : groups.length === 0 ? <Empty>No students{q && " match your search"}.</Empty> : groups.map(([batch, rows]) => (
        <BatchGroup key={batch || "none"} batch={batch} rows={rows} batches={batches} collapsed={collapsed.has(batch)} onToggle={() => toggle(batch)} onChange={reload} />
      ))}
    </div>
  )
}

function BatchGroup({ batch, rows, batches, collapsed, onToggle, onChange }: {
  batch: string; rows: StudentRow[]; batches: string[]; collapsed: boolean; onToggle: () => void; onChange: () => void
}) {
  const [renaming, setRenaming] = useState(false)
  const [newName, setNewName] = useState(batch)
  const rename = useAction()
  const active = rows.filter((r) => r.isActive).length

  const saveRename = async () => {
    const ok = await rename.run(() => api.patch(`/users/batches/${encodeURIComponent(batch)}`, { name: newName }))
    if (ok) { setRenaming(false); onChange() }
  }

  return (
    <section className={`group${collapsed ? " group-collapsed" : ""}`} aria-label={`Batch ${batch || "none"}`}>
      <div className="group-header">
        <button className="btn btn-sm btn-ghost" onClick={onToggle} aria-expanded={!collapsed}>{collapsed ? "▸" : "▾"}</button>
        {renaming ? (
          <>
            <input className="input grow" value={newName} onChange={(e) => setNewName(e.target.value)} aria-label="New batch name" />
            <button className="btn btn-sm btn-primary" disabled={rename.busy || !newName.trim()} onClick={saveRename}>Save</button>
            <button className="btn btn-sm" onClick={() => { setRenaming(false); setNewName(batch) }}>Cancel</button>
          </>
        ) : (
          <>
            <span className="group-title grow">{batch || "No batch"}</span>
            <span className="small muted">{active} active{rows.length > active && ` · ${rows.length - active} deactivated`}</span>
            {batch && <button className="btn btn-sm" onClick={() => setRenaming(true)}>Rename</button>}
          </>
        )}
      </div>
      <Alert>{rename.error}</Alert>
      {!collapsed && (
        <div className="group-body">
          {rows.map((s) => <StudentLine key={s.id} student={s} batches={batches} onChange={onChange} />)}
        </div>
      )}
    </section>
  )
}

function StudentLine({ student, batches, onChange }: { student: StudentRow; batches: string[]; onChange: () => void }) {
  const [editing, setEditing] = useState(false)
  const [form, setForm] = useState({ name: student.name, batch: student.batch ?? "", password: "" })
  const { busy, error, run } = useAction()
  const locked = student.lockedUntil && new Date(student.lockedUntil) > new Date()

  const patch = async (body: Record<string, unknown>) => {
    const ok = await run(() => api.patch(`/users/${student.id}`, body))
    if (ok) { setEditing(false); onChange() }
  }

  if (editing) {
    return (
      <div className="group-row">
        <div className="stack-sm grow">
          <Alert>{error}</Alert>
          <div className="grid-2">
            <Field label="Name"><input className="input" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
            <Field label="Batch"><BatchSelect value={form.batch} batches={batches} onChange={(batch) => setForm({ ...form, batch })} /></Field>
            <Field label="Reset password" hint="Optional. Also unlocks the account."><input className="input" type="password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} /></Field>
          </div>
          <div className="row">
            <button className="btn btn-sm btn-primary" disabled={busy || !form.name.trim()} onClick={() => patch({ name: form.name, batch: form.batch, ...(form.password ? { password: form.password } : {}) })}>Save</button>
            <button className="btn btn-sm" onClick={() => setEditing(false)}>Cancel</button>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className={`group-row${student.isActive ? "" : " inactive"}`}>
      <span className="grow">{student.name}</span>
      <span className="grow muted">{student.email}</span>
      {!student.isActive ? <Badge value="INACTIVE" /> : locked ? <Badge value="LOCKED" /> : null}
      <button className="btn btn-sm" onClick={() => setEditing(true)}>Edit</button>
      {student.isActive
        ? <button className="btn btn-sm" disabled={busy} onClick={() => patch({ isActive: false })}>Deactivate</button>
        : <button className="btn btn-sm" disabled={busy} onClick={() => patch({ isActive: true })}>Reactivate</button>}
      {error && <span className="small" role="alert">{error}</span>}
    </div>
  )
}

function AddStudents({ batches, onDone }: { batches: string[]; onDone: () => void }) {
  const [mode, setMode] = useState<"one" | "csv" | null>(null)
  const [one, setOne] = useState({ name: "", email: "", password: "", batch: "" })
  const [csv, setCsv] = useState({ password: "", batch: "" })
  const fileRef = useRef<HTMLInputElement>(null)
  const [result, setResult] = useState<{ created: number; errors: { row: number; email?: string; messages: string[] }[] } | null>(null)
  const { busy, error, setError, run } = useAction()

  const addOne = async (e: FormEvent) => {
    e.preventDefault()
    const ok = await run(() => api.post("/users", { ...one, roles: ["STUDENT"] }))
    if (ok) { setOne({ name: "", email: "", password: "", batch: one.batch }); onDone() }
  }

  const addCsv = async (e: FormEvent) => {
    e.preventDefault()
    const file = fileRef.current?.files?.[0]
    if (!file) return setError("Choose a CSV file first")
    const form = new FormData()
    form.append("file", file)
    form.append("password", csv.password)
    if (csv.batch) form.append("batch", csv.batch)
    const r = await run(() => api.post<{ created: number; errors: any[] }>("/users/import", form))
    if (r) { setResult(r); if (fileRef.current) fileRef.current.value = ""; onDone() }
  }

  if (!mode) {
    return (
      <div className="row">
        <button className="btn btn-primary" onClick={() => setMode("one")}>Add student</button>
        <button className="btn" onClick={() => setMode("csv")}>Upload students CSV</button>
      </div>
    )
  }

  return (
    <div className="card stack">
      <div className="row-between">
        <h2>{mode === "one" ? "Add student" : "Upload students"}</h2>
        <button className="btn btn-ghost btn-sm" onClick={() => { setMode(null); setResult(null); setError("") }}>Close</button>
      </div>
      <Alert>{error}</Alert>
      {mode === "one" ? (
        <form className="stack" onSubmit={addOne}>
          <div className="grid-2">
            <Field label="Full name"><input className="input" required value={one.name} onChange={(e) => setOne({ ...one, name: e.target.value })} /></Field>
            <Field label="Email"><input className="input" type="email" required value={one.email} onChange={(e) => setOne({ ...one, email: e.target.value })} /></Field>
            <Field label="Initial password" hint="At least 8 characters"><input className="input" type="password" minLength={8} required value={one.password} onChange={(e) => setOne({ ...one, password: e.target.value })} /></Field>
            <Field label="Batch"><BatchSelect value={one.batch} batches={batches} onChange={(batch) => setOne({ ...one, batch })} /></Field>
          </div>
          <div><button className="btn btn-primary" disabled={busy}>Add student</button></div>
        </form>
      ) : (
        <form className="stack" onSubmit={addCsv}>
          <p className="small muted">CSV columns: <code>name,email</code> and optionally <code>batch</code>. Rows without a batch go into the batch chosen below.</p>
          <input ref={fileRef} type="file" accept=".csv,.txt" className="input" aria-label="Students CSV file" />
          <div className="grid-2">
            <Field label="Batch for these students"><BatchSelect value={csv.batch} batches={batches} onChange={(batch) => setCsv({ ...csv, batch })} /></Field>
            <Field label="Initial password for all" hint="Students should change it after first sign-in"><input className="input" type="password" minLength={8} required value={csv.password} onChange={(e) => setCsv({ ...csv, password: e.target.value })} /></Field>
          </div>
          <div><button className="btn btn-primary" disabled={busy}>Upload</button></div>
          {result && (
            <Alert kind={result.errors.length ? "warning" : "success"}>
              Created {result.created} student(s).
              {result.errors.length > 0 && <ul>{result.errors.map((e, i) => <li key={i}>Row {e.row}{e.email && ` (${e.email})`}: {e.messages.join("; ")}</li>)}</ul>}
            </Alert>
          )}
        </form>
      )}
    </div>
  )
}
