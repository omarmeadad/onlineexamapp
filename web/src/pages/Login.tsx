import { useState, type FormEvent } from "react"
import { useAuth } from "../auth"
import { Alert, Field, useAction } from "../ui"

export default function Login() {
  const { login } = useAuth()
  const [email, setEmail] = useState("")
  const [password, setPassword] = useState("")
  const { busy, error, run } = useAction()

  const submit = (e: FormEvent) => {
    e.preventDefault()
    run(() => login(email, password))
  }

  return (
    <div className="center-page">
      <form className="card login-card stack" onSubmit={submit}>
        <div className="stack-sm">
          <h1>Sign in</h1>
          <p className="muted small">Secure Role-based Online Examination System</p>
        </div>
        <Alert>{error}</Alert>
        <Field label="Email">
          <input className="input" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
        </Field>
        <Field label="Password">
          <input className="input" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        </Field>
        <button className="btn btn-primary" disabled={busy}>
          {busy ? "Signing in…" : "Sign in"}
        </button>
      </form>
    </div>
  )
}
