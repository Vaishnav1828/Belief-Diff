import { useState, type ReactNode } from "react";
import { BeliefCard, ProbePanel } from "../components/Card.js";
import { Icon } from "../components/Icon.js";
import { Box, Empty, StateBadge, StateIcon, Ticks } from "../components/bits.js";
import { href, withQuery } from "../router.js";
import type { BeliefJson, HistoryEntry } from "../types.js";
import { ago, beliefState, dateTime, short, sourceText, type BeliefState } from "../util.js";
import type { Ctx } from "./Project.js";

type Filter = "all" | "broken" | "holds" | "unchecked" | "muted" | "accepted";

const FILTERS: [Filter, string][] = [
  ["all", "All"],
  ["broken", "Broken"],
  ["holds", "Holding"],
  ["unchecked", "Not checked"],
  ["muted", "Muted"],
  ["accepted", "Accepted"],
];

function bucket(s: BeliefState): Filter {
  if (s === "proven" || s === "broken" || s === "weakened") return "broken";
  if (s === "holds" || s === "fixed") return "holds";
  if (s === "muted") return "muted";
  return "unchecked";
}

export function BeliefsTab({ ctx, query }: { ctx: Ctx; query: URLSearchParams }) {
  const { p } = ctx;
  const filter = (query.get("f") as Filter) || "all";
  const kind = query.get("kind") ?? "";
  const [q, setQ] = useState(query.get("q") ?? "");
  const base = href("p", p.slug, "beliefs");
  const states = new Map(p.beliefList.map((b) => [b.id, beliefState(b, p.card.items, p.card.fixed)]));
  const count = (f: Filter) =>
    f === "accepted" ? p.accepted.length : f === "all" ? p.beliefList.filter((b) => !b.muted).length : p.beliefList.filter((b) => bucket(states.get(b.id)!) === f).length;
  const needle = q.trim().toLowerCase();
  const list = p.beliefList
    .filter((b) => (filter === "all" ? !b.muted : bucket(states.get(b.id)!) === filter))
    .filter((b) => !kind || b.kind === kind)
    .filter((b) => !needle || b.text.toLowerCase().includes(needle) || String(b.id) === needle.replace("#", ""))
    .sort((a, b) => order(states.get(a.id)!) - order(states.get(b.id)!) || a.id - b.id);
  const kinds = [...new Set(p.beliefList.map((b) => b.kind))].sort();

  return (
    <div className="beliefs">
      <div className="side-note idea">
        <Icon name="bulb" size={16} />
        <span>
          The idea side of {p.name}: what must stay true, whatever the code does. Each belief is checked against every change.
        </span>
      </div>
      <div className="list-tools">
        <label className="search">
          <Icon name="search" size={14} />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search beliefs" aria-label="Search beliefs" />
        </label>
        <div className="kind-chips">
          <a className={`chip ${!kind ? "on" : ""}`} href={withQuery(base, { f: filter === "all" ? undefined : filter })}>
            every kind
          </a>
          {kinds.map((k) => (
            <a key={k} className={`chip ${kind === k ? "on" : ""}`} href={withQuery(base, { f: filter === "all" ? undefined : filter, kind: k })}>
              <i className={`dot k-${k}`} /> {k}
            </a>
          ))}
        </div>
      </div>
      <Box
        className="issue-list"
        title={
          <span className="filters">
            {FILTERS.map(([f, label]) => (
              <a key={f} className={filter === f ? "on" : ""} href={withQuery(base, { f: f === "all" ? undefined : f, kind: kind || undefined })}>
                {label} <span className="n">{count(f)}</span>
              </a>
            ))}
          </span>
        }
      >
        {filter === "accepted" ? (
          p.accepted.length === 0 ? (
            <Empty icon="check" title="Nothing accepted">
              When a change is on purpose, Accept removes the old belief. It's listed here.
            </Empty>
          ) : (
            p.accepted.map((a) => (
              <div key={a.id} className="issue">
                <StateIcon state="muted" />
                <div className="issue-main">
                  <div className="issue-title strike">
                    <Ticks text={a.text} />
                  </div>
                  <div className="issue-meta">
                    #{a.id} · accepted {ago(a.at)}: you said the change was fine
                  </div>
                </div>
              </div>
            ))
          )
        ) : list.length === 0 ? (
          <Empty icon="bulb" title="No beliefs here">
            {needle || kind ? "Nothing matches your search." : 'Pin one with bd pin "...", or let your prompts add them.'}
          </Empty>
        ) : (
          list.map((b) => <BeliefRow key={b.id} b={b} state={states.get(b.id)!} slug={p.slug} />)
        )}
      </Box>
    </div>
  );
}

function order(s: BeliefState): number {
  return ["proven", "broken", "weakened", "fixed", "holds", "unchecked", "muted"].indexOf(s);
}

