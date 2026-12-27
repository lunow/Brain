import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath, URL } from "node:url";
import fs from "node:fs/promises";
import path from "node:path";
import type { Plugin } from "vite";
import pkg from "./package.json";

/** Dev-only: where src/lib/hitchLogger.ts writes one line per freeze
 *  (node_modules/.cache/hitches.log), and src/dev/selfTest.ts its results
 *  (selftest.log, read by scripts/selftest.sh). The app loads from this dev
 *  server under `pnpm tauri dev`, so a plain POST reaches it. */
function hitchLogPlugin(): Plugin {
  return {
    name: "hitch-log",
    configureServer(server) {
      const append = (route: string, name: string) =>
        server.middlewares.use(route, (req, res) => {
          let body = "";
          req.on("data", (chunk) => (body += chunk));
          req.on("end", async () => {
            const file = path.join(process.cwd(), "node_modules", ".cache", name);
            await fs.mkdir(path.dirname(file), { recursive: true });
            await fs.appendFile(file, body + "\n");
            res.statusCode = 204;
            res.end();
          });
        });
      append("/__dev_log", "hitches.log");
      append("/__selftest", "selftest.log");
    },
  };
}

const host = process.env.TAURI_DEV_HOST;

// https://vite.dev/config/
export default defineConfig(async () => ({
  plugins: [react(), hitchLogPlugin()],

  // package.json is bumped together with tauri.conf.json/Cargo.toml on
  // release (see CLAUDE.md), so it's the single source for the in-app badge.
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
  },

  // The default iife can't split chunks, and jsPDF's dynamic imports need to.
  worker: {
    format: "es",
  },

  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri`
      ignored: ["**/src-tauri/**"],
    },
  },
}));
