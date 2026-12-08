import { defineConfig } from "vitest/config";
import vue from "@vitejs/plugin-vue";

// Built into ../web_dist, which web.py serves: index.html at /, the assets under /static/.
// `pnpm dev` serves the app with hot reload and sends API calls to web.py on :8080.
export default defineConfig({
  plugins: [vue()],
  base: "/static/",
  build: {
    target: "es2022",
    outDir: "../web_dist",
    emptyOutDir: true,
  },
  server: {
    proxy: {
      "/api": "http://127.0.0.1:8080",
    },
  },
  test: {
    environment: "happy-dom",
    // a fixed zone for the local-day tests: at GMT+12 local midnight is noon GMT, where the
    // nights split, so a local day is exactly one night; day.test.ts tries zones where it isn't
    env: { TZ: "Pacific/Fiji" },
  },
});
