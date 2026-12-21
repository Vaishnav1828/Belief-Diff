import { Fragment, useMemo, useState } from "react";
import type { DiffLine, FileDiff, Hunk } from "../types.js";
import { Icon } from "./Icon.js";
import { Ticks } from "./bits.js";

/** A note pinned to a line of the diff: where a belief broke. */
export interface Annotation {
  file: string;
  side: "before" | "after";
  line: number;
  beliefId: number;
  tone: "bad" | "warn" | "good";
  title: string;
  body?: string;
  href?: string;
}

const STATUS: Record<FileDiff["status"], string> = { added: "Added", modified: "Changed", deleted: "Deleted", renamed: "Moved" };

export function fileId(path: string): string {
  return "file-" + path.replace(/[^a-zA-Z0-9]+/g, "-");
}

function scrollToFile(path: string) {
  document.getElementById(fileId(path))?.scrollIntoView({ behavior: "smooth", block: "start" });
}

/** Five little blocks, like a diffstat. */
export function DiffStat({ add, del }: { add: number; del: number }) {
  const total = add + del;
  const blocks = 5;
  const g = total === 0 ? 0 : Math.round((add / total) * blocks);
  const r = total === 0 ? 0 : Math.min(blocks - g, Math.round((del / total) * blocks));
  return (
    <span className="diffstat">
      <span className="add">+{add}</span>
      <span className="del">−{del}</span>
      <span className="blocks">
        {Array.from({ length: blocks }, (_, i) => (
          <i key={i} className={i < g ? "g" : i < g + r ? "r" : ""} />
        ))}
      </span>
    </span>
  );
}

export function FileTree({ files, notes }: { files: FileDiff[]; notes: Annotation[] }) {
  return (
    <nav className="file-tree">
      {files.map((f) => {
        const n = notes.filter((a) => a.file === f.path || a.file === f.oldPath);
        return (
          <button key={f.path} className="file-tree-row" onClick={() => scrollToFile(f.path)} title={f.path}>
            <span className={`fstatus fs-${f.status}`}>{f.status[0]!.toUpperCase()}</span>
            <span className="fname">{f.path.split("/").pop()}</span>
            <span className="fdir">{f.path.includes("/") ? f.path.slice(0, f.path.lastIndexOf("/")) : ""}</span>
            {n.length > 0 && (
              <span className={`fnote ${n.some((x) => x.tone === "bad") ? "bad" : n.some((x) => x.tone === "warn") ? "warn" : "good"}`} title={`${n.length} belief note${n.length === 1 ? "" : "s"}`}>
                <Icon name="bulb" size={12} />
                {n.length}
              </span>
            )}
          </button>
        );
      })}
    </nav>
  );
}

export function DiffView({ files, notes = [], empty }: { files: FileDiff[]; notes?: Annotation[]; empty?: string }) {
  const [mode, setMode] = useState<"unified" | "split">(() => (localStorage.getItem("bd-diff-mode") as "split") ?? "unified");
  const set = (m: "unified" | "split") => {
    setMode(m);
    localStorage.setItem("bd-diff-mode", m);
  };
  const totals = files.reduce((t, f) => [t[0] + f.additions, t[1] + f.deletions], [0, 0]);
  if (files.length === 0) return <div className="muted pad">{empty ?? "No file changes."}</div>;
  return (
    <div className="diff">
      <div className="diff-toolbar">
        <span>
          <b>{files.length}</b> file{files.length === 1 ? "" : "s"} changed
        </span>
        <DiffStat add={totals[0]} del={totals[1]} />
        <span className="seg">
          <button className={mode === "unified" ? "on" : ""} onClick={() => set("unified")}>
            <Icon name="unified" size={14} /> Unified
          </button>
          <button className={mode === "split" ? "on" : ""} onClick={() => set("split")}>
            <Icon name="split" size={14} /> Split
          </button>
        </span>
      </div>
      {files.map((f) => (
        <FileBlock key={f.path} file={f} mode={mode} notes={notes.filter((a) => a.file === f.path || (f.oldPath && a.file === f.oldPath))} />
      ))}
    </div>
  );
}

