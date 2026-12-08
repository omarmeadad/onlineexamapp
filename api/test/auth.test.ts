import { beforeEach, describe, expect, it } from "vitest"
import request from "supertest"
import { app, db, makeUser, PASSWORD, resetDb, signIn } from "./helpers.js"

beforeEach(resetDb)

describe("authentication", () => {
  it("TC-01 valid login creates a session and /me returns the user", async () => {
    const user = await makeUser("STUDENT")
    const agent = request.agent(app)
    const res = await agent.post("/api/auth/login").send({ email: user.email, password: PASSWORD })
    expect(res.status).toBe(200)
    expect(res.body.user).toMatchObject({ email: user.email, roles: ["STUDENT"] })
    expect(res.body.user.passwordHash).toBeUndefined()
    const cookie = res.headers["set-cookie"][0]
    expect(cookie).toMatch(/HttpOnly/i)
    expect(cookie).toMatch(/SameSite=Lax/i)
    expect((await agent.get("/api/auth/me")).body.user.email).toBe(user.email)
  })

  it("TC-02 five wrong passwords lock the account, then the correct password is refused", async () => {
    const user = await makeUser("STUDENT")
    for (let i = 0; i < 4; i++) {
      expect((await request(app).post("/api/auth/login").send({ email: user.email, password: "wrong-password" })).status).toBe(401)
    }
    expect((await request(app).post("/api/auth/login").send({ email: user.email, password: "wrong-password" })).status).toBe(423)
    const res = await request(app).post("/api/auth/login").send({ email: user.email, password: PASSWORD })
    expect(res.status).toBe(423)
    const locked = await db.user.findUniqueOrThrow({ where: { id: user.id } })
    expect(locked.lockedUntil!.getTime()).toBeGreaterThan(Date.now() + 14 * 60_000)
  })

  it("logout ends the session on the server", async () => {
    const { agent } = await signIn("STUDENT")
    await agent.post("/api/auth/logout")
    expect((await agent.get("/api/auth/me")).status).toBe(401)
    expect(await db.session.count()).toBe(0)
  })

  it("deactivated users cannot sign in and lose existing sessions", async () => {
    const admin = await signIn("ADMIN")
    const { agent, user } = await signIn("STUDENT")
    await admin.agent.patch(`/api/users/${user.id}`).send({ isActive: false }).expect(200)
    expect((await agent.get("/api/student/exams")).status).toBe(401)
    expect((await request(app).post("/api/auth/login").send({ email: user.email, password: PASSWORD })).status).toBe(401)
  })
})

describe("authorisation", () => {
  it("TC-03 a student calling exam creation gets 403 and an access-denied audit entry", async () => {
    const { agent, user } = await signIn("STUDENT")
    const res = await agent.post("/api/exams").send({ title: "x", startTime: new Date(), endTime: new Date(), durationMin: 10 })
    expect(res.status).toBe(403)
    const entry = await db.auditLog.findFirst({ where: { action: "access_denied", actorId: user.id } })
    expect(entry?.entityId).toBe("POST /api/exams")
  })

  it("unauthenticated requests get 401", async () => {
    expect((await request(app).get("/api/exams")).status).toBe(401)
  })

  // Role × endpoint matrix: each row lists who may call it; everyone else must get 403.
  const matrix: [string, string, string[]][] = [
    ["get", "/api/users", ["ADMIN"]],
    ["get", "/api/audit", ["ADMIN"]],
    ["get", "/api/questions", ["ADMIN", "FACULTY"]],
    ["get", "/api/exams", ["ADMIN", "FACULTY", "EVALUATOR", "INVIGILATOR"]],
    ["get", "/api/student/exams", ["STUDENT"]],
    ["get", "/api/incidents", ["ADMIN", "INVIGILATOR"]],
    ["get", "/api/results/mine", ["STUDENT"]],
  ]
  const roles = ["ADMIN", "FACULTY", "INVIGILATOR", "EVALUATOR", "STUDENT"] as const

  for (const [method, path, allowed] of matrix) {
    it(`matrix: ${method.toUpperCase()} ${path}`, async () => {
      for (const role of roles) {
        const { agent } = await signIn(role)
        const res = await (agent as any)[method](path)
        if (allowed.includes(role)) expect(res.status, `${role} should be allowed`).not.toBe(403)
        else expect(res.status, `${role} should be denied`).toBe(403)
      }
    })
  }
})

describe("CSRF / origin check", () => {
  it("rejects a state-changing request from a foreign origin", async () => {
    const user = await makeUser("STUDENT")
    const res = await request(app).post("/api/auth/login").set("Origin", "https://evil.example").send({ email: user.email, password: PASSWORD })
    expect(res.status).toBe(403)
  })

  it("accepts a same-host origin (app opened by LAN IP)", async () => {
    const user = await makeUser("STUDENT")
    const res = await request(app).post("/api/auth/login").set("Host", "192.168.1.20:8080").set("Origin", "http://192.168.1.20:8080").send({ email: user.email, password: PASSWORD })
    expect(res.status).toBe(200)
  })

  it("accepts the configured origin", async () => {
    const user = await makeUser("STUDENT")
    const res = await request(app).post("/api/auth/login").set("Origin", "http://localhost:5173").send({ email: user.email, password: PASSWORD })
    expect(res.status).toBe(200)
  })
})

describe("input validation", () => {
  it("rejects unknown fields", async () => {
    const res = await request(app).post("/api/auth/login").send({ email: "a@b.co", password: "x", admin: true })
    expect(res.status).toBe(400)
  })
})
