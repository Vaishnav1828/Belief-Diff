import { useState } from "react";
import { href } from "../router.js";
import type { FixRun, Item, Probe } from "../types.js";
import { short, sourceText, tone } from "../util.js";
import { Icon } from "./Icon.js";
import { Ticks } from "./bits.js";

/** One broken (or fixed) belief, with what to do about it. The buttons show only on a live site. */
export interface CardProps {
  slug: string;
  item: Item;
  baseline: string;
  busy?: string;
  fixRun?: FixRun;
  onFix?: () => void;
  onProbe?: () => void;
  onPin?: () => void;
  onAccept?: () => void;
}

export function BeliefCard({ slug, item, baseline, busy, fixRun, onFix, onProbe, onPin, onAccept }: CardProps) {
  const v = item.verdict!;
  const t = tone(item);
  const ev = v.evidence.find((e) => e.side === "after") ?? v.evidence[0];
  const pinned = item.sourceRef.startsWith("pinned as test");
  const usableProbe = item.probe && (item.probe.outcome === "proven" || item.probe.outcome === "not_reproduced");
  return (
    <article className={`card ${t}`}>
      <div className="card-head">
        <span className={`pill ${t}`}>{t === "fixed" ? "FIXED" : item.label}</span>
        <span className="tags">
          <a href={href("p", slug, "beliefs", item.id)}>#{item.id}</a> · {item.kind}
          {item.criticality === "high" && <span className="crit"> · high</span>} · {sourceText(item)}
        </span>
      </div>
      <h2>
        <a href={href("p", slug, "beliefs", item.id)}>
          <Ticks text={item.text} />
        </a>
      </h2>
      <p className="reason">
        <Ticks text={t === "fixed" ? "The probe test passes on the code as it is now." : v.reason} />
      </p>

      {t !== "fixed" && ev && (
        <a className="evidence" href={href("p", slug, "code")} title="See it in the code changes">
          <span className="loc">
            <Icon name="file" size={13} /> {ev.file}:{ev.line} <span className="muted">({ev.side === "after" ? "now" : "checkpoint"})</span>
          </span>
          <pre>{ev.snippet.trim()}</pre>
        </a>
      )}
      {t !== "fixed" && v.counterexample && (
        <p className="example">
          <b>Example:</b> <Ticks text={v.counterexample} />
        </p>
      )}

      {item.probe && <ProbePanel probe={item.probe} baseline={baseline} fixed={t === "fixed"} />}

      {fixRun && <FixPanel run={fixRun} />}

      <div className="actions">
        {onFix && (
          <button className="btn primary" disabled={!!busy || fixRun?.running} onClick={onFix}>
            <Icon name="wrench" size={14} /> {fixRun?.running ? "Fixing…" : "Fix"}
          </button>
        )}
        {onPin && usableProbe && (
          <button className="btn" disabled={!!busy || pinned} onClick={onPin}>
            <Icon name="pin" size={14} /> {pinned ? "Pinned as test" : "Pin as test"}
          </button>
        )}
        {onProbe && usableProbe && (
          <button className="btn ghost" disabled={!!busy} onClick={onProbe}>
            <Icon name="play" size={14} /> {busy === `probe-${item.id}` ? "Running probe…" : "Re-run probe"}
          </button>
        )}
        {onAccept && (
          <button className="btn ghost" disabled={!!busy} onClick={onAccept} title="You no longer hold this belief">
            <Icon name="check" size={14} /> Accept
          </button>
        )}
      </div>
    </article>
  );
}

export function ProbePanel({ probe, baseline, fixed }: { probe: Probe; baseline: string; fixed: boolean }) {
  const [open, setOpen] = useState<"code" | "output" | undefined>();
  if (probe.outcome === "invalid" || probe.outcome === "error") {
    return <div className="probe muted">{probe.summary}</div>;
  }
  const after = probe.after;
  const why = probe.failure;
  return (
    <div className="probe">
      <div className="runs">
        <span className="run pass">✓ passed on checkpoint {short(baseline)}</span>
        {after && (
          <span className={`run ${after.passed ? "pass" : "fail"}`}>
            {after.passed ? "✓ passes now" : "✗ fails now"} ({short(probe.currentSha)})
          </span>
        )}
        <span className="probe-name">{probe.path}</span>
      </div>
      {!fixed && why && <div className="why">{why}</div>}
      {!fixed && probe.outcome === "not_reproduced" && (
        <div className="why soft">The probe passed on the new code too, so this one isn't confirmed.</div>
      )}
      <div className="toggles">
        <button className="link" onClick={() => setOpen(open === "code" ? undefined : "code")}>
          {open === "code" ? "Hide" : "Show"} probe test
        </button>
        {after && (
          <button className="link" onClick={() => setOpen(open === "output" ? undefined : "output")}>
            {open === "output" ? "Hide" : "Show"} test output
          </button>
        )}
      </div>
      {open === "code" && <pre className="code">{probe.code}</pre>}
      {open === "output" && after && <pre className="code">{after.output}</pre>}
    </div>
  );
}

export function FixPanel({ run }: { run: FixRun }) {
  const [copied, setCopied] = useState(false);
  const failed = !run.running && run.exitCode !== 0;
  const head = run.running
    ? "Claude Code is fixing this…"
    : run.exitCode === 127
      ? "Claude Code isn't installed here. Paste the repair prompt into your agent, then click Re-run probe."
      : failed
        ? `The fix run stopped (exit ${run.exitCode}). You can paste the repair prompt into your agent instead.`
        : "Fix run finished. Running the probe again…";
  return (
    <div className="fix">
      <div className="fix-head">
        {head}
        {!run.running && (
          <button className="link" onClick={() => void navigator.clipboard.writeText(run.prompt).then(() => setCopied(true))}>
            {copied ? "Copied" : "Copy repair prompt"}
          </button>
        )}
      </div>
      <pre className="code">{run.exitCode === 127 ? run.prompt : run.output || "Starting…"}</pre>
    </div>
  );
}
