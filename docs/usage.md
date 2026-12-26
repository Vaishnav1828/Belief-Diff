# Usage guide

- [Set up a repo](#set-up-a-repo)
- [Commands](#commands)
- [The website](#the-website)
- [VS Code](#see-it-in-vs-code)
- [Model providers](#model-providers)

## Set up a repo

From your `Belief-Diff` folder:

```
npm ci
npm run build
npm link -w belief-diff
```

`npm link` puts `bd` on your PATH, on Windows too. Then, in your own git repo:

```
bd init --provider ollama
bd pin "students can only see their own orders"
```

`bd init` creates `.belief-diff/` (a SQLite store and settings), saves the first
checkpoint, and adds Claude Code hooks to `.claude/settings.local.json`. Both are
kept out of git through `.git/info/exclude`, so your repo's tracked files don't
change. Use `--no-hooks` to skip the hooks. Then work as usual:

- **Every prompt** you give Claude Code saves a snapshot and, in the background,
  the extractor turns it into zero to three beliefs. Nothing is added to Claude's
  context.
- **When Claude stops**, a background check compares the code with your checkpoint.
- **When you start the next session**, you get a two-line summary if anything
  broke, pointing at `bd dashboard`.

**The checkpoint** is the code as it was when you ran `bd init` or last closed the
card (`bd ack`). Closing the card says "I know this code now", and the next check
compares against it.

## Commands

| Command | What it does |
|---|---|
| `bd pin "<belief>" [--kind K]` | add a belief you hold; the kind is guessed, `--kind` overrides |
| `bd list` | your beliefs, their status and the files they're anchored to |
| `bd check [--max N] [--no-probes] [--again ID,...]` | run the check now; `--again` re-checks the named beliefs with new model calls |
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

![The projects home, with the Belief Diff logo](images/website-home.png)

![A project's overview: status, the idea side and the code side, open breaks and the latest updates](images/website-overview.png)

- **Projects**: every repo you ran `bd init` in, with its health, open
  breaks and breaks per check. The list lives in `~/.belief-diff/projects.json`
  (paths only; each repo's beliefs stay in its own `.belief-diff/`).
- **Beliefs** (the idea side): every belief with its status, kind and
  source, searchable and filterable. Each belief has its own page: where it
  came from (your pin or your prompt), every verdict it got
  with the reason and evidence, and its probe tests.
- **Breaks**: the card, with **Fix**, **Pin as test**, **Re-run probe** and
  **Accept**.
- **Code** (the code side): the diff since the checkpoint with a note on the
  exact line where a belief broke, the commits (with what you asked for
  before each one and what was found after it) and the checkpoints.
- **Timeline**: ideas on the left, code on the right, on one line, so you
  can follow which change broke which belief.

![The timeline: prompts, beliefs and verdicts on the left, commits and checkpoints on the right](images/website-timeline.png)

![The code tab: the diff since the checkpoint, with a belief note on the line that weakened it](images/website-code.png)

It has a dark and a light theme, and runs only on your machine
(127.0.0.1). To share a read-only copy, run this in your repo:

```
bd export --all
```

It writes `belief-diff-site/`, plain files with your data baked in and local
paths replaced with `.` and `~`. Put it on any static host. The repo's
**Website demo** workflow publishes the canteen demo to GitHub Pages: run it from
the Actions tab after changing the site. Its data comes from `npx tsx demo/site/build-demo.ts`,
which plays the lunch demo in a fresh repo with scripted model answers, based on
runs of the local model (the probe tests are real).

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

![Belief Diff in VS Code: the panel, and review comments on the lines that broke two beliefs in a small sample repo](images/vscode-review-comments.png)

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

## Model providers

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
