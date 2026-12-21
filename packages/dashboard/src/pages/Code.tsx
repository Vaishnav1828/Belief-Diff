import { DiffStat, DiffView, FileTree, type Annotation } from "../components/DiffView.js";
import { Icon } from "../components/Icon.js";
import { Avatar, Box, Empty } from "../components/bits.js";
import { href } from "../router.js";
import type { CommitJson, ProjectJson } from "../types.js";
import { ago, dateTime, dayKey, short } from "../util.js";
import type { Ctx } from "./Project.js";

/** Where the open breaks point in the code, as notes on the diff. */
export function breakNotes(p: ProjectJson): Annotation[] {
  const notes: Annotation[] = [];
  for (const item of p.card.items) {
    const v = item.verdict;
    if (!v) continue;
    const seen = new Set<string>();
    for (const e of v.evidence) {
      const key = `${e.file}:${e.side}:${e.line}`;
      if (seen.has(key)) continue;
      seen.add(key);
      notes.push({
        file: e.file,
        side: e.side,
        line: e.line,
        beliefId: item.id,
        tone: v.verdict === "weakened" ? "warn" : "bad",
        title: `${item.label ?? v.verdict}: ${item.text}`,
        body: v.reason,
        href: href("p", p.slug, "beliefs", item.id),
      });
    }
  }
  return notes;
}

export function CodeTab({ ctx, view }: { ctx: Ctx; view?: string }) {
  const { p } = ctx;
  const v = view === "commits" || view === "checkpoints" ? view : "changes";
  return (
    <div className="code-tab">
      <div className="side-note code">
        <Icon name="code" size={16} />
        <span>The code side of {p.name}: what your agents and you actually changed. Belief notes mark the lines where a belief broke.</span>
      </div>
      <nav className="subnav">
        <a className={v === "changes" ? "on" : ""} href={href("p", p.slug, "code")}>
          <Icon name="diff" size={14} /> Changes since checkpoint <span className="n">{p.changes.files.length}</span>
        </a>
        <a className={v === "commits" ? "on" : ""} href={href("p", p.slug, "code", "commits")}>
          <Icon name="commit" size={14} /> Commits <span className="n">{p.commitList.length}</span>
        </a>
        <a className={v === "checkpoints" ? "on" : ""} href={href("p", p.slug, "code", "checkpoints")}>
          <Icon name="flag" size={14} /> Checkpoints <span className="n">{p.checkpoints.length}</span>
        </a>
      </nav>
      {v === "changes" && <Changes p={p} />}
      {v === "commits" && <Commits p={p} />}
      {v === "checkpoints" && <Checkpoints p={p} />}
    </div>
  );
}

function Changes({ p }: { p: ProjectJson }) {
  const notes = breakNotes(p);
  if (!p.changes.to) {
    return (
      <Empty icon="diff" title="No check since the checkpoint">
        The diff appears here once a check compares the code with checkpoint {short(p.changes.from)}.
      </Empty>
    );
  }
  return (
    <div className="changes">
      <div className="compare">
        <span className="chip">
          <Icon name="flag" size={14} /> checkpoint <code className="inline">{short(p.changes.from)}</code>
        </span>
        <span className="arrow">→</span>
        <span className="chip">
          <Icon name="layers" size={14} /> checked <code className="inline">{short(p.changes.to)}</code>
        </span>
        {notes.length > 0 && (
          <span className="compare-note">
            <Icon name="bulb" size={14} /> {notes.length} belief note{notes.length === 1 ? "" : "s"} on these lines
          </span>
        )}
      </div>
      <div className="with-tree">
        <FileTree files={p.changes.files} notes={notes} />
        <DiffView files={p.changes.files} notes={notes} />
      </div>
    </div>
  );
}

function Commits({ p }: { p: ProjectJson }) {
  if (p.commitList.length === 0) return <Empty icon="commit" title="No commits yet" />;
  const days: [string, CommitJson[]][] = [];
  for (const c of p.commitList) {
    const d = dayKey(c.date);
    const last = days[days.length - 1];
    if (last && last[0] === d) last[1].push(c);
    else days.push([d, [c]]);
  }
  return (
    <div className="commits">
      {days.map(([day, list]) => (
        <div key={day} className="day-group">
          <div className="day-label">
            <Icon name="commit" size={14} /> Commits on {day}
          </div>
          <Box>
            {list.map((c) => {
              const touches = touchedBeliefs(p, c);
              return (
                <a key={c.sha} className="commit-row" href={href("p", p.slug, "commit", c.sha)}>
                  <div className="commit-main">
                    <div className="commit-subject">{c.subject}</div>
                    <div className="commit-meta">
                      <Avatar name={c.author} size={18} /> <b>{c.author}</b> committed {ago(c.date)}
                      {touches.length > 0 && (
                        <span className="touch" title={touches.map((b) => `#${b.id} ${b.text}`).join("\n")}>
                          <Icon name="bulb" size={12} /> touches {touches.length} belief{touches.length === 1 ? "" : "s"}
                        </span>
                      )}
                    </div>
                  </div>
                  <DiffStat add={c.additions} del={c.deletions} />
                  <code className="sha">{short(c.sha)}</code>
                </a>
              );
            })}
          </Box>
        </div>
      ))}
    </div>
  );
}

