import type { NextFunction, Request, Response } from "express"
import rateLimit from "express-rate-limit"
import { config } from "../config.js"
import { actorContext, writeAudit } from "../lib/db.js"
import type { Role } from "../generated/prisma/client.js"

export type SessionUser = { id: string; email: string; name: string; roles: Role[] }

declare module "express-session" {
  interface SessionData {
    user?: SessionUser
  }
}

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"])

/**
 * CSRF protection (NFR-02): state-changing requests must come from an allowed Origin.
 * Combined with SameSite cookies and a JSON-only API this blocks cross-site forgery.
 */
export function originCheck(req: Request, res: Response, next: NextFunction) {
  if (SAFE_METHODS.has(req.method)) return next()
  const origin = req.get("origin") ?? req.get("referer")
  if (!origin) return config.isTest ? next() : res.status(403).json({ error: "Missing origin" })
  const listed = config.allowedOrigins.some((o) => origin === o || origin.startsWith(o + "/"))
  // Same-origin requests are always fine, e.g. when the app is opened by LAN IP (http://192.168.x.x:8080).
  let sameHost = false
  try {
    sameHost = new URL(origin).host === req.get("host")
  } catch {
    sameHost = false
  }
  if (!listed && !sameHost) return res.status(403).json({ error: "Cross-origin request rejected" })
  next()
}

/** Makes the signed-in user available to the audit extension for the rest of the request. */
export function actor(req: Request, _res: Response, next: NextFunction) {
  actorContext.run({ actorId: req.session?.user?.id }, next)
}

/** Role check (FR-03). Denials are written to the audit log. */
export function requireRole(...roles: Role[]) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const user = req.session.user
    if (!user) return res.status(401).json({ error: "Not signed in" })
    if (!user.roles.some((r) => roles.includes(r))) {
      await writeAudit({ action: "access_denied", entity: "Route", entityId: `${req.method} ${req.originalUrl}` })
      return res.status(403).json({ error: "Forbidden" })
    }
    next()
  }
}

export function currentUser(req: Request): SessionUser {
  const user = req.session.user
  if (!user) throw Object.assign(new Error("Not signed in"), { status: 401 })
  return user
}

const limiterOptions = { standardHeaders: true, legacyHeaders: false, skip: () => config.isTest } as const

export const loginLimiter = rateLimit({ ...limiterOptions, windowMs: 15 * 60_000, limit: 20 })
export const submitLimiter = rateLimit({ ...limiterOptions, windowMs: 60_000, limit: 120 })
