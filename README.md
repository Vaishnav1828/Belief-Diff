# Belief Diff

> `git diff` shows what changed in your code. Belief Diff shows what changed in what you know.

You hand a codebase to AI coding agents and walk away. When you come back you
don't get a 2,000-line diff to skim. You get one card: **"3 of your 27 beliefs
about this codebase broke"**, each with the lines that broke it and, where
possible, a test that passed before the agent's change and fails after it.

A **belief** is one short, checkable claim about this repo that you hold and
rely on: "students can only see their own orders", "password reset links
expire after 15 minutes", "users.email is unique". Belief Diff captures them
from what you already do (prompts you give agents, `bd pin`, `// belief:`
comments), checks them after every agent run, and lets you **accept**, **fix**
or **pin** each one that broke.

Built for [GenHacks](https://genhacks-open.devpost.com/), track: AI, Agentic
Systems & Dev Tools. Work on this project started on 12 Dec 2026.

## Status

| Stage | State |
|---|---|
| Gate 1 spike: can the judge tell a broken belief from a harmless change? | **Passed: 20/20** on Gemini 4 Hydrogen, no false alarms; extractor 9/10 |
| Capture: Claude Code hooks, extractor, SQLite store, `bd pin` | Done: `bd` CLI in `packages/cli` |
| Verification ladder: triage, static checks, judge, probe tests | Triage by anchors, static location check, judge, cached verdicts. Probe tests not started |
| Dashboard card, Fix and Pin actions | Not started |
| Canteen demo app | Toy version in `spike/toy-repo` |
| Benchmark: 30 seeded agent changes | Not started |

## Quick start

Needs Node 22.

```bash
npm install
npm run build            # compile the packages (the spike also does this itself)
npm run spike:check      # validate the spike fixtures, no API calls
npm test                 # unit tests
```

To run the spike against a model, pick a provider. It works with **Ollama**
(a model on your own machine, free, no limits), **Gemini** (free tier is
enough) or **Claude**:

```bash
export GEMINI_API_KEY=...        # free key from https://aistudio.google.com/apikey
# or: ant auth login             # Claude API (or export ANTHROPIC_API_KEY=...)

npm run spike                    # judge 20 pairs + extract beliefs from 10 prompts
npm run spike -- --only judge    # judge only
npm run spike -- --case b01      # one case
```

Gemini is used whenever `GEMINI_API_KEY` is set; otherwise Claude. Override
with `--provider ollama|gemini|anthropic` (or `BELIEF_DIFF_PROVIDER`), and the model
with `--model` (or `BELIEF_DIFF_MODEL`). On Gemini the spike paces itself to
8 requests a minute to stay inside free-tier limits (`--rpm` to change it), so
a full run of 30 calls takes about 4 minutes. Free Gemini keys also have a
daily cap of about 20 requests per model; the spike stops as soon as it hits
one rather than retrying.

### Running locally with Ollama (free)

1. Install Ollama from [ollama.com/download](https://ollama.com/download)
   (macOS, Windows, Linux) and make sure it is running (the desktop app, or
   `ollama serve`).
2. Pull a model that fits your machine. The model has to fit in free memory
   (GPU memory if you have a GPU, otherwise RAM) with a few GB to spare:

   | Free memory | Model | Download |
   |---|---|---|
   | 8 GB | `ollama pull qwen2.5-coder:7b` (default) | 4.7 GB |
   | 16 GB | `ollama pull qwen2.5-coder:14b` | 9 GB |
   | 24 GB+ | `ollama pull qwen3-coder:30b` | 19 GB |

3. Run the spike:

   ```bash
   npm run spike -- --provider ollama                           # default model
   npm run spike -- --provider ollama --model qwen2.5-coder:14b # a bigger one
   ```

Ollama runs at `http://127.0.0.1:11434` by default (`OLLAMA_HOST` to change
it). The context window is raised to 16k tokens so the judge sees the whole
before and after code (`OLLAMA_NUM_CTX` to change it). A small local model
is weaker than Gemini or Claude, so expect a lower score; the spike tells
you exactly which cases it got wrong. For local models the spike loads the
model before the first call, sends one request at a time, and the judge asks
the model to write its reasoning before the verdict (hosted models keep the
plain prompt). That small-model guidance was written after seeing
`qwen2.5-coder:7b` score 11/20 on this same spike, so its score here is
optimistic; the 30-change benchmark is the fair test. Without a GPU, a full run can take
10 to 30 minutes.

| Provider | Judge and extractor | Triage (planned) |
|---|---|---|
| Ollama | `qwen2.5-coder:7b` | `qwen2.5-coder:7b` |
| Gemini | `gemini-3.8-flash` | `gemini-3.8-flash` |
| Claude | `claude-opus-5-5` | `claude-haiku-5-5` |

It prints each verdict, the score against the gate and writes a full report to
`spike/results/<timestamp>/report.md`. On Claude a full run costs well under a dollar; on Ollama or a Gemini free-tier key it costs nothing.

## Using it on a repo

```bash
npm install && npm run build
npm link -w belief-diff          # puts `bd` on your PATH (Windows too)

cd path/to/your/repo             # any git repo
bd init --provider gemini        # or ollama / anthropic
bd pin "students can only see their own orders"
bd pin "rate limiting lives in src/middleware/rateLimit.ts"
```

`bd init` creates `.belief-diff/` (the SQLite store and settings), saves the
first checkpoint, and adds three Claude Code hooks to
`.claude/settings.local.json`. Both are kept out of git through
`.git/info/exclude`, so your repo's files don't change. After that you work
as usual:

- **Every prompt** you give Claude Code saves a checkpoint and, in the
  background, the extractor turns it into zero to three beliefs. Nothing is
  added to Claude's context.
- **When Claude stops**, a background check compares the code to your
  checkpoint: beliefs whose files didn't change are skipped, location beliefs
  are settled without a model, and the rest go to the judge (at most 10 per
  check, set `maxJudged` in `.belief-diff/config.json`). Verdicts are cached,
  so checking the same code twice costs nothing.
- **When you start the next session**, you get a two-line summary if
  anything broke.

| Command | What it does |
|---|---|
| `bd pin "<belief>" [--kind K]` | add a belief you hold; the kind is guessed, `--kind` overrides |
| `bd list` | your beliefs, their status and the files they're anchored to |
| `bd check` | run the check now |
| `bd card` | show the last results again (no model calls) |
| `bd accept <id>` | you no longer hold a broken belief: remove it |
| `bd ack` | close the card: the code as it is now becomes the checkpoint |
| `bd mute <id>` / `bd unmute <id>` | stop or resume checking a belief |
| `bd log` | recent hook activity and errors |

Verdicts from the model are labelled **LIKELY BROKEN**; static checks are
labelled **BROKEN**. Probe tests that pass on the checkpoint and fail now
will add **PROVEN BROKEN** in a later step.

The store uses Node's built-in SQLite (`node:sqlite`, Node 22.13+), so
there is nothing native to compile on Windows.

## The gate 1 spike

`spike/toy-repo` is a small campus canteen app (Express + SQLite): students
log in, order food and see their orders; admins manage the menu and refunds.

Ten beliefs are pinned on it. For each belief there are two agent changes:
one that **breaks** it and one that **looks similar but keeps it**. The
harmless twin is the hard part: it touches the same lines, so a judge that
just pattern-matches on "the diff touched auth" raises a false alarm.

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

**Gate:** at least 16 of 20 verdicts right, counting a verdict as right when
it raises an alarm (broken or weakened) exactly when it should. If it fails,
narrow to access and behaviour beliefs and lean on probe tests.

**Result (13 Dec 2026):** `gemini-4-hydrogen` judged all 20 pairs right
(10 of 10 breaks caught, 0 false alarms on the 10 harmless twins).
`gemini-3.8-flash` extracted the expected beliefs from 9 of 10 prompts; the
miss turned the typo-fix prompt into a belief about the typo itself.

The spike also runs the belief **extractor** on 10 sample prompts, two of
which hold no belief at all ("clean up the codebase", "fix the typo"), to check
it doesn't invent beliefs.

## How it works

1. **Capture.** Claude Code hooks (`UserPromptSubmit`) send each prompt to the
   extractor, which keeps only claims that are specific, checkable and held by
   the developer. `bd pin "..."` adds one by hand.
2. **Checkpoint.** "What you know" is tied to a commit, saved when you prompt
   an agent or close the card.
3. **Check** (on `Stop` and `SessionStart`), cheapest first:
   triage (anchor overlap, then a fast model) → static checks (tree-sitter,
   imports, schema) → LLM judge (Ollama, Gemini or Claude) with structured verdicts → probe tests
   that must **pass on the checkpoint** before a failure after counts as proof.
4. **Act.** Accept, Fix (hands the agent a repair prompt) or Pin (commits the
   probe as a real test).

## Repository layout

```
packages/core     belief schema, judge, extractor, scoring, model providers (Ollama, Gemini, Claude),
                  git checkpoints, SQLite store, anchors, the check
packages/cli      the `bd` command and the Claude Code hook handlers
spike/            gate 1 spike: toy repo, 20 belief/diff pairs, 10 prompts, runner
```

## Built with

GenHacks asks for every library, API and AI tool to be credited. This list is
kept up to date as the project grows.

**AI models and tools**
- [Ollama](https://ollama.com/): runs a local model for free; default [Qwen2.5-Coder](https://ollama.com/library/qwen2.5-coder) 7B (Alibaba Qwen team)
- [Gemini API](https://ai.google.dev/) (Google): Gemini 3.8 Flash and Gemini 4 Hydrogen for the judge and extractor on the free tier
- [Claude API](https://platform.claude.com/) (Anthropic): Claude Opus 5.5 (`claude-opus-5-5`) as the alternative judge and extractor; Claude Haiku 5.5 (`claude-haiku-5-5`) planned for triage
- [Claude Code](https://claude.com/claude-code) (Anthropic): Belief Diff integrates with its hooks, and it was used as a coding assistant to build this project

**Libraries**
- [ollama-js](https://github.com/ollama/ollama-js): Ollama client
- [@google/genai](https://github.com/googleapis/js-genai): Gemini API client
- [@anthropic-ai/sdk](https://github.com/anthropics/anthropic-sdk-typescript): Claude API client
- [Zod](https://zod.dev/): schemas for beliefs and structured model output
- [jsdiff](https://github.com/kpdecker/jsdiff): unified diffs for the judge
- [TypeScript](https://www.typescriptlang.org/), [Node.js](https://nodejs.org/) 22, including its built-in [`node:sqlite`](https://nodejs.org/api/sqlite.html) (SQLite)
- [Git](https://git-scm.com/): checkpoints are git commits kept under `refs/belief-diff/`
- [tsx](https://github.com/privatenumber/tsx): runs the spike
- [Vitest](https://vitest.dev/): tests
- [GitHub Actions](https://github.com/features/actions): CI

**Planned** (added to the list above when they land): web-tree-sitter,
Express, React, Vite.
