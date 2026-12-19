# Belief Diff for VS Code

See which of your beliefs about the code broke while an AI agent worked on it,
without leaving the editor.

- **Beliefs sidebar**: the last check's card, grouped into *Broke or
  weakened*, *Fixed since the checkpoint* and *Not decided*, each with
  its verdict (PROVEN BROKEN, BROKEN, LIKELY WEAKENED...), the reason, the
  lines that broke it and the probe test result. Click a belief to jump to
  the line.
- **Problems panel**: broken beliefs show up as errors (weakened or
  model-only ones as warnings) on the lines that broke them.
- **Actions** on each belief: Fix (writes the repair prompt and opens it, or
  runs Claude Code on it), Re-run probe test, Pin as test, Accept.
  Toolbar: Check now, Pin a belief, Refresh, Open dashboard, Close the card.
- Refreshes on its own when the Claude Code hooks or `bd` update the store.

Every action runs the `bd` command, so the extension shows exactly what
`bd card` and `bd dashboard` show.

## Needs

- Node 22.13 or newer on your PATH.
- `bd` on your PATH (`npm link -w belief-diff` in the belief-diff repo), or
  the setting **Belief Diff: Bd Path** set to the full path of
  `packages/cli/dist/bd.js`.
- A repo where you ran `bd init`.
