# Belief Diff for VS Code

See which of your beliefs about the code broke while an AI agent worked on it,
without leaving the editor.

- **Belief Diff panel**: a summary of what broke, a Run check button with
  live progress steps, the files to look at, and a verdict card for each
  belief (PROVEN BROKEN, BROKEN, LIKELY WEAKENED) with the reason, the line,
  an example and the probe test's before/after. "Big view" opens it as a tab.
- **Review comments**: each broken belief is a comment on the line that
  broke it, with Fix, Re-run probe, Pin as test and Accept buttons. The line
  is highlighted, and a CodeLens sits above it.
- **Alerts**: when a check catches a new break you get a notification, and
  the card opens beside your code.
- **Free Fix**: copy the repair prompt into any chat, or send it to VS Code's
  chat panel. Claude Code is offered only if it's installed.
- Problems panel entries and a red status bar item when something broke.

Settings: `beliefDiff.bdPath`, `beliefDiff.inlineComments`,
`beliefDiff.alertOnBreak`, `beliefDiff.openCardOnBreak`,
`beliefDiff.showProblems`.

Every action runs the `bd` command, so the extension shows exactly what
`bd card` and `bd dashboard` show.

## Needs

- Node 22.13 or newer on your PATH.
- `bd` on your PATH (`npm link -w belief-diff` in the belief-diff repo), or
  the setting **Belief Diff: Bd Path** set to the full path of
  `packages/cli/dist/bd.js`.
- A repo where you ran `bd init`.
