import { BeliefCard } from "../components/Card.js";
import { Icon } from "../components/Icon.js";
import { Empty, Ticks } from "../components/bits.js";
import { href } from "../router.js";
import { plural, short } from "../util.js";
import type { Ctx } from "./Project.js";

/** The card: what broke since the checkpoint, with Fix, Pin, Re-run probe and Accept. */
export function BreaksTab({ ctx }: { ctx: Ctx }) {
  const { p, live, busy, run, act, call, say } = ctx;
  const state = p.card;
  const broken = state.items.length;
  const onlyWeak = broken > 0 && state.items.every((i) => i.verdict?.verdict === "weakened");
  const list = [...state.items, ...state.fixed].sort((a, b) => {
    const rank = (i: typeof a) => (i.verdict?.verdict === "holds" ? 3 : i.source === "probe" ? 0 : i.verdict?.verdict === "broken" ? 1 : 2);
    return rank(a) - rank(b) || (a.criticality === b.criticality ? 0 : a.criticality === "high" ? -1 : 1);
  });

  return (
    <div className="breaks">
      <section className={`hero-card ${broken ? (onlyWeak ? "warn" : "bad") : state.current ? "good" : "idle"}`}>
        <div className="hero-num">{broken}</div>
        <div>
          <h1>
            {!state.current
              ? "Not checked since the checkpoint"
              : broken === 0
                ? `All ${state.totalBeliefs} of your beliefs still hold`
                : `${broken} of your ${state.totalBeliefs} beliefs ${onlyWeak ? "weakened" : broken === 1 ? "broke" : "broke or weakened"}`}
          </h1>
          <p>
            {plural(state.changedFiles.length, "file")} changed since checkpoint <code className="inline">{short(state.baseline)}</code>
            {state.changedFiles.length > 0 && (
              <>
                {" · "}
                <a href={href("p", p.slug, "code")}>see the diff</a>
              </>
            )}
            {" · "}judged by {state.provider}
          </p>
        </div>
      </section>

      {list.length === 0 && (
        <Empty icon="check" title={state.current ? "Nothing broke" : "No check yet"}>
          {state.current
            ? "Every belief the change touched still holds."
            : live
              ? "Click Run check to compare the code with your beliefs."
              : "Run bd check in the repo to compare the code with your beliefs."}
        </Empty>
      )}

      {list.map((item) => {
        const fixed = item.verdict?.verdict === "holds";
        return (
          <BeliefCard
            key={item.id}
            slug={p.slug}
            item={item}
            baseline={state.baseline}
            busy={busy}
            fixRun={state.fixRun?.beliefId === item.id && !fixed ? state.fixRun : undefined}
            onFix={live && !fixed ? () => run(`fix-${item.id}`, () => act(item.id, "fix")) : undefined}
            onProbe={
              live
                ? () =>
                    run(`probe-${item.id}`, async () => {
                      const { result } = await act(item.id, "probe");
                      say(result.passed ? `#${item.id}: the probe passes now.` : `#${item.id}: the probe still fails.`);
                    })
                : undefined
            }
            onPin={
              live
                ? () =>
                    run(`pin-${item.id}`, async () => {
                      const { result } = await act(item.id, "pin");
                      say(`Pinned as a test: ${result.path}`);
                    })
                : undefined
            }
            onAccept={
              live && !fixed
                ? () =>
                    run(`accept-${item.id}`, async () => {
                      await act(item.id, "accept");
                      say(`Accepted #${item.id}: removed from your beliefs.`);
                    })
                : undefined
            }
          />
        );
      })}

      <footer className="card-foot">
        <div className="foot-stats">
          <span className="good">
            <Icon name="check" size={14} /> {state.holds} checked and still hold
          </span>
          <span>
            <Icon name="dot" size={14} /> {state.untouched} not touched by the change
          </span>
          {state.undecided.length > 0 && (
            <span className="warn">
              <Icon name="alert" size={14} /> {state.undecided.length} not decided
            </span>
          )}
        </div>
        {state.undecided.map((u) => (
          <div key={u.id} className="undecided">
            <a href={href("p", p.slug, "beliefs", u.id)}>#{u.id}</a> <Ticks text={u.text} /> <span>({u.note ?? "the model couldn't tell"})</span>
          </div>
        ))}
        {live && (
          <button
            className="btn"
            disabled={!!busy || state.checking}
            onClick={() =>
              run("ack", async () => {
                await call("/ack");
                say("Card closed. The code as it is now is your new checkpoint.");
              })
            }
          >
            <Icon name="flag" size={14} /> Close card and set a new checkpoint
          </button>
        )}
      </footer>
    </div>
  );
}
