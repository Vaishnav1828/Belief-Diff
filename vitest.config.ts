import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    // The VS Code extension's tests run against a small stand-in for the editor API.
    alias: { vscode: fileURLToPath(new URL("./packages/vscode/test/vscode-stub.ts", import.meta.url)) },
  },
  test: {
    include: ["packages/*/test/**/*.test.ts", "spike/test/**/*.test.ts"],
    // `bd init` remembers each repo in ~/.belief-diff/projects.json; keep the tests' repos out of yours.
    env: { BD_HOME: mkdtempSync(join(tmpdir(), "bd-home-")) },
  },
});
