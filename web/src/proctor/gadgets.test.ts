import { describe, expect, it } from "vitest"
import { classifyGadgets, createGadgetJudge, decodeYolo, iou, type Detection, type GadgetHit } from "./gadgets"

const det = (label: string, score: number, box: [number, number, number, number]): Detection => ({ label, score, box })

describe("gadget classification", () => {
  it("maps COCO labels to devices and ignores low-confidence detections", () => {
    const hits = classifyGadgets([
      det("cell phone", 0.8, [0.6, 0.5, 0.1, 0.3]),
      det("laptop", 0.6, [0.1, 0.5, 0.4, 0.3]),
      det("tv", 0.5, [0.0, 0.0, 0.3, 0.3]),
      det("remote", 0.3, [0.2, 0.2, 0.05, 0.1]), // below 0.45
      det("cell phone", 0.2, [0.1, 0.1, 0.1, 0.2]), // below 0.35
    ])
    expect(hits.map((h) => h.device)).toEqual(["PHONE", "LAPTOP", "SCREEN"])
  })

  it("tells a tablet from a phone by box size and shape", () => {
    // 4:3 frame. Tall thin box → phone; large, squarer box → tablet.
    expect(classifyGadgets([det("cell phone", 0.7, [0.6, 0.4, 0.12, 0.35])])[0].device).toBe("PHONE")
    expect(classifyGadgets([det("cell phone", 0.7, [0.5, 0.4, 0.3, 0.35])])[0].device).toBe("TABLET")
    // A tilted phone has a wider box, but is still a phone.
    expect(classifyGadgets([det("cell phone", 0.5, [0.21, 0.57, 0.18, 0.39])])[0].device).toBe("PHONE")
    // Large but phone-shaped (held close to the camera) stays a phone.
    expect(classifyGadgets([det("cell phone", 0.7, [0.4, 0.1, 0.25, 0.8])])[0].device).toBe("PHONE")
  })

  it("treats a confident 'remote' as a phone (common confusion for a phone in a hand)", () => {
    expect(classifyGadgets([det("remote", 0.6, [0.5, 0.5, 0.05, 0.15])])).toMatchObject([{ device: "PHONE", label: "remote" }])
  })

  it("keeps only the most confident hit per device", () => {
    const hits = classifyGadgets([det("cell phone", 0.5, [0.1, 0.1, 0.1, 0.2]), det("cell phone", 0.9, [0.6, 0.1, 0.1, 0.2])])
    expect(hits).toHaveLength(1)
    expect(hits[0].confidence).toBe(0.9)
  })
})

describe("gadget temporal rule", () => {
  const phone: GadgetHit = { device: "PHONE", label: "cell phone", confidence: 0.8, box: [0, 0, 0.1, 0.2] }
  const tablet: GadgetHit = { ...phone, device: "TABLET" }
  const run = (frames: GadgetHit[][], step = 1500) => {
    const judge = createGadgetJudge()
    return frames.flatMap((f, i) => judge(i * step, f).map((h) => h.device))
  }

  it("needs 2 sightings in 4 frames, so one stray frame is ignored", () => {
    expect(run([[phone], [], [], [], [phone]])).toEqual([])
    expect(run([[phone], [], [phone]])).toEqual(["PHONE"])
  })

  it("reports each device separately, then keeps that device quiet for 15 s", () => {
    expect(run(Array.from({ length: 8 }, () => [phone]))).toEqual(["PHONE"]) // 12 s → one flag
    expect(run(Array.from({ length: 13 }, () => [phone]))).toEqual(["PHONE", "PHONE"]) // 18 s → second flag
    expect(run([[phone, tablet], [phone, tablet]])).toEqual(["PHONE", "TABLET"])
  })
})

describe("YOLOv8 decoding", () => {
  it("reads boxes for gadget classes, undoes the letterbox scale, and suppresses overlaps", () => {
    const anchors = 3
    const out = new Float32Array(84 * anchors)
    const set = (row: number, i: number, v: number) => (out[row * anchors + i] = v)
    // Two overlapping phone boxes (anchors 0, 1) and one laptop (anchor 2), in 640-px letterbox space.
    ;[[320, 240, 64, 128, 67, 0.9], [322, 242, 64, 128, 67, 0.6], [160, 300, 200, 120, 63, 0.7]].forEach(([cx, cy, w, h, cls, s], i) => {
      set(0, i, cx); set(1, i, cy); set(2, i, w); set(3, i, h); set(4 + cls, i, s)
    })
    // Frame 1280×960 letterboxed into 640 → scale 0.5.
    const d = decodeYolo(out, 0.5, 1280, 960)
    expect(d.map((x) => x.label)).toEqual(["cell phone", "laptop"])
    expect(d[0].score).toBeCloseTo(0.9)
    expect(d[0].box[0]).toBeCloseTo((640 - 64) / 1280)
    expect(d[0].box[2]).toBeCloseTo(128 / 1280)
  })

  it("computes intersection over union", () => {
    expect(iou([0, 0, 1, 1], [0, 0, 1, 1])).toBe(1)
    expect(iou([0, 0, 1, 1], [2, 2, 1, 1])).toBe(0)
    expect(iou([0, 0, 2, 1], [1, 0, 2, 1])).toBeCloseTo(1 / 3)
  })
})
