import { execFile } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

export async function git(
  cwd: string,
  args: string[],
  env: Record<string, string> = {},
): Promise<string> {
  const { stdout } = await run("git", args, {
    cwd,
    env: { ...process.env, ...env },
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
  });
  return stdout;
}

export async function repoRoot(cwd: string): Promise<string> {
  return (await git(cwd, ["rev-parse", "--show-toplevel"])).trim();
}

async function revParse(cwd: string, rev: string): Promise<string | null> {
  try {
    return (await git(cwd, ["rev-parse", "--verify", "-q", rev])).trim() || null;
  } catch {
    return null;
  }
}

const headSha = (cwd: string) => revParse(cwd, "HEAD");

/**
 * Save the working tree as it is right now (tracked and untracked files,
 * respecting .gitignore) as a commit, without touching the index, the
 * working tree or any branch. The commit is kept alive by a ref under
 * refs/belief-diff/ so git gc doesn't remove it.
 */
export async function snapshot(cwd: string, refName: string): Promise<string> {
  const tmp = mkdtempSync(join(tmpdir(), "belief-diff-index-"));
  const env = { GIT_INDEX_FILE: join(tmp, "index") };
  try {
    const head = await headSha(cwd);
    if (head) await git(cwd, ["read-tree", head], env);
    await git(cwd, ["add", "-A", "."], env);
    const tree = (await git(cwd, ["write-tree"], env)).trim();
    // Reuse the existing snapshot when nothing changed, so cached verdicts keyed on it still apply.
    const previous = await revParse(cwd, `refs/belief-diff/${refName}`);
    if (previous) {
      const [prevTree, prevParent] = await Promise.all([
        revParse(cwd, `${previous}^{tree}`),
        revParse(cwd, `${previous}^`),
      ]);
      if (prevTree === tree && prevParent === head) return previous;
    }
    const parent = head ? ["-p", head] : [];
    const sha = (
      await git(cwd, ["commit-tree", tree, ...parent, "-m", `belief-diff checkpoint: ${refName}`], {
        GIT_AUTHOR_NAME: "belief-diff",
        GIT_AUTHOR_EMAIL: "belief-diff@localhost",
        GIT_COMMITTER_NAME: "belief-diff",
        GIT_COMMITTER_EMAIL: "belief-diff@localhost",
      })
    ).trim();
    await git(cwd, ["update-ref", `refs/belief-diff/${refName}`, sha]);
    return sha;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

export interface ChangedFile {
  path: string;
  /** Path before a rename, if it was renamed. */
  oldPath?: string;
  status: "added" | "modified" | "deleted" | "renamed";
}

/** Files that differ between two commits, renames detected. */
export async function changedFiles(cwd: string, from: string, to: string): Promise<ChangedFile[]> {
  const out = await git(cwd, ["diff", "--name-status", "-z", "-M", from, to]);
  const parts = out.split("\0").filter((p) => p.length > 0);
  const files: ChangedFile[] = [];
  for (let i = 0; i < parts.length; ) {
    const code = parts[i++]!;
    if (code.startsWith("R")) {
      const oldPath = parts[i++]!;
      const path = parts[i++]!;
      files.push({ path, oldPath, status: "renamed" });
    } else {
      const path = parts[i++]!;
      const status = code === "A" ? "added" : code === "D" ? "deleted" : "modified";
      files.push({ path, status });
    }
  }
  return files;
}

/** File contents at a commit, or null if the file doesn't exist there. */
export async function readAt(cwd: string, sha: string, path: string): Promise<string | null> {
  try {
    return (await git(cwd, ["show", `${sha}:${path}`])).replace(/\r\n/g, "\n");
  } catch {
    return null;
  }
}

/** All files git knows about in a commit. */
export async function listFiles(cwd: string, sha: string): Promise<string[]> {
  return (await git(cwd, ["ls-tree", "-r", "--name-only", "-z", sha])).split("\0").filter(Boolean);
}

/** Files in a commit that contain a whole word, case-sensitive. */
export async function grepFiles(cwd: string, sha: string, word: string): Promise<string[]> {
  try {
    const out = await git(cwd, ["grep", "-l", "-w", "-F", "-z", "-e", word, sha]);
    // Output is "<sha>:<path>".
    return out
      .split("\0")
      .filter(Boolean)
      .map((line) => line.slice(sha.length + 1));
  } catch {
    return []; // git grep exits 1 when nothing matches.
  }
}
