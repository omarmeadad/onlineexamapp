/**
 * Live proctoring hub (WebSocket at /api/live).
 *
 * - Students connect for their in-progress attempt; proctors (admin/invigilator) connect for an exam.
 * - The hub relays WebRTC signalling between a proctor and a student of the same exam,
 *   so camera, mic and screen flow browser-to-browser (no media passes through the server).
 * - The API pushes control messages (blocked / unblocked / terminated / reopened) to students
 *   and live activity (flags, presence, status) to proctors.
 */
import type { IncomingMessage, Server } from "node:http"
import type { RequestHandler } from "express"
import { WebSocketServer, WebSocket } from "ws"
import { config } from "./config.js"
import { rawPrisma } from "./lib/db.js"
import type { SessionUser } from "./middleware/security.js"

type Client = { id: string; ws: WebSocket; role: "student" | "proctor"; userId: string; examId: string; attemptId?: string; name: string }

const clients = new Map<string, Client>()
let nextId = 1

function send(c: Client, msg: unknown) {
  if (c.ws.readyState === WebSocket.OPEN) c.ws.send(JSON.stringify(msg))
}

/** Push to the student(s) connected for an attempt. No-op when nobody is connected. */
export function notifyStudent(attemptId: string, msg: Record<string, unknown>) {
  for (const c of clients.values()) if (c.role === "student" && c.attemptId === attemptId) send(c, msg)
}

/** Push to every proctor watching an exam. */
export function notifyProctors(examId: string, msg: Record<string, unknown>) {
  for (const c of clients.values()) if (c.role === "proctor" && c.examId === examId) send(c, msg)
}

const onlineAttempts = (examId: string) =>
  [...new Set([...clients.values()].filter((c) => c.role === "student" && c.examId === examId).map((c) => c.attemptId!))]

function originAllowed(req: IncomingMessage) {
  const origin = req.headers.origin
  if (!origin) return config.isTest
  if (config.allowedOrigins.includes(origin)) return true
  try {
    return new URL(origin).host === req.headers.host
  } catch {
    return false
  }
}

async function authorise(req: IncomingMessage, user: SessionUser): Promise<Omit<Client, "id" | "ws"> | null> {
  const url = new URL(req.url ?? "", "http://x")
  const role = url.searchParams.get("role")
  if (role === "student") {
    const attemptId = url.searchParams.get("attemptId") ?? ""
    const attempt = await rawPrisma.attempt.findUnique({ where: { id: attemptId } })
    if (!attempt || attempt.userId !== user.id || !user.roles.includes("STUDENT")) return null
    return { role, userId: user.id, examId: attempt.examId, attemptId, name: user.name }
  }
  if (role === "proctor") {
    const examId = url.searchParams.get("examId") ?? ""
    if (!user.roles.some((r) => r === "ADMIN" || r === "INVIGILATOR")) return null
    if (!(await rawPrisma.exam.findUnique({ where: { id: examId } }))) return null
    return { role, userId: user.id, examId, name: user.name }
  }
  return null
}

export function attachLive(server: Server, sessionMiddleware: RequestHandler) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024 })

  server.on("upgrade", (req, socket, head) => {
    if (!req.url?.startsWith("/api/live") || !originAllowed(req)) {
      socket.destroy()
      return
    }
    // Reuse the HTTP session: the cookie decides who is connecting.
    sessionMiddleware(req as any, {} as any, async () => {
      const user = (req as any).session?.user as SessionUser | undefined
      const info = user ? await authorise(req, user).catch(() => null) : null
      if (!info) {
        socket.write("HTTP/1.1 403 Forbidden\r\n\r\n")
        socket.destroy()
        return
      }
      wss.handleUpgrade(req, socket, head, (ws) => connected({ ...info, id: `c${nextId++}`, ws }))
    })
  })

  // Drop dead connections.
  const alive = new WeakSet<WebSocket>()
  setInterval(() => {
    for (const c of clients.values()) {
      if (!alive.has(c.ws)) c.ws.terminate()
      else {
        alive.delete(c.ws)
        c.ws.ping()
      }
    }
  }, 30_000).unref()

  function connected(c: Client) {
    clients.set(c.id, c)
    alive.add(c.ws)
    c.ws.on("pong", () => alive.add(c.ws))

    if (c.role === "student") {
      send(c, { type: "hello", id: c.id })
      notifyProctors(c.examId, { type: "presence", attemptId: c.attemptId, online: true })
    } else {
      send(c, { type: "hello", id: c.id, online: onlineAttempts(c.examId) })
    }

    c.ws.on("message", (raw) => {
      let msg: any
      try {
        msg = JSON.parse(String(raw))
      } catch {
        return
      }
      // Proctor asks to see a student: the student will send a WebRTC offer back to this proctor.
      if (msg?.type === "watch" && c.role === "proctor" && typeof msg.attemptId === "string") {
        for (const s of clients.values()) {
          if (s.role === "student" && s.attemptId === msg.attemptId && s.examId === c.examId) send(s, { type: "watch", viewer: c.id })
        }
        return
      }
      if (msg?.type === "unwatch" && c.role === "proctor" && typeof msg.attemptId === "string") {
        for (const s of clients.values()) {
          if (s.role === "student" && s.attemptId === msg.attemptId) send(s, { type: "unwatch", viewer: c.id })
        }
        return
      }
      // WebRTC signalling relay: only between a proctor and a student of the same exam.
      if (msg?.type === "signal" && typeof msg.to === "string") {
        const target = clients.get(msg.to)
        if (!target || target.examId !== c.examId || target.role === c.role) return
        send(target, { type: "signal", from: c.id, attemptId: c.attemptId ?? msg.attemptId, data: msg.data })
      }
    })

    c.ws.on("close", () => {
      clients.delete(c.id)
      if (c.role === "student") {
        notifyProctors(c.examId, { type: "presence", attemptId: c.attemptId, online: onlineAttempts(c.examId).includes(c.attemptId!) })
      } else {
        for (const s of clients.values()) if (s.role === "student" && s.examId === c.examId) send(s, { type: "unwatch", viewer: c.id })
      }
    })
  }
}
