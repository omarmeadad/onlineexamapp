function required(name: string, fallback?: string): string {
  const value = process.env[name] ?? fallback
  if (!value) throw new Error(`Missing environment variable ${name}`)
  return value
}

const isProd = process.env.NODE_ENV === "production"

export const config = {
  isProd,
  isTest: process.env.NODE_ENV === "test",
  port: Number(process.env.PORT ?? 4000),
  // Restricted runtime role (no UPDATE/DELETE on audit_log). Falls back to DATABASE_URL in dev/test.
  databaseUrl: required("APP_DATABASE_URL", process.env.DATABASE_URL),
  sessionSecret: required("SESSION_SECRET", isProd ? undefined : "dev-only-secret-change-me"),
  // Origins allowed to send state-changing requests (CSRF protection).
  allowedOrigins: (process.env.ALLOWED_ORIGINS ?? "http://localhost:5173,https://localhost")
    .split(",")
    .map((o) => o.trim()),
  cookieSecure: process.env.COOKIE_SECURE === "true",
  sessionIdleMinutes: 30,
  lockout: { maxFailures: 5, minutes: 15 },
  upload: { maxBytes: 5 * 1024 * 1024, maxRows: 2000 },
  autoSubmitIntervalMs: 30_000,
  reconnectGapMs: 60_000,
}
