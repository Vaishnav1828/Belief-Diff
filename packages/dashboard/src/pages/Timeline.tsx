import { Icon } from "../components/Icon.js";
import { Empty, Ticks } from "../components/bits.js";
import { href, withQuery } from "../router.js";
import type { TimelineEvent } from "../types.js";
import { dayKey, short, timeOnly } from "../util.js";
import type { Ctx } from "./Project.js";

const KIND_ICON: Record<string, string> = {
  belief: "bulb",
  prompt: "chat",
  commit: "commit",
  checkpoint: "flag",
  verdict: "alert",
  check: "flask",
  probe: "play",
  "pin-test": "pin",
  accept: "check",
  fix: "wrench",
  ack: "flag",
  mute: "mute",
  unmute: "eye",
};

const KIND_LABEL: Record<string, string> = {
  belief: "belief",
  prompt: "prompt",
  commit: "commit",
  checkpoint: "checkpoint",
  verdict: "break",
  check: "check",
  probe: "probe test",
  "pin-test": "pinned test",
  accept: "accepted",
  fix: "fix",
  ack: "checkpoint",
  mute: "muted",
  unmute: "unmuted",
};

export function TimelineTab({ ctx, query }: { ctx: Ctx; query: URLSearchParams }) {
  const { p } = ctx;
  const side = query.get("side");
  const base = href("p", p.slug, "timeline");
  const events = p.timeline.filter((e) => !side || e.side === side);
  const days: [string, TimelineEvent[]][] = [];
  for (const e of events) {
    const d = dayKey(e.at);
    const last = days[days.length - 1];
    if (last && last[0] === d) last[1].push(e);
    else days.push([d, [e]]);
  }
  const ideas = p.timeline.filter((e) => e.side === "idea").length;
  const code = p.timeline.length - ideas;
  return (
    <div className="timeline">
      <div className="tl-head">
        <div>
          <h2>Updates</h2>
          <p className="muted">Ideas on the left, code on the right. Follow the line down to see which change broke which belief.</p>
        </div>
        <span className="seg">
          <a className={!side ? "on" : ""} href={base}>
            Everything <span className="n">{p.timeline.length}</span>
          </a>
          <a className={side === "idea" ? "on idea" : ""} href={withQuery(base, { side: "idea" })}>
            <Icon name="bulb" size={14} /> Ideas <span className="n">{ideas}</span>
          </a>
          <a className={side === "code" ? "on code" : ""} href={withQuery(base, { side: "code" })}>
            <Icon name="code" size={14} /> Code <span className="n">{code}</span>
          </a>
        </span>
      </div>
      {events.length === 0 && <Empty icon="clock" title="Nothing yet" />}
      <div className={`lanes ${side ? "one" : ""}`}>
        {!side && (
          <div className="lane-heads">
            <span className="idea">
              <Icon name="bulb" size={14} /> Ideas: beliefs, prompts, verdicts
            </span>
            <span className="code">
              <Icon name="code" size={14} /> Code: commits and checkpoints
            </span>
          </div>
        )}
        {days.map(([day, list]) => (
          <div key={day} className="tl-day">
            <div className="tl-daylabel">
              <span>{day}</span>
            </div>
            {list.map((e) => (
              <EventRow key={e.id} e={e} slug={p.slug} />
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

export function EventRow({ e, slug, compact }: { e: TimelineEvent; slug: string; compact?: boolean }) {
  const link = e.beliefId !== undefined ? href("p", slug, "beliefs", e.beliefId) : e.kind === "commit" && e.sha ? href("p", slug, "commit", e.sha) : undefined;
  return (
    <div className={`ev side-${e.side} t-${e.tone} ${compact ? "compact" : ""}`}>
      <div className="ev-card">
        <div className="ev-top">
          <span className={`ev-icon k-${e.kind}`}>
            <Icon name={KIND_ICON[e.kind] ?? "dot"} size={14} />
          </span>
          <span className="ev-kind">{KIND_LABEL[e.kind] ?? e.kind}</span>
          <span className="ev-time">{timeOnly(e.at)}</span>
        </div>
        <div className="ev-title">{link ? <a href={link}>{e.title}</a> : e.title}</div>
        {e.detail && (
          <div className={`ev-detail ${e.kind === "prompt" ? "quote" : ""}`}>
            <Ticks text={e.detail} />
          </div>
        )}
        {e.sha && e.kind !== "commit" && e.kind !== "check" && <code className="ev-sha">{short(e.sha)}</code>}
        {e.kind === "commit" && e.sha && <code className="ev-sha">{short(e.sha)}</code>}
      </div>
      <span className="ev-dot" />
    </div>
  );
}
