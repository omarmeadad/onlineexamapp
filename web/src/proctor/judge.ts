/**
 * Turns a stream of per-frame observations into flag events.
 * Pure and time-based, so the rules are easy to reason about (and to test):
 *
 *   NO_FACE         no face for 3 s                        (re-arms after the face is back for 1 s)
 *   MULTIPLE_FACES  2+ faces for 2 s                       (re-arms after 2 s with one face)
 *   LOOKING_AWAY    head turned > ~25° for 3 s             (re-arms after looking back for 1 s)
 *   TALKING         voice for 3 s                          (then quiet for 20 s)
 *
 * Gadgets (phone, tablet, laptop, second screen) have their own rule in gadgets.ts.
 */
export type Frame = { t: number; faces: number; yaw?: number; pitch?: number; voice: boolean }
export type Flag = "NO_FACE" | "MULTIPLE_FACES" | "LOOKING_AWAY" | "TALKING"

const AWAY_RAD = 0.45

export function createJudge() {
  const since: Partial<Record<string, number>> = {}
  const fired: Partial<Record<Flag, boolean>> = {}
  const quietUntil: Partial<Record<Flag, number>> = {}

  /** Tracks how long `cond` has been continuously true (key) and returns that duration. */
  const held = (key: string, cond: boolean, t: number) => {
    if (!cond) {
      delete since[key]
      return 0
    }
    since[key] ??= t
    return t - since[key]!
  }

  return function judge(f: Frame): Flag[] {
    const out: Flag[] = []
    const t = f.t

    // A condition fires once, then re-arms after the opposite has held for `rearm` ms.
    const latch = (flag: Flag, on: boolean, need: number, rearm: number) => {
      const onFor = held(`${flag}:on`, on, t)
      const offFor = held(`${flag}:off`, !on, t)
      if (!fired[flag] && onFor >= need) {
        fired[flag] = true
        out.push(flag)
      } else if (fired[flag] && offFor >= rearm) {
        fired[flag] = false
      }
    }
    // A condition fires, then stays quiet for `cooldown` ms.
    const cooled = (flag: Flag, on: boolean, need: number, cooldown: number) => {
      const onFor = held(`${flag}:on`, on, t)
      if (on && onFor >= need && t >= (quietUntil[flag] ?? 0)) {
        quietUntil[flag] = t + cooldown
        delete since[`${flag}:on`]
        out.push(flag)
      }
    }

    latch("NO_FACE", f.faces === 0, 3000, 1000)
    latch("MULTIPLE_FACES", f.faces >= 2, 2000, 2000)

    const turned = f.faces === 1 && (Math.abs(f.yaw ?? 0) > AWAY_RAD || Math.abs(f.pitch ?? 0) > AWAY_RAD)
    latch("LOOKING_AWAY", turned, 3000, 1000)

    cooled("TALKING", f.voice, 3000, 20_000)
    return out
  }
}
