import { useState, type FormEvent } from "react"
import { Link } from "react-router-dom"
import { api, fmtDate, type Role } from "../api"
import { Alert, Badge, BatchSelect, Field, Loading, PageHeader, useAction, useLoad } from "../ui"

type Row = { id: string; email: string; name: string; roles: Role[]; batch: string | null; isActive: boolean; lockedUntil: string | null }
const ROLES: Role[] = ["ADMIN", "FACULTY", "INVIGILATOR", "EVALUATOR", "STUDENT"]

function RolePicker({ value, onChange }: { value: Role[]; onChange: (r: Role[]) => void }) {
  return (
    <div className="row">
      {ROLES.map((r) => (
        <label key={r} className="checkbox">
          <input type="checkbox" checked={value.includes(r)} onChange={(e) => onChange(e.target.checked ? [...value, r] : value.filter((x) => x !== r))} />
          {r.toLowerCase()}
        </label>
      ))}
    </div>
  )
}

export default function Users() {
  const { data, error, loading, reload } = useLoad(() => api.get<{ users: Row[] }>("/users"))
  const batchList = useLoad(() => api.get<{ batches: { name: string }[] }>("/users/batches"))
  const batches = batchList.data?.batches.map((b) => b.name) ?? []
  const [form, setForm] = useState({ name: "", email: "", password: "", roles: ["FACULTY"] as Role[], batch: "" })
  const [editing, setEditing] = useState<Row | null>(null)
  const create = useAction()
  const update = useAction()

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    const body = { ...form, batch: form.roles.includes("STUDENT") ? form.batch : null }
    const ok = await create.run(() => api.post("/users", body))
    if (ok) {
      setForm({ name: "", email: "", password: "", roles: form.roles, batch: form.batch })
      reload()
      batchList.reload()
    }
  }

  const save = async (patch: Partial<Omit<Row, "batch">> & { password?: string; batch?: string | null }) => {
    if (!editing) return
    const ok = await update.run(() => api.patch(`/users/${editing.id}`, patch))
    if (ok) {
      setEditing(null)
      reload()
      batchList.reload()
    }
  }

  return (
    <div className="stack">
      <PageHeader title="Staff accounts" subtitle={<>Faculty, evaluators, invigilators and administrators. Students are managed on the <Link to="/students">Students</Link> page.</>} />

      <form className="card stack" onSubmit={submit}>
        <h2>New staff account</h2>
        <Alert>{create.error}</Alert>
        <div className="grid-2">
          <Field label="Full name"><input className="input" required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
          <Field label="Email"><input className="input" type="email" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></Field>
          <Field label="Initial password" hint="At least 8 characters"><input className="input" type="password" minLength={8} required value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} /></Field>
        </div>
        <Field label="Roles"><RolePicker value={form.roles} onChange={(roles) => setForm({ ...form, roles })} /></Field>
        {form.roles.includes("STUDENT") && (
          <Field label="Batch"><BatchSelect value={form.batch} batches={batches} onChange={(batch) => setForm({ ...form, batch })} /></Field>
        )}
        <div><button className="btn btn-primary" disabled={create.busy || form.roles.length === 0}>Create account</button></div>
      </form>

      {editing && (
        <EditUser key={editing.id} user={editing} batches={batches} busy={update.busy} error={update.error} onCancel={() => setEditing(null)} onSave={save} />
      )}

      <Alert>{error}</Alert>
      {loading && !data ? <Loading /> : (
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>Name</th><th>Email</th><th>Roles</th><th>Batch</th><th>Status</th><th /></tr></thead>
            <tbody>
              {data?.users.filter((u) => u.roles.some((r) => r !== "STUDENT")).map((u) => {
                const locked = u.lockedUntil && new Date(u.lockedUntil) > new Date()
                return (
                  <tr key={u.id}>
                    <td>{u.name}</td>
                    <td>{u.email}</td>
                    <td>{u.roles.map((r) => r.toLowerCase()).join(", ")}</td>
                    <td className="small">{u.batch ?? "—"}</td>
                    <td>
                      {!u.isActive ? <Badge value="INACTIVE" /> : locked ? <span title={`Until ${fmtDate(u.lockedUntil)}`}><Badge value="LOCKED" /></span> : <Badge value="active" kind="success" />}
                    </td>
                    <td className="num"><button className="btn btn-sm" onClick={() => setEditing(u)}>Edit</button></td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}

function EditUser({ user, batches, busy, error, onCancel, onSave }: {
  user: Row; batches: string[]; busy: boolean; error: string; onCancel: () => void; onSave: (p: Partial<Omit<Row, "batch">> & { password?: string; batch?: string | null }) => void
}) {
  const [name, setName] = useState(user.name)
  const [roles, setRoles] = useState<Role[]>(user.roles)
  const [batch, setBatch] = useState(user.batch ?? "")
  const [password, setPassword] = useState("")
  return (
    <div className="card stack">
      <div className="row-between">
        <h2>Edit {user.email}</h2>
        <button className="btn btn-ghost btn-sm" onClick={onCancel}>Close</button>
      </div>
      <Alert>{error}</Alert>
      <div className="grid-2">
        <Field label="Full name"><input className="input" value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label="Reset password" hint="Leave empty to keep. Also unlocks the account."><input className="input" type="password" value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
      </div>
      <Field label="Roles"><RolePicker value={roles} onChange={setRoles} /></Field>
      {roles.includes("STUDENT") && <Field label="Batch"><BatchSelect value={batch} batches={batches} onChange={setBatch} /></Field>}
      <div className="row">
        <button className="btn btn-primary" disabled={busy || roles.length === 0} onClick={() => onSave({ name, roles, batch: roles.includes("STUDENT") ? batch : null, ...(password ? { password } : {}) })}>Save changes</button>
        {user.isActive
          ? <button className="btn btn-danger" disabled={busy} onClick={() => onSave({ isActive: false })}>Deactivate</button>
          : <button className="btn" disabled={busy} onClick={() => onSave({ isActive: true })}>Reactivate</button>}
      </div>
    </div>
  )
}
