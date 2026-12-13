import type { Anchor } from "./belief.js";
import { grepFiles, listFiles } from "./git.js";

const MAX_ANCHORS = 8;
const MAX_FILES_PER_SYMBOL = 4;

/** Tokens in a belief that name a file: "middleware/rateLimit.ts", "schema.sql". */
function pathTokens(text: string): string[] {
  return [...text.matchAll(/[\w@./-]*\w\.(?:ts|tsx|js|jsx|mjs|cjs|py|go|rs|java|rb|sql|json|ya?ml|toml|css|html|md)\b/g)].map(
    (m) => m[0].replace(/^\.?\//, ""),
  );
}

/** Tokens that look like code identifiers: getUser(), rateLimit, user_id, `anything in backticks`. */
function symbolTokens(text: string): string[] {
  const found = new Set<string>();
  for (const m of text.matchAll(/`([^`\s]+)`/g)) found.add(m[1]!.replace(/\(\)$/, ""));
  for (const m of text.matchAll(/\b([A-Za-z_$][\w$]*)\(\)/g)) found.add(m[1]!);
  for (const m of text.matchAll(/\b([a-z]+[A-Z][\w$]*)\b/g)) found.add(m[1]!);
  for (const m of text.matchAll(/\b([a-z]+_[a-z_]+)\b/g)) found.add(m[1]!);
  return [...found].filter((s) => !/\.\w+$/.test(s));
}

/**
 * Find the files and symbols a belief is about, in the repository at `sha`.
 * Uses file-name matches and `git grep` for identifiers. Tree-sitter can
 * replace the grep later for exact symbol definitions.
 */
export async function resolveAnchors(cwd: string, sha: string, text: string, hints: string[] = []): Promise<Anchor[]> {
  const anchors: Anchor[] = [];
  const seen = new Set<string>();
  const push = (a: Anchor) => {
    const key = `${a.file}#${a.symbol ?? ""}`;
    if (!seen.has(key) && anchors.length < MAX_ANCHORS) {
      seen.add(key);
      anchors.push(a);
    }
  };

  const sources = [text, ...hints].join("\n");
  const paths = pathTokens(sources);
  if (paths.length > 0) {
    const files = await listFiles(cwd, sha);
    for (const p of paths) {
      for (const f of files) if (f === p || f.endsWith(`/${p}`)) push({ file: f });
    }
  }
  for (const symbol of [...symbolTokens(sources), ...hints.filter((h) => /^[A-Za-z_$][\w$]*$/.test(h))]) {
    const files = await grepFiles(cwd, sha, symbol);
    if (files.length === 0 || files.length > MAX_FILES_PER_SYMBOL * 3) continue; // too common to be useful
    for (const f of files.slice(0, MAX_FILES_PER_SYMBOL)) push({ file: f, symbol });
  }
  return anchors;
}