/** Beliefs anchored to a file the commit changed. */
function touchedBeliefs(p: ProjectJson, c: CommitJson) {
  const files = new Set(c.files.flatMap((f) => [f.path, f.oldPath].filter(Boolean) as string[]));
  return p.beliefList.filter((b) => b.anchors.some((a) => files.has(a.file)));
}

function Checkpoints({ p }: { p: ProjectJson }) {
  if (p.checkpoints.length === 0) return <Empty icon="flag" title="No checkpoints yet" />;
  const reason = (r: string) =>
    r === "init" ? "Belief Diff set up" : r === "ack" ? "Card closed: you accepted the code as it was" : "Before an agent task (prompt captured)";
  return (
    <Box>
      <div className="pad muted small">
        A checkpoint is a snapshot of your working copy (committed or not) that a check compares against. The current one is marked.
      </div>
      {[...p.checkpoints].reverse().map((c) => (
        <div key={`${c.sha}-${c.createdAt}`} className={`commit-row static ${c.isBaseline ? "current" : ""}`}>
          <Icon name="flag" />
          <div className="commit-main">
            <div className="commit-subject">
              {reason(c.reason)} {c.isBaseline && <span className="label k-access">current checkpoint</span>}
            </div>
            <div className="commit-meta">
              {dateTime(c.createdAt)}
              {c.files > 0 && ` · ${c.files} file${c.files === 1 ? "" : "s"} changed since the previous one`}
            </div>
          </div>
          {c.files > 0 && <DiffStat add={c.additions} del={c.deletions} />}
          <code className="sha">{short(c.sha)}</code>
        </div>
      ))}
    </Box>
  );
}

export function CommitPage({ ctx, sha }: { ctx: Ctx; sha: string }) {
  const { p } = ctx;
  const c = p.commitList.find((x) => x.sha === sha || x.sha.startsWith(sha));
  if (!c) return <Empty icon="commit" title={`No commit ${short(sha)}`} />;
  const idx = p.commitList.indexOf(c);
  const touches = touchedBeliefs(p, c);
  // What was found after this commit and before the next one.
  const next = p.commitList[idx - 1];
  const after = p.timeline.filter(
    (e) => e.side === "idea" && e.kind !== "prompt" && e.kind !== "belief" && e.at >= c.date && (!next || e.at < next.date),
  );
  const before = p.timeline.filter((e) => e.kind === "prompt" && e.at <= c.date && (!p.commitList[idx + 1] || e.at > p.commitList[idx + 1]!.date));
  return (
    <div className="commit-page">
      <a className="back" href={href("p", p.slug, "code", "commits")}>
        <Icon name="arrowLeft" size={14} /> Commits
      </a>
      <Box className="commit-head">
        <div className="pad">
          <h2>{c.subject}</h2>
          {c.body && <pre className="commit-body">{c.body}</pre>}
          <div className="commit-meta">
            <Avatar name={c.author} size={20} /> <b>{c.author}</b> committed {dateTime(c.date)}
            <span className="right">
              {c.parents[0] && (
                <>
                  parent <code className="inline">{short(c.parents[0])}</code> ·{" "}
                </>
              )}
              commit <code className="inline">{short(c.sha)}</code>
            </span>
          </div>
        </div>
      </Box>

      {(before.length > 0 || after.length > 0 || touches.length > 0) && (
        <div className="commit-links">
          {before.length > 0 && (
            <Box title={<><Icon name="chat" size={14} /> Asked for</>}>
              <ul className="plain">
                {before.map((e) => (
                  <li key={e.id}>"{e.detail}"</li>
                ))}
              </ul>
            </Box>
          )}
          {touches.length > 0 && (
            <Box title={<><Icon name="bulb" size={14} /> Beliefs about these files</>}>
              <ul className="plain">
                {touches.map((b) => (
                  <li key={b.id}>
                    <a href={href("p", p.slug, "beliefs", b.id)}>#{b.id}</a> {b.text}
                  </li>
                ))}
              </ul>
            </Box>
          )}
          {after.length > 0 && (
            <Box title={<><Icon name="flask" size={14} /> Found after this commit</>}>
              <ul className="mini-tl">
                {after.map((e) => (
                  <li key={e.id} className={`t-${e.tone}`}>
                    <i />
                    <span>{e.beliefId ? <a href={href("p", p.slug, "beliefs", e.beliefId)}>{e.title}</a> : e.title}</span>
                  </li>
                ))}
              </ul>
            </Box>
          )}
        </div>
      )}

      {c.hasDiff ? (
        <DiffView files={c.files} />
      ) : (
        <div className="muted pad">Only the newest commits keep their full diff here. Run git show {short(c.sha)} for this one.</div>
      )}
    </div>
  );
}
