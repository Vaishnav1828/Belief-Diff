import { defineConfig } from "vite";

// `bd dashboard` serves dist/ and the /api routes. For UI work, run `bd dashboard`
// in a demo repo and `npm run dev` here: Vite proxies /api to it.
export default defineConfig({
  oxc: { jsx: { runtime: "automatic" } },
  // Relative paths, so the same build works from `bd dashboard`, a folder and a GitHub Pages sub-path.
  base: "./",
  build: { outDir: "dist", emptyOutDir: true },
  server: { proxy: { "/api": { target: "http://127.0.0.1:4777", headers: { host: "127.0.0.1" } } } },
});
