import { Router } from "express"
import bcrypt from "bcryptjs"
import { z } from "zod"
import { config } from "../config.js"
import { prisma, rawPrisma, writeAudit } from "../lib/db.js"
import { HttpError, validate } from "../lib/http.js"
import { loginLimiter } from "../middleware/security.js"
import { recordSecondSession } from "./monitoring.js"

export const authRouter = Router()

const LoginBody = z.object({ email: z.string().email().max(254), password: z.string().min(1).max(200) }).strict()

// Equalises timing when the email does not exist.
const DUMMY_HASH = bcrypt.hashSync("not-a-real-password", 10)

authRouter.post("/login", loginLimiter, validate({ body: LoginBody }), async (req, res) => {
  const { email, password } = req.body as z.infer<typeof LoginBody>
  const user = await rawPrisma.user.findUnique({ where: { email: email.toLowerCase() } })
  const ok = await bcrypt.compare(password, user?.passwordHash ?? DUMMY_HASH)

  if (!user || !user.isActive) throw new HttpError(401, "Invalid email or password")

  if (user.lockedUntil && user.lockedUntil > new Date()) {
    throw new HttpError(423, "Account locked. Try again later.")
  }

  if (!ok) {
    const failures = user.failedLogins + 1
    const lock = failures >= config.lockout.maxFailures
    await rawPrisma.user.update({
      where: { id: user.id },
      data: {
        failedLogins: lock ? 0 : failures,
        lockedUntil: lock ? new Date(Date.now() + config.lockout.minutes * 60_000) : null,
      },
    })
    await writeAudit({ action: lock ? "account_locked" : "login_failed", entity: "User", entityId: user.id, actorId: user.id })
    throw new HttpError(lock ? 423 : 401, lock ? "Account locked. Try again later." : "Invalid email or password")
  }

  await rawPrisma.user.update({ where: { id: user.id }, data: { failedLogins: 0, lockedUntil: null } })

  // Fresh session id on login prevents session fixation.
  await new Promise<void>((resolve, reject) => req.session.regenerate((e) => (e ? reject(e) : resolve())))
  const sessionUser = { id: user.id, email: user.email, name: user.name, roles: user.roles }
  req.session.user = sessionUser
  await new Promise<void>((resolve, reject) => req.session.save((e) => (e ? reject(e) : resolve())))

  await writeAudit({ action: "login", entity: "User", entityId: user.id, actorId: user.id })
  if (user.roles.includes("STUDENT")) await recordSecondSession(user.id, req.sessionID)

  res.json({ user: sessionUser })
})

authRouter.post("/logout", async (req, res) => {
  const userId = req.session.user?.id
  await new Promise<void>((resolve) => req.session.destroy(() => resolve()))
  res.clearCookie("sid")
  if (userId) await writeAudit({ action: "logout", entity: "User", entityId: userId, actorId: userId })
  res.json({ ok: true })
})

authRouter.get("/me", (req, res) => {
  if (!req.session.user) return res.status(401).json({ error: "Not signed in" })
  res.json({ user: req.session.user })
})

export async function hashPassword(password: string) {
  return bcrypt.hash(password, 12)
}

/** Ends every stored session for a user (used on deactivation or password change). */
export async function endSessionsFor(userId: string) {
  await prisma.$executeRaw`DELETE FROM "session" WHERE sess->'user'->>'id' = ${userId}`
}
