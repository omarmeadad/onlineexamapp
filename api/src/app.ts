import express from "express"
import session from "express-session"
import connectPg from "connect-pg-simple"
import helmet from "helmet"
import { config } from "./config.js"
import { errorHandler } from "./lib/http.js"
import { actor, originCheck } from "./middleware/security.js"
import { authRouter } from "./modules/auth.js"
import { usersRouter } from "./modules/users.js"
import { questionsRouter } from "./modules/questions.js"
import { examsRouter } from "./modules/exams.js"
import { attemptsRouter } from "./modules/attempts.js"
import { gradingRouter, resultsRouter } from "./modules/scoring.js"
import { incidentsRouter } from "./modules/monitoring.js"
import { auditRouter, reportsRouter } from "./modules/reports.js"
import { overviewRouter } from "./modules/overview.js"
import { reviewRouter } from "./modules/review.js"
import { proctorRouter, snapshotsRouter } from "./modules/proctor.js"
import { evidenceRouter } from "./modules/evidence.js"

export function createApp() {
  const app = express()
  app.set("trust proxy", 1) // behind Caddy
  app.disable("x-powered-by")

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] }, // API returns JSON only
      },
    }),
  )
  // Detections may carry a small camera snapshot; everything else stays small.
  const smallJson = express.json({ limit: "100kb" })
  const snapshotJson = express.json({ limit: "400kb" })
  app.use((req, res, next) => (req.path.endsWith("/detections") ? snapshotJson : smallJson)(req, res, next))

  const PgStore = connectPg(session)
  const sessionMiddleware = session({
      name: "sid",
      secret: config.sessionSecret,
      resave: false,
      saveUninitialized: false,
      rolling: true, // idle timeout: each request extends the session
      store: new PgStore({ conString: config.databaseUrl, tableName: "session", createTableIfMissing: false }),
      cookie: {
        httpOnly: true,
        secure: config.cookieSecure,
        sameSite: "lax",
        maxAge: config.sessionIdleMinutes * 60_000,
      },
    })
  app.use(sessionMiddleware)
  app.locals.sessionMiddleware = sessionMiddleware // reused by the live WebSocket hub
  app.use(originCheck)
  app.use(actor)

  app.get("/api/health", (_req, res) => res.json({ ok: true }))
  app.use("/api/auth", authRouter)
  app.use("/api/users", usersRouter)
  app.use("/api/questions", questionsRouter)
  app.use("/api/exams", examsRouter)
  app.use("/api/student", attemptsRouter)
  app.use("/api/grading", gradingRouter)
  app.use("/api/results", resultsRouter)
  app.use("/api/incidents", incidentsRouter)
  app.use("/api/reports", reportsRouter)
  app.use("/api/audit", auditRouter)
  app.use("/api/overview", overviewRouter)
  app.use("/api/review", reviewRouter)
  app.use("/api/proctor", proctorRouter)
  app.use("/api/snapshots", snapshotsRouter)
  app.use("/api/evidence", evidenceRouter)
  app.use("/api", (_req, res) => res.status(404).json({ error: "Not found" }))

  app.use(errorHandler)
  return app
}