function FileBlock({ file, mode, notes }: { file: FileDiff; mode: "unified" | "split"; notes: Annotation[] }) {
  const [open, setOpen] = useState(true);
  // Notes on lines the diff doesn't show go above the code.
  const loose = notes.filter((n) => !file.hunks.some((h) => h.lines.some((l) => notesFor([n], l).length > 0)));
  return (
    <div className="file" id={fileId(file.path)}>
      <div className="file-head">
        <button className="chev" onClick={() => setOpen(!open)} aria-label={open ? "Collapse" : "Expand"}>
          <span className={open ? "open" : ""}>›</span>
        </button>
        <span className={`fstatus fs-${file.status}`}>{STATUS[file.status]}</span>
        <span className="fpath">
          {file.oldPath && file.oldPath !== file.path && (
            <>
              <span className="old">{file.oldPath}</span> →{" "}
            </>
          )}
          {file.path}
        </span>
        {notes.length > 0 && (
          <span className={`fnote ${notes.some((n) => n.tone === "bad") ? "bad" : "warn"}`}>
            <Icon name="bulb" size={12} /> {notes.length} belief note{notes.length === 1 ? "" : "s"}
          </span>
        )}
        <DiffStat add={file.additions} del={file.deletions} />
      </div>
      {open && loose.length > 0 && (
        <table className="code-table">
          <tbody>
            <NoteRow notes={loose} cols={1} />
          </tbody>
        </table>
      )}
      {open &&
        (file.binary ? (
          <div className="muted pad">Binary file not shown.</div>
        ) : file.hunks.length === 0 ? (
          <div className="muted pad">{file.status === "renamed" ? "Moved without changes." : "No line changes."}</div>
        ) : (
          <table className={`code-table ${mode}`}>
            <tbody>
              {file.hunks.map((h, i) => (mode === "split" ? <SplitHunk key={i} hunk={h} notes={notes} /> : <UnifiedHunk key={i} hunk={h} notes={notes} />))}
              {file.truncated && (
                <tr className="hunk-row">
                  <td colSpan={mode === "split" ? 4 : 3}>Long diff cut short.</td>
                </tr>
              )}
            </tbody>
          </table>
        ))}
    </div>
  );
}

function notesFor(notes: Annotation[], l: DiffLine): Annotation[] {
  return notes.filter((n) => (n.side === "after" ? l.t !== "-" && l.b === n.line : l.t !== "+" && l.a === n.line));
}

function NoteRow({ notes, cols }: { notes: Annotation[]; cols: number }) {
  if (notes.length === 0) return null;
  return (
    <tr className="note-row">
      <td colSpan={cols}>
        {notes.map((n, i) => (
          <div key={i} className={`line-note ${n.tone}`}>
            <div className="line-note-head">
              <Icon name="bulb" size={14} />
              <a href={n.href}>
                Belief #{n.beliefId}
              </a>
              <span className="line-note-title">{n.title}</span>
            </div>
            {n.body && (
              <div className="line-note-body">
                <Ticks text={n.body} />
              </div>
            )}
          </div>
        ))}
      </td>
    </tr>
  );
}

function UnifiedHunk({ hunk, notes }: { hunk: Hunk; notes: Annotation[] }) {
  const used = new Set<Annotation>();
  return (
    <>
      <tr className="hunk-row">
        <td className="ln" />
        <td className="ln" />
        <td>{hunk.header}</td>
      </tr>
      {hunk.lines.map((l, i) => {
        const here = notesFor(notes, l).filter((n) => !used.has(n));
        here.forEach((n) => used.add(n));
        return (
          <Fragment key={i}>
            <tr className={`l ${l.t === "+" ? "add" : l.t === "-" ? "del" : ""} ${here.length ? "noted" : ""}`}>
              <td className="ln">{l.a ?? ""}</td>
              <td className="ln">{l.b ?? ""}</td>
              <td className="src">
                <span className="sign">{l.t === " " ? " " : l.t}</span>
                {l.text}
              </td>
            </tr>
            <NoteRow notes={here} cols={3} />
          </Fragment>
        );
      })}
    </>
  );
}

function SplitHunk({ hunk, notes }: { hunk: Hunk; notes: Annotation[] }) {
  const rows = useMemo(() => {
    const out: [DiffLine | undefined, DiffLine | undefined][] = [];
    let dels: DiffLine[] = [];
    let adds: DiffLine[] = [];
    const flush = () => {
      for (let i = 0; i < Math.max(dels.length, adds.length); i++) out.push([dels[i], adds[i]]);
      dels = [];
      adds = [];
    };
    for (const l of hunk.lines) {
      if (l.t === "-") {
        if (adds.length) flush();
        dels.push(l);
      } else if (l.t === "+") adds.push(l);
      else {
        flush();
        out.push([l, l]);
      }
    }
    flush();
    return out;
  }, [hunk]);
  const used = new Set<Annotation>();
  return (
    <>
      <tr className="hunk-row">
        <td className="ln" />
        <td colSpan={3}>{hunk.header}</td>
      </tr>
      {rows.map(([l, r], i) => {
        const here = notes.filter(
          (n) => !used.has(n) && ((n.side === "after" && r && r.b === n.line) || (n.side === "before" && l && l.a === n.line && l.t !== "+")),
        );
        here.forEach((n) => used.add(n));
        return (
          <Fragment key={i}>
            <tr className={`l ${here.length ? "noted" : ""}`}>
              <td className="ln">{l?.a ?? ""}</td>
              <td className={`src half ${l?.t === "-" ? "del" : ""} ${!l ? "none" : ""}`}>
                {l && (
                  <>
                    <span className="sign">{l.t === "-" ? "-" : " "}</span>
                    {l.text}
                  </>
                )}
              </td>
              <td className="ln">{r?.b ?? ""}</td>
              <td className={`src half ${r?.t === "+" ? "add" : ""} ${!r ? "none" : ""}`}>
                {r && (
                  <>
                    <span className="sign">{r.t === "+" ? "+" : " "}</span>
                    {r.text}
                  </>
                )}
              </td>
            </tr>
            <NoteRow notes={here} cols={4} />
          </Fragment>
        );
      })}
    </>
  );
}
