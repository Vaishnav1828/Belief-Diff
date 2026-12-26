# The demo

The story: you pinned seven beliefs about a campus canteen app (Express + SQLite),
then three agents worked on it while you were at lunch.

## With no model (recommended)

From the repo's root, after `npm ci`:

```
npm run demo
```

The three code changes are prepared and the model's answers are scripted, based on
our runs of the local 7B model. Everything else runs live, including the probe tests. Add `-- --force` to start over, or `-- --dir <folder>` to
put the demo repo somewhere else (the default is `../canteen-demo`).

## With a live model

You need [Ollama](https://ollama.com/download) running with
`ollama pull qwen2.5-coder:7b`, or a [Gemini or Claude key](../docs/usage.md#model-providers).
From the repo's root, one command per line:

```
npm ci
npm run build
node demo/setup.mjs --provider ollama
node demo/scenario.mjs lunch
cd ../canteen-demo
node ../Belief-Diff/packages/cli/dist/bd.js check
node ../Belief-Diff/packages/cli/dist/bd.js dashboard
```

If your clone isn't in a folder named `Belief-Diff`, use its name instead. Add
`--force` to `setup.mjs` to start over.

A check makes about six model calls. On a laptop without a GPU that takes about 10
to 15 minutes. Results are saved, so `bd card` and `bd dashboard` show them again
instantly, and `bd check --again 1` re-checks only belief #1. A small model's
answers vary, so a live run can differ from the scripted one.

## Replay the fix

From the repo's root:

```
node demo/scenario.mjs fix-cache
```

Then click **Re-run probe** in the dashboard. The **Fix** button starts Claude Code
on a repair prompt instead, or shows the prompt to paste if it isn't installed.

## What's in this folder

| Path | What it is |
|---|---|
| `offline.ts` | the one-command demo (`npm run demo`) |
| `setup.mjs`, `scenario.mjs` | set up the demo repo and replay an agent's change |
| `canteen/` | the canteen app |
| `scenarios/` | the prepared agent changes: `lunch` and `fix-cache` |
| `benchmark/` | [30 agent changes with oracle tests](benchmark/README.md) |
| `site/` | builds the data for the live demo on GitHub Pages |
