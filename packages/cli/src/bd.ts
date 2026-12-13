#!/usr/bin/env node
// Node's built-in SQLite prints an ExperimentalWarning on load. Hide that one
// warning (it would land in hook output) and keep every other warning.
process.removeAllListeners("warning");
process.on("warning", (w) => {
  if (w.name !== "ExperimentalWarning") console.warn(w.toString());
});

const { main } = await import("./main.js");
process.exitCode = await main(process.argv.slice(2));
