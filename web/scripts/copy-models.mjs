// Copies the on-device AI models and the ONNX runtime into public/ so they are served
// from our own origin (no third-party CDN, works offline, fits the CSP).
import { copyFileSync, mkdirSync } from "node:fs"
const human = new URL("../node_modules/@vladmandic/human/models/", import.meta.url)
const ort = new URL("../node_modules/onnxruntime-web/dist/", import.meta.url)
const models = new URL("../public/models/", import.meta.url)
const ortDest = new URL("../public/ort/", import.meta.url)
mkdirSync(models, { recursive: true })
mkdirSync(ortDest, { recursive: true })
// Face detection and head pose (BlazeFace + FaceMesh).
for (const name of ["blazeface", "facemesh"]) {
  for (const ext of ["json", "bin"]) copyFileSync(new URL(`${name}.${ext}`, human), new URL(`${name}.${ext}`, models))
}
// Gadget detection (YOLOv8n, COCO), vendored in ai-models/ (see ai-models/README.md).
copyFileSync(new URL("../ai-models/yolov8n.onnx", import.meta.url), new URL("yolov8n.onnx", models))
// WebAssembly runtime for onnxruntime-web.
for (const f of ["ort-wasm-simd-threaded.wasm", "ort-wasm-simd-threaded.mjs"]) copyFileSync(new URL(f, ort), new URL(f, ortDest))
console.log("models copied to public/models and public/ort")