function BeliefRow({ b, state, slug }: { b: BeliefJson; state: BeliefState; slug: string }) {
  const last = b.history.slice(-8);
  return (
    <a className="issue" href={href("p", slug, "beliefs", b.id)}>
      <StateIcon state={state} />
      <div className="issue-main">
        <div className="issue-title">
          <Ticks text={b.text} />
          {b.criticality === "high" && <span className="label crit">high</span>}
          <span className={`label k-${b.kind}`}>{b.kind}</span>
        </div>
        <div className="issue-meta">
          #{b.id} · {sourceText(b)} {ago(b.createdAt)}
          {b.anchors.length > 0 && (
            <>
              {" · "}
              <Icon name="file" size={12} /> {b.anchors.map((a) => a.file.split("/").pop()).join(", ")}
            </>
          )}
        </div>
      </div>
      <div className="issue-right">
        {b.probes.length > 0 && (
          <span className="probe-tag" title="Has a probe test">
            <Icon name="flask" size={14} /> probe
          </span>
        )}
        <span className="trail" title="Verdicts over time">
          {last.map((h, i) => (
            <i key={i} className={`v-${h.verdict}`} title={`${h.verdict} · ${dateTime(h.at)}`} />
          ))}
        </span>
      </div>
    </a>
  );
}

const SOURCE_LABEL: Record<string, string> = {
  judge: "the model judged the diff",
  static: "a static check (no model)",
  probe: "a probe test ran",
};

export function BeliefPage({ ctx, id }: { ctx: Ctx; id: number }) {
  const { p, live, busy, run, act, say } = ctx;
  const b = p.beliefList.find((x) => x.id === id);
  if (!b) {
    const accepted = p.accepted.find((a) => a.id === id);
    return (
      <div className="belief-page">
        <a className="back" href={href("p", p.slug, "beliefs")}>
          <Icon name="arrowLeft" size={14} /> All beliefs
        </a>
        {accepted ? (
          <>
            <h1 className="belief-title strike">
              <Ticks text={accepted.text} /> <span className="muted">#{id}</span>
            </h1>
            <p className="muted">You accepted this change {ago(accepted.at)}, so it's no longer a belief.</p>
          </>
        ) : (
          <Empty icon="bulb" title={`No belief #${id}`} />
        )}
      </div>
    );
  }
  const state = beliefState(b, p.card.items, p.card.fixed);
  const item = p.card.items.find((i) => i.id === id) ?? p.card.fixed.find((i) => i.id === id);
  const fixed = item?.verdict?.verdict === "holds";
  const related = p.timeline.filter((e) => e.beliefId === id);

  return (
    <div className="belief-page">
      <a className="back" href={href("p", p.slug, "beliefs")}>
        <Icon name="arrowLeft" size={14} /> All beliefs
      </a>
      <h1 className="belief-title">
        <Ticks text={b.text} /> <span className="muted">#{b.id}</span>
      </h1>
      <div className="belief-sub">
        <StateBadge state={state} />
        <span className="muted">
          {sourceText(b)} {ago(b.createdAt)} · {b.history.length} verdict{b.history.length === 1 ? "" : "s"}
        </span>
      </div>

      <div className="split-page">
        <div className="col-main">
          <Box title={<><Icon name="chat" size={14} /> Where it came from</>}>
            <blockquote className="origin">
              {b.sourceRef.startsWith("pinned as test ") ? (
                <>
                  <Icon name="flask" size={14} /> <code className="inline">{b.sourceRef.slice("pinned as test ".length)}</code>
                </>
              ) : (
                <Ticks text={b.sourceType === "prompt" ? `"${b.sourceRef}"` : b.sourceRef} />
              )}
            </blockquote>
            <div className="muted pad-x">
              {b.sourceType === "prompt"
                ? "Picked up from what you asked your agent."
                : b.sourceType === "comment"
                  ? "Picked up from a comment in the code."
                  : b.sourceRef.startsWith("pinned as test")
                    ? "You pinned it, then saved its probe test in the repo, so every test run guards it."
                    : "You pinned it yourself."}{" "}
              {dateTime(b.createdAt)}
            </div>
          </Box>

          {item && (
            <BeliefCard
              slug={p.slug}
              item={item}
              baseline={p.card.baseline}
              busy={busy}
              fixRun={p.card.fixRun?.beliefId === id && !fixed ? p.card.fixRun : undefined}
              onFix={live && !fixed ? () => run(`fix-${id}`, () => act(id, "fix")) : undefined}
              onProbe={
                live
                  ? () =>
                      run(`probe-${id}`, async () => {
                        const { result } = await act(id, "probe");
                        say(result.passed ? `#${id}: the probe passes now.` : `#${id}: the probe still fails.`);
                      })
                  : undefined
              }
              onPin={live ? () => run(`pin-${id}`, async () => say(`Pinned as a test: ${(await act(id, "pin")).result.path}`)) : undefined}
              onAccept={live && !fixed ? () => run(`accept-${id}`, () => act(id, "accept")) : undefined}
            />
          )}

          <Box title={<><Icon name="clock" size={14} /> History</>} className="history">
            {b.history.length === 0 ? (
              <div className="muted pad">No verdicts yet. A check judges a belief when a change touches it.</div>
            ) : (
              <ol className="vtl">
                {[...b.history].reverse().map((h, i) => (
                  <HistoryItem key={i} h={h} slug={p.slug} />
                ))}
              </ol>
            )}
          </Box>

          {b.probes.length > 0 && (
            <Box title={<><Icon name="flask" size={14} /> Probe tests</>}>
              <div className="pad">
                {[...b.probes].reverse().map((pr) => (
                  <div key={pr.id} className="probe-entry">
                    <div className="muted small">
                      Written {dateTime(pr.createdAt)} · {pr.attempts} attempt{pr.attempts === 1 ? "" : "s"} · {pr.outcome === "proven" ? "proven broken" : pr.after?.passed ? "passes on the code now" : pr.outcome.replace("_", " ")}
                    </div>
                    <ProbePanel probe={pr} baseline={pr.baselineSha} fixed={pr.after?.passed ?? false} />
                  </div>
                ))}
              </div>
            </Box>
          )}
        </div>

        <aside className="col-side">
          <SideField label="Status">
            <StateBadge state={state} small />
          </SideField>
          <SideField label="Kind">
            <span className={`label k-${b.kind}`}>{b.kind}</span>
          </SideField>
          <SideField label="Criticality">{b.criticality === "high" ? <span className="label crit">high</span> : "normal"}</SideField>
          <SideField label="Code it's about">
            {b.anchors.length === 0 ? (
              <span className="muted">No anchors: checked against every change</span>
            ) : (
              <ul className="anchors">
                {b.anchors.map((a, i) => (
                  <li key={i}>
                    <Icon name="file" size={13} /> <code className="inline">{a.file}</code>
                    {a.symbol && <span className="muted"> · {a.symbol}</span>}
                  </li>
                ))}
              </ul>
            )}
          </SideField>
          <SideField label="Last checked">{b.checkedAt ? <code className="inline">{short(b.checkedAt)}</code> : <span className="muted">never</span>}</SideField>
          <SideField label="Activity">
            <ul className="mini-tl">
              {related.slice(0, 8).map((e) => (
                <li key={e.id} className={`t-${e.tone}`}>
                  <i />
                  <span>{e.title}</span>
                  <span className="muted small">{ago(e.at)}</span>
                </li>
              ))}
            </ul>
          </SideField>
          {live && (
            <SideField label="">
              <button className="btn ghost wide" disabled={!!busy} onClick={() => run(`mute-${id}`, () => act(id, b.muted ? "unmute" : "mute"))}>
                <Icon name="mute" size={14} /> {b.muted ? "Unmute: check it again" : "Mute: stop checking it"}
              </button>
            </SideField>
          )}
        </aside>
      </div>
    </div>
  );
}

