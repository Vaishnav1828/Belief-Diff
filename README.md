<p align="center">
  <img src="packages/dashboard/public/brand/mark-128.png" alt="Belief Diff logo: a brain, half blue and whole, half red and broken" width="96">
</p>

<h1 align="center">Belief Diff</h1>

<p align="center">
  <b><code>git diff</code> shows what changed in your code.<br>Belief Diff shows what changed in what you know.</b>
</p>

<p align="center">
  <a href="https://github.com/Vaishnav1828/Belief-Diff/actions/workflows/ci.yml"><img src="https://github.com/Vaishnav1828/Belief-Diff/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI status"></a>
</p>

<p align="center">
  <a href="https://youtu.be/4Pg3vKi2uTE">Demo video</a> ·
  <a href="https://vaishnav1828.github.io/Belief-Diff/">Live demo</a> ·
  <a href="#run-the-demo">Run the demo</a> ·
  <a href="#results">Results</a> ·
  <a href="docs/how-it-works.md">How it works</a> ·
  <a href="docs/usage.md">Usage guide</a>
</p>

**Demo video:** [Belief Diff: know what changed in what you know](https://youtu.be/4Pg3vKi2uTE)

You hand your codebase to AI coding agents and go to lunch. When you come back,
you don't get a 2,000-line diff to skim. You get one card: **"3 of your 7
beliefs broke or weakened."** Each one shows the line that did it and, where
possible, **a test that passed before the agent's change and fails after it.**

![The Belief Diff card for the demo app: "Students can only see their own orders" is PROVEN BROKEN by a probe test, and "Order total calculation lives in src/lib/pricing.js" is BROKEN](docs/images/breaks-proven-broken.png)

Built for [GenHacks](https://genhacks-open.devpost.com/) by **Giri Nikhil
Vaishnav** and **Sujit Sai Y**. Track: **AI, Agentic Systems, Cybersecurity, and
Dev Tools**. Work started on 12 December 2026.

## The problem

Coding agents write code faster than anyone can review it. Tests catch what
someone thought to test, and review catches what someone had time to read.
Neither one knows what **you** were relying on.

Every developer carries a mental model of their codebase: "students can only see
their own orders", "prices are whole paise", "the pricing code lives in
`src/lib/pricing.js`". When an agent quietly breaks one of those, the tests stay
green and the diff looks reasonable. You find out in production.

## What it does

A **belief** is one short, checkable claim about your repo that you rely on.

1. **Captures** beliefs from the prompts you give Claude Code, plus
   `bd pin "..."` for the ones you want to say out loud.
2. **Checks** them when the agent stops, against a checkpoint of the code you
   last signed off on.
3. **Proves** the serious ones. It writes a small **probe test** and runs it on
   both versions of the code. The probe must **pass on the old code** first. If
   it then fails on the new code, the belief is **PROVEN BROKEN**, with a real
   assertion such as `Ben got Asha's order 1`.
4. **Lets you act** in one click: **Fix** hands your agent a repair prompt,
   **Pin as test** keeps the probe in your repo for good, and **Accept** drops a
   belief you no longer hold.

You can use it from the terminal, a local website or VS Code.

### Why it isn't another code review bot

| | Code review bot | Belief Diff |
|---|---|---|
| Compares the change with | general rules for good code | what **you** said must stay true |
| Backs a finding with | an opinion | a test that passed before and fails now, or a label that says it's only likely |
| Leaves behind | a comment | a regression test that guards against the next agent |

Every verdict says how sure it is:

| Label | What it means |
|---|---|
| **PROVEN BROKEN** | a probe test passed on the old code and fails on the new code |
| **BROKEN** | a static check found it, with no model involved |
| **LIKELY BROKEN** / **LIKELY WEAKENED** | the model says so, and no test has proved it |

## Run the demo

You need [Node.js](https://nodejs.org/) 22.13 or newer and Git. There is **no
model to install and no API key**.

```
git clone https://github.com/Vaishnav1828/Belief-Diff.git
cd Belief-Diff
npm ci
npm run demo
```

This sets up a small campus canteen app in `../canteen-demo`, pins seven beliefs
about it, replays three agent changes, checks the beliefs and opens the
dashboard. The app's own tests still pass, but Belief Diff finds:

| Agent was asked to | What it did | Verdict |
|---|---|---|
| Make the orders page faster | added a cache keyed only by URL, so one student's orders are served to the next | **PROVEN BROKEN** |
| Tidy up | moved `src/lib/pricing.js` to `src/services/` | **BROKEN** |
| Let ops raise the open-order limit | moved the limit into an environment variable | **LIKELY WEAKENED** |

**What's real and what's scripted:** the app, the checks and the probe tests all
run live on your machine. The agents' changes are prepared, and the model's
answers are scripted, based on our runs of the local 7B model, so every run is the
same. The live demo site was built from the same script.

Then replay the fix from a second terminal, in the `Belief-Diff` folder:

```
node demo/scenario.mjs fix-cache
```

Click **Re-run probe** on belief #1 and it turns green. **Pin as test** saves the
probe to `tests/beliefs/`.

![After the fix: belief #1 is marked FIXED, its probe passes on both versions, and it is pinned as a test](docs/images/breaks-fixed-and-pinned.png)

To run the same story with a live model (Ollama, Gemini or Claude), see
[demo/README.md](demo/README.md).

## Results

### Benchmark: 30 agent changes on the canteen app

15 changes quietly break a belief. The other 15 are **harmless twins** that touch
the same code and keep it. A hand-written test confirms each one, and CI re-checks
them on Linux and Windows.

<!-- bench:start -->
| | App's own tests | Belief Diff, Qwen2.5 7B Instruct (local, Ollama) |
|---|---|---|
| Breaks caught | 1 of 15 | **6 of 15** |
| Breaks proven by a probe test | n/a | **1 of 15** |
| Harmless changes with no alarm | 15 of 15 | 15 of 15 |
| False alarms on another belief | n/a | 2, in 2 of 30 changes |
| PROVEN labels on a belief that still held | n/a | 0 |

155 model calls in 5 hours on a CPU, with no GPU and no API key. Every case and verdict is in [demo/benchmark/RESULTS.md](demo/benchmark/RESULTS.md).
<!-- bench:end -->

**How to read this.** A free 7B model caught six times as many breaks as the app's
own tests, and never put a PROVEN label on a belief that still held. It also missed
9 of 15, mostly subtle ones such as an off-by-one limit. Its two false alarms were
both on changes that really did break a different belief. We haven't run the full
benchmark on a larger hosted model yet.

### Gate 1: can a model tell a break from a harmless change?

Before building the product, we tested the core idea on 20 hand-written cases: one
break and one harmless twin for each of 10 beliefs. The pass mark was 16 of 20.

<!-- gate1:start -->
| Model | Judge (20 pairs) | False alarms on harmless twins | Extractor (10 prompts) |
|---|---|---|---|
| Gemini 4 Hydrogen | **20 / 20** | **0 / 10** | |
| Gemini 3.8 Flash | | | 9 / 10 |
<!-- gate1:end -->

The pairs and the runner are in [spike/](spike/README.md), and the benchmark
fixtures are in [demo/benchmark/](demo/benchmark/README.md).

## Use it on your own repo

From your `Belief-Diff` folder, build it and put `bd` on your PATH:

```
npm ci
npm run build
npm link -w belief-diff
```

Then, in any git repo:

```
bd init --provider ollama
bd pin "students can only see their own orders"
```

Now work with Claude Code as usual. A check runs each time it stops, and
`bd dashboard` opens the results. With any other agent, run `bd check` yourself.
`bd` needs a model for this: free and local with
[Ollama](https://ollama.com/download), or Gemini or Claude with an API key.

The [usage guide](docs/usage.md) covers every command, the website, the VS Code
extension and the model settings.

## How it works

```mermaid
flowchart LR
  P[Your prompts<br/>and bd pin] --> X[Extractor]
  X --> S[(Beliefs +<br/>checkpoint)]
  A[Agent stops] --> T{Files the belief<br/>is anchored to changed?}
  S --> T
  T -- no --> H[Still holds]
  T -- yes --> L{Location belief?}
  L -- yes --> ST[Static check:<br/>BROKEN or holds]
  L -- no --> J[LLM judge]
  J -- holds --> H
  J -- broken or weakened,<br/>access or behaviour --> PR[Probe test]
  PR --> W1[Run on checkpoint<br/>must pass]
  W1 --> W2[Run on new code]
  W2 -- fails --> PB[PROVEN BROKEN]
  W2 -- passes --> NC[LIKELY, not confirmed]
```

The cheapest checks run first, and a model is only asked when a static check can't
settle it. Probe tests run in throwaway git worktrees, so your working copy is
never touched. More in [docs/how-it-works.md](docs/how-it-works.md).

## Limitations and what's next

**Today**

- Automatic capture works with Claude Code only. `bd pin` and `bd check` work with
  any agent, or none.
- Probe tests cover access and behaviour beliefs, in JavaScript and TypeScript
  repos (Vitest or `node --test`).
- Static checks cover file locations only. Other kinds go to the model.
- A model can still be wrong, which is why only a probe that passed on the old code
  can say PROVEN.

**Planned, not built yet**

- Hooks for other coding agents, and Pytest probes.
- Static checks for import rules ("we never use axios") and database schemas.
- Shared team beliefs, checked in CI on every agent-written pull request.

## Repository layout

```
packages/
  core/         beliefs, extractor, judge, probe tests, model providers, git checkpoints, SQLite store
  cli/          the bd command, Claude Code hooks, dashboard server
  dashboard/    the website (React + Vite)
  vscode/       the VS Code extension
demo/           one-command demo, the canteen app and the prepared agent changes
  benchmark/    30 agent changes, 10 oracle tests, runner and results
  site/         builds the data for the live demo
spike/          gate 1: 20 belief/diff pairs and their runner
docs/           usage guide, how it works, Devpost text, screenshots
```

To run the checks:

```
npm run build
npm test
npm run spike:check
```

The full lunch-demo test also needs the canteen app's packages: run `npm ci` inside
`demo/canteen` first.

## Built with

GenHacks asks for every library, API and AI tool to be listed.

**AI models and tools**
- [Claude Code](https://claude.com/claude-code) (Anthropic): Belief Diff
  integrates with its hooks, and **it was used as an AI coding assistant to
  build this project**, including the code, tests, benchmark fixtures and
  this README
- [Ollama](https://ollama.com/): runs a local model for free; default
  [Qwen2.5-Coder](https://ollama.com/library/qwen2.5-coder) 7B (Alibaba Qwen team);
  the benchmark above ran [Qwen2.5](https://ollama.com/library/qwen2.5) 7B Instruct
- [Gemini API](https://ai.google.dev/) (Google): Gemini 3.8 Flash and Gemini 4
  Hydrogen as judge and extractor on the free tier
- [Gemini](https://gemini.google.com/) (Google): generated the Belief Diff logo
- [Claude API](https://platform.claude.com/) (Anthropic): Claude Opus 5.5
  (`claude-opus-5-5`) as an alternative judge and extractor

**Libraries and tools**
- [ollama-js](https://github.com/ollama/ollama-js), [@google/genai](https://github.com/googleapis/js-genai),
  [@anthropic-ai/sdk](https://github.com/anthropics/anthropic-sdk-typescript): model clients
- [Zod](https://zod.dev/): schemas for beliefs and structured model output
- [jsdiff](https://github.com/kpdecker/jsdiff): unified diffs for the judge
- [TypeScript](https://www.typescriptlang.org/) and [Node.js](https://nodejs.org/) 22,
  including its built-in [`node:sqlite`](https://nodejs.org/api/sqlite.html)
- [Git](https://git-scm.com/): checkpoints and probe worktrees
- [tsx](https://github.com/privatenumber/tsx): runs the spike and the one-command demo
- [Vitest](https://vitest.dev/): tests, and the runner for probe tests in Vitest repos
- [React](https://react.dev/) and [Vite](https://vite.dev/): the dashboard
- [Express](https://expressjs.com/): the canteen demo app
- [GitHub Actions](https://github.com/features/actions) and [GitHub Pages](https://pages.github.com/): CI on Linux and Windows, and the live demo
- [VS Code extension API](https://code.visualstudio.com/api) and [@vscode/vsce](https://github.com/microsoft/vscode-vsce): the editor extension and its packaging
