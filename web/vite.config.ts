import { defineConfig } from "vite";

// Dev: proxy the REST API to the FastAPI backend so the browser stays same-origin.
// Override the target with VITE_API_TARGET when the backend runs on another port.
const apiTarget = process.env.VITE_API_TARGET ?? "http://localhost:8000";

export default defineConfig({
  server: {
    proxy: {
      "/api": { target: apiTarget, changeOrigin: true },
    },
  },
  // Emitted into web/dist, which FastAPI serves in production (see api.py).
  build: { outDir: "dist" },
});