function SideField({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="side-field">
      {label && <div className="side-label">{label}</div>}
      <div>{children}</div>
    </div>
  );
}

function HistoryItem({ h, slug }: { h: HistoryEntry; slug: string }) {
  const [open, setOpen] = useState(false);
  return (
    <li className={`vtl-item v-${h.verdict}`}>
      <span className="vtl-dot" />
      <div className="vtl-body">
        <div className="vtl-head">
          <span className={`vpill v-${h.verdict}`}>{h.source === "probe" && h.verdict === "broken" ? "proven broken" : h.verdict}</span>
          <span className="muted">
            {SOURCE_LABEL[h.source] ?? h.source} · {dateTime(h.at)}
          </span>
          <a className="shas" href={href("p", slug, "code")} title="Compared these snapshots">
            <code className="inline">{short(h.baselineSha)}</code> → <code className="inline">{short(h.currentSha)}</code>
          </a>
        </div>
        {h.reason && (
          <p>
            <Ticks text={h.reason} />
          </p>
        )}
        {h.counterexample && (
          <p className="example">
            <b>Example:</b> <Ticks text={h.counterexample} />
          </p>
        )}
        {h.evidence.length > 0 && (
          <>
            <button className="link" onClick={() => setOpen(!open)}>
              {open ? "Hide" : "Show"} evidence ({h.evidence.length})
            </button>
            {open &&
              h.evidence.map((e, i) => (
                <div key={i} className="evidence static">
                  <span className="loc">
                    <Icon name="file" size={13} /> {e.file}:{e.line} <span className="muted">({e.side === "after" ? "after" : "before"})</span>
                  </span>
                  <pre>{e.snippet.trim()}</pre>
                </div>
              ))}
          </>
        )}
      </div>
    </li>
  );
}
