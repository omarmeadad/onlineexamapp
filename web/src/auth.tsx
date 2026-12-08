import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react"
import { api, type Role, type User } from "./api"

type AuthState = {
  user: User | null
  loading: boolean
  login: (email: string, password: string) => Promise<void>
  logout: () => Promise<void>
  has: (...roles: Role[]) => boolean
}

const AuthContext = createContext<AuthState | null>(null)

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    api.get<{ user: User }>("/auth/me").then((r) => setUser(r.user)).catch(() => setUser(null)).finally(() => setLoading(false))
    const expired = () => setUser(null)
    window.addEventListener("session-expired", expired)
    return () => window.removeEventListener("session-expired", expired)
  }, [])

  const login = useCallback(async (email: string, password: string) => {
    const r = await api.post<{ user: User }>("/auth/login", { email, password })
    setUser(r.user)
  }, [])

  const logout = useCallback(async () => {
    await api.post("/auth/logout").catch(() => {})
    setUser(null)
  }, [])

  const has = useCallback((...roles: Role[]) => !!user?.roles.some((r) => roles.includes(r)), [user])

  return <AuthContext.Provider value={{ user, loading, login, logout, has }}>{children}</AuthContext.Provider>
}

export function useAuth() {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error("useAuth must be used inside AuthProvider")
  return ctx
}
