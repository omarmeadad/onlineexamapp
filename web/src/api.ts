export type Role = "ADMIN" | "FACULTY" | "INVIGILATOR" | "EVALUATOR" | "STUDENT"
export type User = { id: string; email: string; name: string; roles: Role[] }

export class ApiError extends Error {
  constructor(public status: number, message: string, public details?: unknown) {
    super(message)
  }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const isForm = body instanceof FormData
  const res = await fetch(`/api${path}`, {
    method,
    credentials: "same-origin",
    headers: body && !isForm ? { "Content-Type": "application/json" } : undefined,
    body: body === undefined ? undefined : isForm ? body : JSON.stringify(body),
  })
  const data = res.headers.get("content-type")?.includes("application/json") ? await res.json() : null
  if (!res.ok) {
    if (res.status === 401 && path !== "/auth/me" && path !== "/auth/login") window.dispatchEvent(new Event("session-expired"))
    throw new ApiError(res.status, data?.error ?? `Request failed (${res.status})`, data?.details)
  }
  return data as T
}

export const api = {
  get: <T>(path: string) => request<T>("GET", path),
  post: <T>(path: string, body?: unknown) => request<T>("POST", path, body ?? {}),
  put: <T>(path: string, body?: unknown) => request<T>("PUT", path, body ?? {}),
  patch: <T>(path: string, body?: unknown) => request<T>("PATCH", path, body ?? {}),
}

export function errorText(e: unknown): string {
  if (e instanceof ApiError) {
    const issues = Array.isArray(e.details) ? e.details.map((d: any) => (typeof d === "string" ? d : d?.message)).filter(Boolean) : []
    return issues.length ? `${e.message}: ${issues.join("; ")}` : e.message
  }
  return "Something went wrong. Please try again."
}

export const fmtDate = (d: string | Date | null | undefined) =>
  d ? new Date(d).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "—"

/** Value for <input type="datetime-local"> in local time. */
export function toLocalInput(d: string | Date) {
  const date = new Date(d)
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}
