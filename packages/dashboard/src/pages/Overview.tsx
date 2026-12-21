import { Icon } from "../components/Icon.js";
import { Box, Spark, StateIcon, Ticks } from "../components/bits.js";
import { href } from "../router.js";
import { ago, beliefState, plural, short, tone } from "../util.js";
import type { Ctx } from "./Project.js";
import { EventRow } from "./Timeline.js";

export function Overview({ ctx }: { ctx: Ctx }) {
  const { p } = ctx;
  const card = p.card;
  const broken = card.items.length;
  const recent = p.timeline.slice(0, 7);
  const kinds = Object.entries(p.kinds).sort((a, b) => b[1] - a[1]);
  const maxKind = Math.max(1, ...kinds.map(([, n]) => n));
  const lastCommit = p.commitList[0];
  const ideaCount = p.timeline.filter((e) => e.side === "idea").length;

  return (
    <div className="overview split-page">
      <div className="col-main">
        <section className={`status-strip ${broken ? (p.health === "broken" ? "bad" : "warn") : card.current ? "good" : "idle"}`}>
          <div className="ss-icon">
            <Icon name={broken ? "alert" : card.current ? "check" : "dot"} size={22} />
          </div>
          <div className="ss-text">
            <h2>
              {!card.current
                ? "No check since the checkpoint"
                : broken === 0
                  ? `All ${card.totalBeliefs} beliefs hold`
                  : `${broken} of ${card.totalBeliefs} beliefs broke or weakened`}
            </h2>
            <p>
              {plural(card.changedFiles.length, "file")} changed since checkpoint <code className="inline">{short(card.baseline)}</code>
              {p.fixed > 0 && <> · {p.fixed} fixed and proven by a test</>}
            </p>
          </div>
          {broken > 0 && (
            <a className="btn primary" href={href("p", p.slug, "breaks")}>
              Review breaks
            </a>
          )}
        </section>

        <div className="two-sides">
          <a className="side-card idea" href={href("p", p.slug, "beliefs")}>
            <div className="sc-head">
              <Icon name="bulb" size={18} /> Ideas
            </div>
            <div className="sc-big">{p.beliefs}</div>
            <div className="sc-sub">beliefs about how the code must behave</div>
            <div className="sc-foot">
              {p.prompts.length > 0 && <span>{plural(p.prompts.length, "prompt")} captured</span>}
              <span>{ideaCount} idea updates</span>
            </div>
          </a>
          <a className="side-card code" href={href("p", p.slug, "code")}>
            <div className="sc-head">
              <Icon name="code" size={18} /> Code
            </div>
            <div className="sc-big">{p.commits}</div>
            <div className="sc-sub">commits{lastCommit ? `, last ${ago(lastCommit.date)}` : ""}</div>
            <div className="sc-foot">
              <span>{plural(p.checkpoints.length, "checkpoint")}</span>
              <span>{plural(p.changes.files.length, "file")} changed now</span>
            </div>
          </a>
        </div>

        <Box
          title={
            <>
              <Icon name="alert" size={14} /> Open breaks
            </>
          }
          right={
            <a className="small" href={href("p", p.slug, "breaks")}>
              Open the card
            </a>
          }
        >
          {card.items.length === 0 && card.fixed.length === 0 ? (
            <div className="muted pad">Nothing is broken.</div>
          ) : (
            [...card.items, ...card.fixed].map((i) => {
              const t = tone(i);
              return (
                <a key={i.id} className="issue" href={href("p", p.slug, "beliefs", i.id)}>
                  <StateIcon state={t === "fixed" ? "fixed" : t === "proven" ? "proven" : t === "weak" ? "weakened" : "broken"} />
                  <div className="issue-main">
                    <div className="issue-title">
                      <Ticks text={i.text} />
                    </div>
                    <div className="issue-meta">
                      #{i.id} · <span className={`pill tiny ${t}`}>{t === "fixed" ? "FIXED" : i.label}</span> ·{" "}
                      <Ticks text={t === "fixed" ? "The probe test passes now." : (i.verdict?.reason ?? "")} />
                    </div>
                  </div>
                </a>
              );
            })
          )}
        </Box>

        <Box
          title={
            <>
              <Icon name="clock" size={14} /> Latest updates
            </>
          }
          right={
            <a className="small" href={href("p", p.slug, "timeline")}>
              Full timeline
            </a>
          }
          className="recent"
        >
          <div className="recent-list">
            {recent.map((e) => (
              <EventRow key={e.id} e={e} slug={p.slug} compact />
            ))}
          </div>
        </Box>
      </div>

      <aside className="col-side">
        <div className="about">
          <h3>About</h3>
          <p>
            Belief Diff watches <b>{p.name}</b> while AI agents change it, and tells you which of your beliefs about the code stopped being true.
          </p>
          <ul className="about-list">
            <li>
              <Icon name="sparkle" size={14} /> Judged by <b>{p.provider}</b>
            </li>
            {p.branch && (
              <li>
                <Icon name="branch" size={14} /> On <b>{p.branch}</b>
              </li>
            )}
            <li>
              <Icon name="flag" size={14} /> Checkpoint <code className="inline">{short(card.baseline)}</code>
            </li>
            <li>
              <Icon name="flask" size={14} /> {plural(p.checks, "check")} run
            </li>
            {p.accepted.length > 0 && (
              <li>
                <Icon name="check" size={14} /> {p.accepted.length} belief{p.accepted.length === 1 ? "" : "s"} accepted as changed
              </li>
            )}
          </ul>
        </div>

        <div className="side-sec">
          <h4>Beliefs by kind</h4>
          {kinds.map(([k, n]) => (
            <a key={k} className="kind-row" href={`${href("p", p.slug, "beliefs")}?kind=${k}`}>
              <span className="kind-name">
                <i className={`dot k-${k}`} /> {k}
              </span>
              <span className="kind-bar">
                <i className={`k-${k}`} style={{ width: `${(n / maxKind) * 100}%` }} />
              </span>
              <span className="kind-n">{n}</span>
            </a>
          ))}
        </div>

        <div className="side-sec">
          <h4>Breaks per check</h4>
          <Spark values={p.spark} height={34} />
        </div>

        <div className="side-sec">
          <h4>Beliefs right now</h4>
          <div className="belief-dots">
            {p.beliefList.map((b) => {
              const s = beliefState(b, card.items, card.fixed);
              return (
                <a key={b.id} href={href("p", p.slug, "beliefs", b.id)} className={`bdot st-${s}`} title={`#${b.id} ${b.text} (${s})`}>
                  {b.id}
                </a>
              );
            })}
          </div>
        </div>
      </aside>
    </div>
  );
}
