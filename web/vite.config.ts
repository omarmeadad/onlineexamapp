import { defineConfig } from "vite"
import react from "@vitejs/plugin-react"

export default defineConfig({
  plugins: [react()],
  // The face/phone detection library is ~2 MB and loads only on exam pages.
  build: { chunkSizeWarningLimit: 2500 },
  // onnxruntime-web loads its own WebAssembly glue at runtime; pre-bundling would break those paths.
  optimizeDeps: { exclude: ["onnxruntime-web"] },
  server: { proxy: { "/api": { target: "http://localhost:4000", ws: true } } },
})
