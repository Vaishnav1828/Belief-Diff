import { createTwoFilesPatch } from "diff";

export interface FileChange {
  path: string;
  /** null when the file was added. */
  before: string | null;
  /** null when the file was deleted. */
  after: string | null;
}

/** Unified diff for one file, in the same shape `git diff` prints. */
export function unifiedDiff(change: FileChange): string {
  return createTwoFilesPatch(
    change.before === null ? "/dev/null" : `a/${change.path}`,
    change.after === null ? "/dev/null" : `b/${change.path}`,
    change.before ?? "",
    change.after ?? "",
    undefined,
    undefined,
    { context: 3 },
  );
}

/** Prefix every line with its 1-based number so the judge can cite exact lines. */
export function numbered(source: string): string {
  const lines = source.split("\n");
  const width = String(lines.length).length;
  return lines.map((line, i) => `${String(i + 1).padStart(width, " ")} | ${line}`).join("\n");
}

/** True when the change actually alters the file. */
export function isRealChange(change: FileChange): boolean {
  return change.before !== change.after;
}
