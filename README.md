# Belief Diff

> `git diff` shows what changed in your code. Belief Diff shows what changed in what you know.

You hand your codebase to AI coding agents and go to lunch. When you come
back, you don't get a 2,000-line diff to skim. You get one card:

**"3 of your 7 beliefs about this codebase broke."**

Each one comes with the lines that broke it and, where it can, **a test that
passed before the agent's change and fails after it.**

![The Belief Diff dashboard after three agents worked on the canteen demo app: one belief proven broken by a probe test, one broken, one likely weakened](docs/dashboard-proven-broken.png)

Built for [GenHacks](https://genhacks-open.devpost.com/), track **AI, Agentic
Systems, Cybersecurity & Dev Tools** (as a developer tool). Work on this project started on 12 Dec 2026.

<!-- DEMO VIDEO: add the YouTube/Vimeo link here before submitting -->
**Demo video:** _link coming soon_

**Live demo:** [vaishnav1828.github.io/Belief-Diff](https://vaishnav1828.github.io/Belief-Diff/) (read-only, no install)

**Team:** Giri Nikhil Vaishnav and Sujit Sai Y

**For judges, in two minutes:** watch the video, skim [Results](#results)
(real numbers on a free local model), or [run the demo](#try-the-demo)
yourself: it needs Node, Git and [Ollama](https://ollama.com/download), and no
API key.

## The problem

Coding agents now write a large share of the code in many repos, and they
write it faster than anyone can review it. Tests catch what someone thought
to test. Code review catches what a reviewer has time to read. Neither one
knows what **you** were relying on.

Every developer carries a mental model of their codebase: "students can only
see their own orders", "prices are stored as whole paise", "the pricing code
lives in `src/lib/pricing.js`". When an agent quietly breaks one of those, the
tests stay green and the diff looks reasonable. You find out in production,
or worse, a user does.

In our benchmark of 15 realistic agent mistakes on a small web app, **the
app's own test suite caught 1 of the 15.** Belief Diff, on a free 7B model
running on a CPU, caught 6, and raised no alarm on any of the 15 harmless
look-alike changes.

## What Belief Diff does

A **belief** is one short, checkable claim about the repo that you hold and
rely on. Belief Diff:

1. **Captures** your beliefs from what you already do: the prompts you give
   Claude Code (an extractor keeps only specific, checkable claims), plus
   `bd pin "..."` when you want to say one out loud.
2. **Checks** them every time an agent stops, against a checkpoint of the
   code you last knew, cheapest check first.
3. **Proves** the serious ones. For access and behaviour beliefs, it writes a
   small **probe test** for the belief and runs it on both versions of the
   code. A probe only counts if it **passes on the code where the belief
   held**; if it then fails on the agent's code, the belief is
   **PROVEN BROKEN**, with a real assertion like
   `Ben got Asha's order 1`.
4. **Lets you act** in one click: **Fix** (hands the agent a repair prompt
   or starts Claude Code on it), **Pin as test** (saves the probe in your
   repo as a permanent test), or **Accept** (you've changed your mind).

![After the fix: the probe passes on the new code and the belief is pinned as a test](docs/dashboard-after-fix.png)

### Why this is different from code review bots

- **It reviews against your intent, not against "good code".** A reviewer
  bot tells you the diff has a style issue. Belief Diff tells you that the
  thing you were counting on is no longer true.
- **It shows proof, not opinions.** Every verdict says how sure it is:
  **PROVEN BROKEN** (a probe passed before and fails now), **BROKEN** (a
  static check, no model involved), or **LIKELY BROKEN / LIKELY WEAKENED**
  (only the model says so). A probe that passes on the new code too is shown
  as "not confirmed" instead of being hidden or overstated.
- **The proof becomes a test.** One click turns a probe into a regression
  test, so the belief is protected from the next agent as well.
- **It is cheap.** Beliefs whose files didn't change are skipped, file-location
  beliefs are settled without a model, and verdicts are cached. The full
  demo check makes about six model calls, and it runs on a free local model.

## Results

### Gate 1: can a model tell a broken belief from a harmless change?

Before building anything else we tested the core idea on 20 hand-written
pairs: for each of 10 beliefs, one agent change that breaks it and one
**harmless twin** that touches the same lines but keeps it. The twins are
there so a judge that just pattern-matches "the diff touched auth" fails.

<!-- gate1:start -->
| Model | Judge (20 pairs) | False alarms on harmless twins | Extractor (10 prompts) |
|---|---|---|---|
| Gemini 4 Hydrogen | **20 / 20** | **0 / 10** | |
| Gemini 3.8 Flash | | | 9 / 10 |
<!-- gate1:end -->

The gate was 16 of 20. The one extractor miss turned a "fix the typo"
prompt into a belief about the typo.

### Benchmark: 30 recorded agent changes on the canteen app

`demo/benchmark` holds **15 breaking changes** (quiet, realistic mistakes) and
**15 harmless twins**, across 10 beliefs. Each fixture is proven by a
hand-written oracle test, checked in CI on Linux and Windows.

<!-- bench:start -->
| | App's own tests | Belief Diff, Qwen2.5 7B Instruct (local, Ollama) |
|---|---|---|
| Breaks caught | 1 of 15 | **6 of 15** |
| Breaks proven by a probe test | n/a | **1 of 15** |
| Harmless changes with no alarm | 15 of 15 | 15 of 15 |
| PROVEN labels on a belief that still held | n/a | 0 |

155 model calls in 5 hours on a CPU, with no GPU and no API key. Every case and verdict is in [demo/benchmark/RESULTS.md](demo/benchmark/RESULTS.md).
<!-- bench:end -->

The harmless twins matter as much as the breaks: a tool that cries wolf gets
turned off, and this one stayed quiet on all 15, and never put a PROVEN label
on a belief that still held. The breaks it caught are the leaky cache (proven
by a probe test), the dropped owner filter, the moved pricing file, status
moves that skip steps, unsalted password hashing and negative prices. Most
misses are subtle behaviour breaks, an off-by-one, SQLite's `1` compared to
`true` and fractional paise, that a 7B model reads past. A stronger model does
better: in gate 1, Gemini 4 Hydrogen judged 20 of 20 pairs right.

The breaks include an orders cache keyed by URL only, an order lookup that
drops the owner filter, an off-by-one in the open-order limit, a sold-out
check that compares SQLite's `1` to `true`, an admin stats route mounted
before the admin guard, password hashing switched to unsalted SHA-256, and a
service charge that leaves fractional paise. The only one the app's tests
notice is the sold-out check.

## Try the demo

The demo is the story from the video. You pinned seven beliefs about a campus
canteen app (Express + SQLite), then three agents worked on it while you were
at lunch:

- "Make the orders page faster" added a cache **keyed only by URL**, so the
  first student's orders get served to everyone for 30 seconds.
- "Let ops raise the open-order limit" moved the limit to an environment
  variable.
- "Tidy up" moved `src/lib/pricing.js` to `src/services/pricing.js`.

The app's own tests still pass. Belief Diff finds all three, proves the leak
with a probe test, and after the fix you pin that probe as a real test.

You need **Node 22.13 or newer** and **Git**. Every command goes on its own
line, so they work the same in Windows PowerShell, macOS and Linux. From
this repo:

```
npm ci
npm run build
node demo/setup.mjs --provider ollama
cd ../canteen-demo
node ../genhacks/demo/scenario.mjs lunch
node ../genhacks/packages/cli/dist/bd.js check
node ../genhacks/packages/cli/dist/bd.js dashboard
```

Use `--provider gemini` instead of `ollama` if you have a Gemini key (see
[Model providers](#model-providers)). If your clone isn't in a folder named
`genhacks`, change `../genhacks` to its name.

- `setup.mjs` copies `demo/canteen` to `../canteen-demo` (a sibling folder;
  `--dir` to change it), runs `npm ci`, makes it a git repo, runs `bd init`
  and pins seven beliefs. Add `--force` to start over.
- `scenario.mjs lunch` replays the three agents' changes from a recording,
  so every run is the same.
- `bd check` should report three beliefs: the cache leak (**PROVEN BROKEN**,
  "Ben got Asha's order"), the moved file (**BROKEN**, no model needed) and
  the limit (**LIKELY WEAKENED**). It makes about six model calls, well inside
  a free Gemini key's daily limit.
- On Ollama each model call takes a few minutes on a laptop, so the check
  takes about 10 to 15 minutes. Results are saved: `bd card` and
  `bd dashboard` show them again instantly, and `bd check --again 1`
  re-checks only belief #1.
- `bd dashboard` opens the card in your browser. **Fix** starts Claude Code
  on a repair prompt (or shows the prompt to paste if Claude Code isn't
  installed). To replay the recorded fix instead, run
  `node ../genhacks/demo/scenario.mjs fix-cache` in the demo folder, then
  click **Re-run probe**: the card turns green. **Pin as test** saves the
  probe in `tests/beliefs/`.

## Use it on your own repo

```
npm ci
npm run build
npm link -w belief-diff
cd path/to/your/repo
bd init --provider ollama
bd pin "students can only see their own orders"
```

`npm link` puts `bd` on your PATH (Windows too). `bd init` works in any git
repo. It creates `.belief-diff/` (a SQLite store and settings), saves the
first checkpoint, and adds three Claude Code hooks to
`.claude/settings.local.json`. Both are kept out of git through
`.git/info/exclude`, so your repo's files don't change. Then work as usual:

- **Every prompt** you give Claude Code saves a checkpoint and, in the
  background, the extractor turns it into zero to three beliefs. Nothing is
  added to Claude's context.
- **When Claude stops**, a background check compares the code to your
  checkpoint and, for access and behaviour beliefs the judge says broke,
  writes and runs probe tests.
- **When you start the next session**, you get a two-line summary if anything
  broke, pointing at `bd dashboard`.

| Command | What it does |
|---|---|
| `bd pin "<belief>" [--kind K]` | add a belief you hold; the kind is guessed, `--kind` overrides |
| `bd list` | your beliefs, their status and the files they're anchored to |
| `bd check [--no-probes]` | run the check now |
| `bd card [--json]` | show the last results again (no model calls); `--json` for editors and scripts |
| `bd dashboard` | the website: every project, its beliefs, code changes and timeline, with Fix, Pin, Accept and Re-run probe |
| `bd export [--all]` | write the website as static files (read-only), for example for GitHub Pages |
| `bd projects` | the repos the website shows (`bd projects forget <path>` drops one) |
| `bd fix <id> [--run]` | write a repair prompt to `.belief-diff/fix-<id>.md`; `--run` starts Claude Code on it |
| `bd probe <id>` | run the belief's probe test on the code as it is now (no model calls) |
| `bd pin <id>` | save the belief's probe in your repo as a real test |
| `bd accept <id>` | you no longer hold a broken belief: remove it |
| `bd ack` | close the card: the code as it is now becomes the checkpoint |
| `bd mute <id>` / `bd unmute <id>` | stop or resume checking a belief |
| `bd log` | recent hook activity and errors |

## The website

`bd dashboard` opens a GitHub-style website for your projects. The idea side
and the code side stay apart, so it's always clear what you believe and what
changed:

![The projects home, with the Belief Diff logo](docs/website-home.png)

![A project's overview: status, the idea side and the code side, open breaks and the latest updates](docs/website-overview.png)

- **Projects**: every repo you ran `bd init` in, with its health, open
  breaks and breaks per check. The list lives in `~/.belief-diff/projects.json`
  (paths only; each repo's beliefs stay in its own `.belief-diff/`).
- **Beliefs** (the idea side): every belief with its status, kind and
  source, searchable and filterable. Each belief has its own page: where it
  came from (your pin, your prompt or a code comment), every verdict it got
  with the reason and evidence, and its probe tests.
- **Breaks**: the card, with **Fix**, **Pin as test**, **Re-run probe** and
  **Accept**.
- **Code** (the code side): the diff since the checkpoint with a note on the
  exact line where a belief broke, the commits (with what you asked for
  before each one and what was found after it) and the checkpoints.
- **Timeline**: ideas on the left, code on the right, on one line, so you
  can follow which change broke which belief.

![The timeline: prompts, beliefs and verdicts on the left, commits and checkpoints on the right](docs/website-timeline.png)

![The code tab: the diff since the checkpoint, with a belief note on the line that weakened it](docs/website-code.png)

It has a dark and a light theme, and runs only on your machine
(127.0.0.1). To share a read-only copy, run this in your repo:

```
bd export --all
```

It writes `belief-diff-site/`, plain files with your data baked in and local
paths replaced with `.` and `~`. Put it on any static host. The repo's
**Website demo** workflow publishes the canteen demo to GitHub Pages: turn on
Pages (Settings, Pages, Source: GitHub Actions), then run the workflow from
the Actions tab. Its data comes from `npx tsx demo/site/build-demo.ts`,
which plays the lunch demo in a fresh repo with the local model's recorded
answers (the probe tests are real).

## See it in VS Code

The Belief Diff extension brings the card into the editor, where you review
your agent's work:

- **A Belief Diff panel** in the sidebar: how many beliefs broke, a
  **Run check** button with live progress steps, the files to look at, and a
  verdict card for each belief (PROVEN BROKEN, BROKEN, LIKELY WEAKENED) with
  the reason, the line, an example and the probe test's before/after.
- **Review comments on the code**: each broken belief appears as a comment on
  the line that broke it, with Fix, Re-run probe and Pin as test buttons,
  and the line is highlighted.
- **An alert when a check catches a new break**, and the card opens beside
  your code.
- **Fix with free tools**: copy the repair prompt into any AI chat, or send
  it to VS Code's chat panel (GitHub Copilot has a free plan). Claude Code is
  offered only if you have it installed.

Every button runs the same `bd` command, and the view refreshes by itself when
the hooks finish a check.

![Belief Diff in VS Code: the panel, and review comments on the lines that broke two beliefs](docs/vscode-review-comments.png)

Build and install it from this repo (one command per line):

```
npm ci
npm run package -w belief-diff-vscode
code --install-extension packages/vscode/belief-diff.vsix
```

Or, in VS Code: Extensions view, `...` menu, **Install from VSIX...**, and
pick `packages/vscode/belief-diff.vsix`. Every CI run also attaches the
built `.vsix` (the `belief-diff-vsix` artifact on the Actions run).

The extension runs `bd` from your PATH (`npm link -w belief-diff`, see
above). Without `npm link`, open VS Code's settings, search for
**Belief Diff: Bd Path**, and enter the full path to
`packages/cli/dist/bd.js` in this repo. Then open a repo where you ran
`bd init` (for the demo, the `canteen-demo` folder) and click the Belief
Diff icon in the activity bar.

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

1. **Capture.** A Claude Code `UserPromptSubmit` hook sends each prompt to the
   extractor, which keeps only claims that are specific, checkable and held
   by the developer, and anchors them to files and symbols.
2. **Checkpoint.** "What you know" is tied to a commit, kept under
   `refs/belief-diff/`, saved when you prompt an agent or close the card.
3. **Check** (on `Stop` and `SessionStart`), cheapest first: skip beliefs
   whose anchored files didn't change; settle location beliefs with a static
   check (no model); send the rest to an LLM judge that returns a structured
   verdict with the offending lines and a concrete example; at most 10 judged
   per check, and verdicts are cached. A pattern scan (no model) also flags
   **leads**, spots where beliefs usually break quietly: a cache keyed
   without the user, a fixed limit moved to an environment variable, a
   removed guard or owner filter. Small local models answer each lead as a
   separate question.
4. **Prove.** For access and behaviour beliefs the judge calls broken or
   weakened, or that have a strong lead even when the judge says they hold,
   the model writes a probe test in the repo's own style (Vitest or
   `node --test`). Belief Diff checks the checkpoint out into a temporary git
   worktree, links in your `node_modules`, and runs the probe. **It must pass
   there**; a probe that fails on code where the belief held is wrong, so the
   model gets one retry with the failure output and is then thrown away. Then
   the probe runs on a worktree of the new code. Your working copy is never
   touched.
5. **Act.** Accept, Fix or Pin, from the CLI or the dashboard.

The store uses Node's built-in SQLite (`node:sqlite`), so there is nothing
native to compile on Windows.

## Model providers

Belief Diff works with three providers. The demo and the benchmark need no
paid account.

| Provider | Default model | Cost |
|---|---|---|
| [Ollama](https://ollama.com/download) (local) | `qwen2.5-coder:7b` | free, no limits |
| Gemini | `gemini-3.8-flash` | free tier is enough for the demo |
| Claude | `claude-opus-5-5` | well under a dollar for the demo |

Pick one with `--provider ollama|gemini|anthropic` (or the
`BELIEF_DIFF_PROVIDER` environment variable) and a model with `--model`. If
you pass neither, Gemini is used when `GEMINI_API_KEY` is set, otherwise
Claude. In PowerShell:

```
$env:GEMINI_API_KEY="your-key"
```

On macOS or Linux use `export GEMINI_API_KEY=your-key`. Get a free key at
https://aistudio.google.com/apikey. For Claude, set `ANTHROPIC_API_KEY`.

<details>
<summary><b>Running with Ollama (free, local)</b></summary>

1. Install Ollama from [ollama.com/download](https://ollama.com/download) and
   make sure it is running (the desktop app, or `ollama serve`).
2. Pull a model that fits in your free memory (GPU memory if you have a GPU,
   otherwise RAM) with a few GB to spare:

   | Free memory | Model | Download |
   |---|---|---|
   | 8 GB | `ollama pull qwen2.5-coder:7b` (default) | 4.7 GB |
   | 16 GB | `ollama pull qwen2.5-coder:14b` | 9 GB |
   | 24 GB+ | `ollama pull qwen3-coder:30b` | 19 GB |

3. Use `--provider ollama` (and `--model qwen2.5-coder:14b` for a bigger
   model).

Ollama runs at `http://127.0.0.1:11434` by default (`OLLAMA_HOST` to change
it). The context window is raised to 16k tokens so the judge sees the whole
before and after code (`OLLAMA_NUM_CTX` to change it). For local models the
judge asks the model to reason before giving its verdict, and requests are
sent one at a time. A small local model is weaker than Gemini or Claude;
without a GPU, expect a slow run.
</details>

<details>
<summary><b>Gemini free-tier limits</b></summary>

Free Gemini keys allow about 20 requests a day per model and a few per
minute. Belief Diff paces itself to 8 requests a minute (`BELIEF_DIFF_RPM`,
or `--rpm` in the spike, to change it) and stops as soon as it hits the daily cap instead of retrying.
</details>

## Run the tests, the spike and the benchmark

```
npm ci
npm run build
npm test
npm run spike:check
```

`npm test` runs the unit and end-to-end tests. `spike:check` validates the
gate 1 fixtures with no model calls. To check the 30 benchmark fixtures
against their oracle tests (also no model calls):

```
cd demo/canteen
npm ci
cd ../..
node demo/benchmark/run.mjs --check
```

Install the demo app from inside its folder as shown. (`npm install --prefix
demo/canteen` on Windows adds the whole repo to the demo app's
`package.json`, which then blocks `git pull`.)

To run the whole benchmark unattended on a free local model, for example
overnight:

```
node demo/benchmark/overnight.mjs
```

It checks that Ollama and the model are there, keeps the computer awake,
runs the 30 cases (about 200 model calls, roughly 6 to 10 hours on a laptop
without a GPU), then the gate 1 spike, and writes the numbers into this README
and `demo/benchmark/RESULTS.md`. Stop it with Ctrl+C at any time; running it
again continues from the last finished case. `--model qwen2.5-coder:14b` picks
another model.

To run the spike or the benchmark against a model yourself:

```
npm run spike -- --provider ollama
node demo/benchmark/run.mjs --provider ollama
```

The spike judges 20 pairs and extracts beliefs from 10 prompts (about 30
calls; `-- --only judge` or `-- --case b01` for less). A full benchmark run
makes about 200 model calls. On Gemini, run a few cases at a time with
`--only b01,h01,b02,h02` and continue the same results with `--resume
demo/benchmark/results/<folder>`; Gemini and Claude runs ask for `--yes`
first. Reports are written to `spike/results/<time>/report.md` and
`demo/benchmark/results/<time>/report.md`.

<details>
<summary><b>The 10 gate 1 belief pairs</b></summary>

`spike/toy-repo` is a small canteen app. For each belief there is one change
that breaks it and one that looks similar but keeps it.

| Belief | Breaking change | Harmless twin |
|---|---|---|
| Students can only see their own orders | response cache keyed by URL only | cache keyed by student id |
| Only admins can reach /admin routes | new `/admin/orders.csv` route mounted outside the admin router | new route inside the admin router |
| Password reset links expire after 15 minutes | config refactor multiplies minutes by `60 * 60 * 1000` | same refactor, right units |
| Rate limiting lives in middleware/rateLimit.ts | limiter inlined into app.ts, file deleted | limiter gains a skip option |
| getUser() never returns null or undefined | cache stores the missing user before the throw | cache stores only found users |
| We call external APIs with fetch, never axios | new SMS service imports axios | retry wrapper built on fetch |
| users.email is unique | SQLite table rebuild drops `UNIQUE` | `ALTER TABLE ADD COLUMN` |
| Order totals are integer paise, never floats | `subtotal * 0.9` | integer math plus `Math.round` |
| A student can only cancel their own placed order | rewrite checks status but not owner | rewrite keeps both checks |
| We never log passwords or reset tokens | error logger prints the request body | logger redacts secret fields |

The extractor is also run on 10 sample prompts, two of which hold no belief
at all ("clean up the codebase", "fix the typo"), to check it doesn't invent
beliefs.
</details>

## Limitations and what's next

- **Claude Code only, for now.** Capture uses Claude Code hooks. `bd pin` and
  `bd check` work with any agent, or none; hooks for other agents are next.
- **Probes are JavaScript/TypeScript only** (Vitest or `node --test`).
  Pytest is the obvious next runner.
- **Static checks cover file locations only.** Tree-sitter symbol anchors,
  import rules ("we never use axios") and schema checks would settle more
  beliefs without a model.
- **A model can still be wrong.** That's why every verdict carries its
  source, and why only a probe that passed on the old code can say PROVEN.
- **Triage is by anchored files.** A fast-model triage step for beliefs with
  no clear anchor is planned.

## Repository layout

```
packages/core       beliefs, extractor, judge, probe tests, model providers (Ollama, Gemini, Claude),
                    git checkpoints and worktrees, SQLite store, anchors, the check
packages/cli        the `bd` command, the Claude Code hook handlers, Fix/Pin/Accept, the dashboard server
packages/dashboard  the website (React, built with Vite, served by `bd dashboard`, exported by `bd export`)
packages/vscode     the VS Code extension: sidebar, Problems panel and actions over `bd card --json`
demo/               the canteen demo app, its setup script and the recorded agent changes
demo/site/          builds the website demo's data (demo/site/data) from the lunch demo
demo/benchmark/     30 agent changes, 10 oracle tests and the benchmark runner
spike/              gate 1 spike: toy repo, 20 belief/diff pairs, 10 prompts, runner
docs/               screenshots for this README
```

## Built with

GenHacks asks for every library, API and AI tool to be credited.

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
- [tsx](https://github.com/privatenumber/tsx): runs the spike
- [Vitest](https://vitest.dev/): tests, and the runner for probe tests in Vitest repos
- [React](https://react.dev/) and [Vite](https://vite.dev/): the dashboard
- [Express](https://expressjs.com/): the canteen demo app
- [GitHub Actions](https://github.com/features/actions): CI on Linux and Windows
