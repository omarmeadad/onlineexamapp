// Joins each role's recorded segments (recordings/raw/<role>/*.webm, in order) into one MP4 per role:
// recordings/1-faculty.mp4 … recordings/5-admin.mp4. Needs ffmpeg on the PATH.
import { execFileSync } from "node:child_process"
import { existsSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"

const root = resolve(import.meta.dirname, "../recordings")
const order = ["faculty", "student", "invigilator", "evaluator", "admin"]
order.forEach((role, i) => {
  const dir = resolve(root, "raw", role)
  if (!existsSync(dir)) return
  const parts = readdirSync(dir).filter((f) => f.endsWith(".webm") && !f.includes("access-")).sort()
  if (!parts.length) return
  const list = resolve(dir, "list.txt")
  writeFileSync(list, parts.map((p) => `file '${resolve(dir, p)}'`).join("\n"))
  const out = resolve(root, `${i + 1}-${role}.mp4`)
  execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", list,
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "26", "-pix_fmt", "yuv420p", "-r", "25", "-movflags", "+faststart", out])
  rmSync(list)
  console.log(`${out}  (${parts.length} segment${parts.length > 1 ? "s" : ""})`)
})
