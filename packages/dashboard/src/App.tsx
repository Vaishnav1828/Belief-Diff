import { useCallback, useEffect, useRef, useState } from "react";
import type { CardState, FixRun, Item, Probe } from "./types.js";

async function api<T = unknown>(path: string, method: "GET" | "POST" = "GET"): Promise<T> {
  const res = await fetch(path, { method, headers: method === "POST" ? { "X-Belief-Diff": "1" } : {} });
  const body = await res.json();
  if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`);
  return body as T;
}

const short = (sha?: string) => (sha ? sha.slice(0, 7) : "");

function tone(item: Item): "proven" | "broken" | "likely" | "weak" | "fixed" {
  if (item.verdict?.verdict === "holds") return "fixed";
  if (item.source === "probe") return "proven";
  if (item.source === "static") return "broken";
  return item.verdict?.verdict === "weakened" ? "weak" : "likely";
}

function sourceText(item: Item): string {
  if (item.sourceType === "pin") return item.sourceRef.startsWith("pinned as test") ? "pinned as a test" : "pinned by you";
  if (item.sourceType === "prompt") return "from your prompt";
  return "from a code comment";
}

export function App() {
  const [state, setState] = useState<CardState>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState<string>();
  const [toast, setToast] = useState<string>();

  const refresh = useCallback(async () => {
    try {
      setState(await api<CardState>("/api/state"));
      setError(undefined);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Poll while a check or a fix runs.
  const live = state?.checking || state?.fixRun?.running;
  useEffect(() => {
    if (!live) return;
    const t = setInterval(() => void refresh(), 1500);
    return () => clearInterval(t);
  }, [live, refresh]);

  const say = (text: string) => {
    setToast(text);
    setTimeout(() => setToast(undefined), 5000);
  };

  async function run(key: string, fn: () => Promise<unknown>) {
    setBusy(key);
    try {
      await fn();
    } catch (e) {
      say((e as Error).message);
    } finally {
      setBusy(undefined);
      await refresh();
    }
  }

  const act = (id: number, action: string) => api<{ result: any; state: CardState }>(`/api/beliefs/${id}/${action}`, "POST");

  // When a fix run finishes cleanly, re-run the probe so the card turns green on its own.
  const lastRun = useRef<FixRun | undefined>(undefined);
  useEffect(() => {
    const prev = lastRun.current;
    const now = state?.fixRun;
    lastRun.current = now;
    if (prev?.running && now && !now.running && now.exitCode === 0) {
      void run(`probe-${now.beliefId}`, async () => {
        const { result } = await act(now.beliefId, "probe");
        say(result.passed ? `#${now.beliefId}: the probe passes now.` : `#${now.beliefId}: the probe still fails.`);
      });
    }
  }, [state?.fixRun]);

  if (error && !state) return <div className="page"><div className="empty">Can't reach Belief Diff: {error}</div></div>;
  if (!state) return <div className="page"><div className="empty">Loading…</div></div>;

  const broken = state.items.length;
  return (
    <div className="page">
      <header className="top">
        <div className="brand">
          <span className="logo" aria-hidden>
            <i /> <i /> <i />
          </span>
          Belief Diff
        </div>
        <div className="meta">
          <span title={state.root}>{state.root.split(/[\\/]/).pop()}</span>
          <span>{state.provider}</span>
        </div>
        <button className="btn ghost" disabled={state.checking || !!busy} onClick={() => run("check", () => api("/api/check", "POST"))}>
          {state.checking || busy === "check" ? "Checking…" : "Run check"}
        </button>
      </header>

      <section className="headline">
        <h1 className={broken ? "bad" : "good"}>
          {broken === 0
            ? `All ${state.totalBeliefs} of your beliefs still hold.`
            : `${broken} of your ${state.totalBeliefs} beliefs ${broken === 1 ? "broke" : "broke or weakened"}.`}
        </h1>
        <p>
          {state.changedFiles.length} files changed since checkpoint <code>{short(state.baseline)}</code>
          {state.changedFiles.length > 0 && (
            <span className="files"> · {state.changedFiles.slice(0, 4).join(", ")}{state.changedFiles.length > 4 ? ", …" : ""}</span>
          )}
        </p>
      </section>

      {toast && <div className="toast">{toast}</div>}

      {[...state.items, ...state.fixed]
        .sort((a, b) => (a.criticality === b.criticality ? 0 : a.criticality === "high" ? -1 : 1))
        .map((item) => {
          const fixed = item.verdict?.verdict === "holds";
          return (
            <BeliefCard
              key={item.id}
              item={item}
              baseline={state.baseline}
              busy={busy}
              fixRun={state.fixRun?.beliefId === item.id && !fixed ? state.fixRun : undefined}
              onFix={fixed ? undefined : () => run(`fix-${item.id}`, () => act(item.id, "fix"))}
              onProbe={() =>
                run(`probe-${item.id}`, async () => {
                  const { result } = await act(item.id, "probe");
                  say(result.passed ? `#${item.id}: the probe passes now.` : `#${item.id}: the probe still fails.`);
                })
              }
              onPin={() =>
                run(`pin-${item.id}`, async () => {
                  const { result } = await act(item.id, "pin");
                  say(`Pinned as a test: ${result.path}`);
                })
              }
              onAccept={
                fixed
                  ? undefined
                  : () =>
                      run(`accept-${item.id}`, async () => {
                        await act(item.id, "accept");
                        say(`Accepted #${item.id}: removed from your beliefs.`);
                      })
              }
            />
          );
        })}

      <footer className="foot">
        <div>
          {state.holds} checked and still hold · {state.untouched} not touched by the change
          {state.undecided.length > 0 && <> · {state.undecided.length} not decided</>}
        </div>
        {state.undecided.map((u) => (
          <div key={u.id} className="undecided">
            #{u.id} {u.text} <span>({u.note ?? "the model couldn't tell"})</span>
          </div>
        ))}
        <button
          className="btn"
          disabled={!!busy || state.checking}
          onClick={() =>
            run("ack", async () => {
              await api("/api/ack", "POST");
              say("Card closed. The code as it is now is your new checkpoint.");
            })
          }
        >
          Close card
        </button>
      </footer>
    </div>
  );
}

