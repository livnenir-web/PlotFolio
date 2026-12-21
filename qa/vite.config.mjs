// The dev server the morning tests use: PlotFolio's own Vite setup on a port of its own, so it never collides
// with `npm run dev` / `npm run tauri dev` (port 1420). Hot reload is off: a page under test must not reload
// because a file changed. Start and stop it with `node qa/lib/server.mjs start|stop`.
import { mergeConfig } from "vite";
import base from "../vite.config.ts";

const port = Number(process.env.QA_PORT ?? 1431);

export default mergeConfig(typeof base === "function" ? base({ command: "serve", mode: "development" }) : base, {
  server: {
    port,
    strictPort: true,
    host: "127.0.0.1",
    hmr: false,
    watch: { ignored: ["**/qa/**", "**/dev-out/**", "**/dist/**"] },
  },
});
