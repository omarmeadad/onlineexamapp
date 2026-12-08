import { createApp } from "./app.js"
import { config } from "./config.js"
import { attachLive } from "./live.js"
import { autoSubmitOverdue } from "./modules/attempts.js"

const app = createApp()
const server = app.listen(config.port, () => console.log(`API listening on :${config.port}`))
attachLive(server, app.locals.sessionMiddleware) // WebSocket hub for live proctoring

// Auto-submit job (covers candidates who close the browser).
setInterval(() => {
  autoSubmitOverdue()
    .then((n) => n && console.log(`auto-submitted ${n} attempt(s)`))
    .catch((e) => console.error("auto-submit failed", e))
}, config.autoSubmitIntervalMs)