interface CardProps {
  item: Item;
  baseline: string;
  busy?: string;
  fixRun?: FixRun;
  onFix?: () => void;
  onProbe?: () => void;
  onPin?: () => void;
  onAccept?: () => void;
}

function BeliefCard({ item, baseline, busy, fixRun, onFix, onProbe, onPin, onAccept }: CardProps) {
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
          #{item.id} · {item.kind}
          {item.criticality === "high" && " · high"} · {sourceText(item)}
        </span>
      </div>
      <h2>{item.text}</h2>
      <p className="reason">{t === "fixed" ? "The probe test passes on the code as it is now." : v.reason}</p>

      {t !== "fixed" && ev && (
        <pre className="evidence">
          <span className="loc">
            {ev.file}:{ev.line}
          </span>
          {ev.snippet.trim()}
        </pre>
      )}
      {t !== "fixed" && v.counterexample && (
        <p className="example">
          <b>Example:</b> {v.counterexample}
        </p>
      )}

      {item.probe && <ProbePanel probe={item.probe} baseline={baseline} fixed={t === "fixed"} />}

      {fixRun && <FixPanel run={fixRun} />}

      <div className="actions">
        {onFix && (
          <button className="btn primary" disabled={!!busy || fixRun?.running} onClick={onFix}>
            {fixRun?.running ? "Fixing…" : "Fix"}
          </button>
        )}
        {onPin && usableProbe && (
          <button className="btn" disabled={!!busy || pinned} onClick={onPin}>
            {pinned ? "Pinned as test" : "Pin as test"}
          </button>
        )}
        {onProbe && usableProbe && (
          <button className="btn ghost" disabled={!!busy} onClick={onProbe}>
            {busy === `probe-${item.id}` ? "Running probe…" : "Re-run probe"}
          </button>
        )}
        {onAccept && (
          <button className="btn ghost" disabled={!!busy} onClick={onAccept} title="You no longer hold this belief">
            Accept
          </button>
        )}
      </div>
    </article>
  );
}

function ProbePanel({ probe, baseline, fixed }: { probe: Probe; baseline: string; fixed: boolean }) {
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

function FixPanel({ run }: { run: FixRun }) {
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
