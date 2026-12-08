import { describe, expect, it } from "vitest"
import { createJudge, type Frame } from "./judge"

/** Feeds frames every `step` ms and collects the flags raised. */
function run(frames: Omit<Frame, "t">[], step = 500) {
  const judge = createJudge()
  return frames.flatMap((f, i) => judge({ ...f, t: i * step }))
}
const face = { faces: 1, yaw: 0, pitch: 0, voice: false }
const times = <T,>(n: number, x: T) => Array.from({ length: n }, () => x)

describe("detection rules", () => {
  it("flags no face once after 3 s, and again only after the face returned", () => {
    expect(run([...times(8, { ...face, faces: 0 })])).toEqual(["NO_FACE"])
    expect(run([...times(8, { ...face, faces: 0 }), ...times(4, face), ...times(8, { ...face, faces: 0 })])).toEqual(["NO_FACE", "NO_FACE"])
    expect(run(times(5, { ...face, faces: 0 }))).toEqual([]) // 2 s is not enough
  })

  it("flags multiple faces after 2 s", () => {
    expect(run(times(6, { ...face, faces: 2 }))).toEqual(["MULTIPLE_FACES"])
  })

  it("flags looking away for 3 s, not a quick glance", () => {
    expect(run(times(4, { ...face, yaw: 0.8 }))).toEqual([])
    expect(run(times(8, { ...face, yaw: 0.8 }))).toEqual(["LOOKING_AWAY"])
    expect(run(times(8, { ...face, pitch: -0.7 }))).toEqual(["LOOKING_AWAY"])
  })

  it("flags sustained talking, with a 20 s cooldown", () => {
    expect(run(times(4, { ...face, voice: true }))).toEqual([])
    expect(run(times(8, { ...face, voice: true }))).toEqual(["TALKING"])
    expect(run(times(40, { ...face, voice: true }))).toEqual(["TALKING"])
  })

  it("stays quiet for a normal student", () => {
    expect(run(times(200, face))).toEqual([])
  })
})
