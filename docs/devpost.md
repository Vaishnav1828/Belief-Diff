# Devpost submission: Belief Diff

Copy each section into the matching field on the Devpost form.

---

## Project name

Belief Diff

## Elevator pitch (tagline, under 200 characters)

`git diff` shows what changed in your code. Belief Diff shows what changed in what you know, and proves it with a test that passed before the AI agent's change and fails after it.

## Track

AI, Agentic Systems, Cybersecurity & Dev Tools (pitched as a developer tool)

## Built with (tags)

typescript, node.js, sqlite, git, react, vite, vitest, express, claude-code, ollama, qwen, gemini, claude, zod

## Team

Giri Nikhil Vaishnav and Sujit Sai Y

## Links

- Code: https://github.com/Vaishnav1828/Belief-Diff
- Live demo: https://vaishnav1828.github.io/Belief-Diff/
- Demo video: https://youtu.be/4Pg3vKi2uTE
- Try it with no model and no API key: clone the repo, then `npm ci` and `npm run demo`

---

## About the project

### Inspiration

We hand more and more of our code to AI coding agents. You give Claude Code three jobs, go to lunch, and come back to a diff that looks reasonable and a test suite that is still green. But every developer carries a mental model of their codebase: "students can only see their own orders", "prices are whole paise", "the pricing code lives in `src/lib/pricing.js`". Agents quietly break those beliefs, and nothing tells you. Tests only check what someone thought to test, and review only catches what someone had time to read.

We wanted a tool that reviews an agent's work against **what you rely on**, not against "good code", and that shows proof instead of opinions.

### What it does

A **belief** is one short, checkable claim about your repo that you hold and rely on. Belief Diff:

