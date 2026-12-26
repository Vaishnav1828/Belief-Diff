# Benchmark

30 agent changes on the canteen app, across 10 beliefs: 15 that quietly break a
belief (`b01` to `b15`) and 15 harmless twins that touch the same code and keep it
(`h01` to `h15`). Verdicts for every case are in [RESULTS.md](RESULTS.md).

## Check the fixtures (no model calls)

Each belief has a hand-written oracle test in `oracles/` that must pass on the
original app and every harmless twin, and fail on every break. From the repo's root:

```
npm ci
npm run build
cd demo/canteen
npm ci
cd ../..
node demo/benchmark/run.mjs --check
```

CI runs this on Linux and Windows.

## Run it with a model

```
node demo/benchmark/overnight.mjs
```

This runs all 30 cases on a local Ollama model (roughly 6 to 10 hours on a laptop
without a GPU), then gate 1, and writes the numbers into the main README and
`RESULTS.md`. Stop it with Ctrl+C at any time; running it again continues from the
last finished case. Pick another model with `--model qwen2.5-coder:14b`.

To choose the provider or run a few cases:

```
node demo/benchmark/run.mjs --provider gemini --only b01,h01,b02,h02
```

A full run makes about 200 model calls. Gemini and Claude runs ask for `--yes`
first, and `--resume demo/benchmark/results/<folder>` continues an earlier run.
