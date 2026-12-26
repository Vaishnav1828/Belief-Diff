# How it works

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

## 1. Capture

A Claude Code `UserPromptSubmit` hook sends each prompt to the extractor. It keeps
only claims that are specific, checkable and held by the developer, and anchors
them to files and symbols with file-name matches and `git grep`. `bd pin` adds a
belief by hand with no model call.

Each belief has a kind, which decides how it is checked:

| Kind | Example | Checked by |
|---|---|---|
| access | Students can only see their own orders | model judge, then a probe test |
| behaviour | A student can have at most 3 open orders | model judge, then a probe test |
| location | Order totals are calculated in `src/lib/pricing.js` | static check, no model |
| contract | `getUser()` never returns null | model judge |
| dependency | We call APIs with fetch, never axios | model judge |
| data | `users.email` is unique | model judge |

## 2. Checkpoint

"What you know" is tied to a commit, kept under `refs/belief-diff/`. It is set by
`bd init` and moves when you close the card (`bd ack`), so a check covers everything
that changed since you last signed off.

## 3. Check

The check runs when Claude Code stops, or when you run `bd check`. The next session
start only shows the saved result. Cheapest steps come first:

1. **Triage.** Behaviour, location and contract beliefs are skipped when none of
   their anchored files changed. Access, dependency and data beliefs can break from
   anywhere, so they are checked against every change, and so are beliefs with no
   anchor.
2. **Static check.** A location belief is settled without a model: its file moved,
   was deleted, or no longer contains the named symbol.
3. **Lead scan.** Pattern matching, with no model, flags spots where beliefs often
   break quietly: a cache keyed without the user, a fixed limit moved to an
   environment variable, a removed guard, or a removed owner filter. On small local
   models, each lead is put to the judge as its own question.
4. **Model judge.** It returns a structured verdict with the lines that did it and a
   concrete example. At most 10 beliefs are judged per check. Verdicts are cached,
   so checking the same code again is free.

## 4. Prove

For access and behaviour beliefs that look broken or have a strong lead, the model
writes a probe test in the repo's own style (Vitest or `node --test`), up to three
per check.

- The checkpoint and the new code are each checked out into a temporary git
  worktree, with your `node_modules` linked in. Your working copy is never touched.
- **The probe must pass on the checkpoint.** One that fails there is wrong, so the
  model sees the failure and tries again. If it still fails, it is thrown away.
- The probe then runs on the new code. If it fails there, the belief is **PROVEN
  BROKEN**. If it passes, the card says the break is not confirmed.

## 5. Act

**Accept**, **Fix** or **Pin as test**, from the CLI, the website or VS Code.

## Design choices

- **SQLite from Node itself** (`node:sqlite`), so nothing native has to compile on
  Windows.
- **Local by default.** The store stays in your repo's `.belief-diff/`, and the
  website listens on 127.0.0.1 only. Prompts and code go to a model provider only
  if you choose Gemini or Claude.
- **Hooks never break your session.** Errors go to `.belief-diff/hook.log` (`bd log`).
