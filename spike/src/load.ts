import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import type { FileChange, JudgeInput } from "@belief-diff/core";
import type { Edit, SpikeCase } from "./types.js";

export const TOY_REPO = fileURLToPath(new URL("../toy-repo/", import.meta.url));

export function toLf(text: string): string {
  return text.replace(/\r\n/g, "\n");
}

export function readToyFile(path: string, root = TOY_REPO): string | null {
  const full = join(root, path);
  // Normalize Windows line endings (git autocrlf) so the edits' multi-line matches still apply.
  return existsSync(full) ? toLf(readFileSync(full, "utf8")) : null;
}

function applyEdit(edit: Edit, before: string | null): string | null {
  if ("deleted" in edit) {
    if (before === null) throw new Error(`${edit.path}: cannot delete a file that does not exist`);
    return null;
  }
  if ("after" in edit) return toLf(edit.after);
  if (before === null) throw new Error(`${edit.path}: replace edit on a file that does not exist`);
  let text = before;
  for (const [rawOld, rawNew] of edit.replace) {
    const oldText = toLf(rawOld);
    const newText = toLf(rawNew);
    const count = text.split(oldText).length - 1;
    if (count !== 1) {
      throw new Error(
        `${edit.path}: expected the text to replace to appear once, found ${count}:\n${oldText.slice(0, 200)}`,
      );
    }
    text = text.replace(oldText, () => newText);
  }
  return text;
}

/** Turn a case's edits into before/after file pairs. Throws if an edit does not apply. */
export function buildChanges(c: SpikeCase, root = TOY_REPO): FileChange[] {
  const byPath = new Map<string, FileChange>();
  for (const edit of c.edits) {
    const current = byPath.get(edit.path);
    const before = current ? current.before : readToyFile(edit.path, root);
    const base = current ? current.after : before;
    byPath.set(edit.path, { path: edit.path, before, after: applyEdit(edit, base) });
  }
  const changes = [...byPath.values()];
  for (const ch of changes) {
    if (ch.before === ch.after) throw new Error(`${c.id}: edit to ${ch.path} changes nothing`);
  }
  return changes;
}

export function buildJudgeInput(c: SpikeCase, root = TOY_REPO): JudgeInput {
  const changes = buildChanges(c, root);
  const changed = new Set(changes.map((ch) => ch.path));
  const context = (c.context ?? [])
    .filter((p) => !changed.has(p))
    .map((p) => {
      const content = readToyFile(p, root);
      if (content === null) throw new Error(`${c.id}: context file ${p} not found in toy repo`);
      return { path: p, content };
    });
  return { belief: c.belief, changes, context };
}

/** Lowercase and drop everything but letters and digits, so "rateLimit.ts" matches "rate limit". */
export function normalize(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]/g, "");
}

export function coversAll(text: string, keywords: string[]): boolean {
  const n = normalize(text);
  return keywords.every((k) => n.includes(normalize(k)));
}
