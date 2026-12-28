import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// Development only: the api runs on :3000 and must list this origin in TERR_WEB_ORIGIN. In production the api serves
// the built files itself (TERR_WEB_DIR, D41), so there is one origin and no proxy.
const api = "http://localhost:3000";
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: Object.fromEntries(["/api", "/auth", "/me", "/oauth", "/mcp", "/.well-known", "/healthz", "/readyz"].map((p) => [p, api])),
  },
  build: { sourcemap: false, rolldownOptions: { input: { crm: "index.html", captions: "captions.html" } } },
});