1. **Captures** beliefs from what you already do: the prompts you give Claude Code (an extractor keeps only specific, checkable claims), plus `bd pin "..."` when you want to say one out loud.
2. **Checks** them every time an agent stops, against a checkpoint of the code you last signed off on, cheapest check first: beliefs the change can't affect are skipped, file-location beliefs are settled with a static check, and the rest go to an LLM judge.
3. **Proves** the serious ones. For access and behaviour beliefs, it writes a small **probe test** and runs it on both versions of the code in throwaway git worktrees. A probe only counts if it **passes on the code where the belief held**. If it then fails on the agent's code, the belief is **PROVEN BROKEN**, with a real assertion like `Ben got Asha's order 1`.
4. **Lets you act** in one click, inside **VS Code** or from the dashboard: **Fix** hands the agent a repair prompt (or starts Claude Code on it), **Pin as test** saves the probe in your repo as a permanent regression test, and **Accept** drops a belief you no longer hold.

You use it where you already work. The **VS Code extension** lists your beliefs in a sidebar and puts a review comment on the exact line that broke one. The **website** keeps the whole story of a project: its beliefs, breaks, code and a timeline of what happened. You can try a read-only copy in the live demo.

Every verdict says how sure it is: **PROVEN BROKEN** (a probe test), **BROKEN** (a static check, no model), or **LIKELY BROKEN / LIKELY WEAKENED** (only the model says so). A probe that also passes on the new code is shown as "not confirmed" instead of being hidden or overstated.

**The demo:** three agents work on a campus canteen app (Express + SQLite) while you're at lunch. One makes the orders page faster with a cache keyed only by URL, so Ben sees Asha's orders. One moves the open-order limit into an environment variable. One moves the pricing module. The app's own tests stay green. Belief Diff reports 3 of 7 beliefs broke, **proves the leak with a probe test**, and after the fix the probe goes green and becomes a real test in the repo.

### How we built it

- **TypeScript on Node 22**, as npm workspaces: `core` (beliefs, extractor, judge, probe tests, model providers, git checkpoints, store), `cli` (the `bd` command, Claude Code hooks, dashboard server), `dashboard` (the website, React + Vite) and `vscode` (the VS Code extension).
- **Claude Code hooks** (`UserPromptSubmit`, `Stop`, `SessionStart`) capture beliefs from prompts, run the check when an agent finishes, and show a two-line summary at the start of the next session. Nothing is added to Claude's context.
- **Checkpoints are git commits** under `refs/belief-diff/`, so "what you knew" is exact. Probe tests run in temporary **git worktrees** of the checkpoint and of the new code, with your `node_modules` linked in, so your working copy is never touched.
- **A verification ladder, cheapest first:** anchor triage, a static check for location beliefs, a pattern scan for **leads** (a cache keyed without the user, a fixed limit moved to an environment variable, a dropped owner filter), then the LLM judge, then probe tests. Verdicts are cached per belief and commit pair.
- **Pluggable models:** Ollama (free, local, default Qwen2.5-Coder 7B), Gemini (free tier) or Claude. Small local models get a think-first schema, worked examples, plain-text probe writing and retries with the failure output.
- **Storage** is Node's built-in `node:sqlite`, so there is nothing native to compile on Windows.
- **Evaluation first:** before building the product we ran a gate on 20 hand-written cases: for each of 10 beliefs, one change that breaks it and one **harmless twin** that touches the same lines but keeps it. Then we built a 30-case benchmark on the demo app with hand-written oracle tests that prove every fixture, checked in CI on Linux and Windows.

### Challenges we ran into

- **Telling a break from a harmless change.** A judge that pattern-matches "the diff touched auth" looks great until it meets a harmless twin. Every benchmark break has a twin that edits the same code and keeps the belief.
- **Making proof trustworthy.** A generated test that fails on the new code proves nothing if it would also fail on the old code. Requiring the probe to pass on the checkpoint first, and throwing it away if a retry doesn't fix it, was the key rule.
- **Small local models.** We wanted it to run free with no API key. A 7B model on a laptop takes minutes per call and drifts on long prompts, so we added a static pattern scan that sends strong leads straight to a probe, compact prompts, plain-text code output, and caching so a re-check is free.
- **Windows.** Junctions instead of symlinks, CRLF, PowerShell 5.1 without `&&`, and a built-in SQLite instead of a native module. CI runs on both Linux and Windows.

### Accomplishments that we're proud of

- **Gate 1:** the judge got **20 of 20** cases right (10 breaks and 10 harmless twins) with **0 false alarms** on the twins (Gemini 4 Hydrogen).
- **Benchmark:** on 15 quiet agent mistakes, the demo app's own tests catch **1 of 15**. Belief Diff, on a free **7B model running on a CPU** (Qwen2.5 7B through Ollama, no API key), caught **6 of 15**, proved the cache leak with a probe test, and raised **no alarm on any of the 15 harmless twins**. It raised two false alarms, both on changes that really did break a different belief, and never put a PROVEN label on a belief that still held. Every case is in `demo/benchmark/RESULTS.md`.
- The demo runs end to end on a **free local model**: PROVEN BROKEN with a real failing assertion, a static BROKEN, and an honest LIKELY WEAKENED.
- One click turns the proof into a permanent regression test.

### What we learned

- "Did the agent break something?" is the wrong question. "Did it break something **I rely on**?" is answerable, and much more useful.
- Proof beats confidence scores. Developers trust "this test passed before and fails now" far more than "the model is 87% sure".
- Evaluate before you build. The harmless twins shaped the judge prompt more than anything else.

### What's next for Belief Diff

- Hooks for other coding agents (Cursor, Codex, Aider). `bd pin` and `bd check` already work with any agent.
- Pytest probes next to Vitest and `node --test`.
- More static checks with no model: tree-sitter symbol anchors, import rules ("we never use axios"), schema checks.
- Team beliefs: share a repo's pinned beliefs, and run `bd check` in CI on every agent-written pull request.

### Built with: AI tools and APIs (credited as GenHacks requires)

- **Claude Code** (Anthropic): Belief Diff integrates with its hooks, and it was used as an AI coding assistant to build this project, including the code, tests, benchmark fixtures, README and this write-up.
- **Ollama** with **Qwen2.5-Coder 7B** and **Qwen2.5 7B Instruct** (Alibaba Qwen team): the free local judge, extractor and probe writer, and the model for the benchmark run.
- **Gemini API** (Google): Gemini 3.8 Flash and Gemini 4 Hydrogen on the free tier, for gate 1.
- **Gemini** (Google): generated the Belief Diff logo.
- **Claude API** (Anthropic): Claude Opus 5.5 as an optional judge and extractor.
- Libraries: ollama-js, @google/genai, @anthropic-ai/sdk, Zod, jsdiff, React, Vite, Vitest, Express, tsx, Node's `node:sqlite`, Git, GitHub Actions.
