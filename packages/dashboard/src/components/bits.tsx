import type { ReactNode } from "react";
import type { Health } from "../types.js";
import { STATE_LABEL, type BeliefState } from "../util.js";
import { Icon } from "./Icon.js";

const STATE_ICON: Record<BeliefState, string> = {
  proven: "flask",
  broken: "x",
  weakened: "alert",
  fixed: "check",
  holds: "check",
  unchecked: "dot",
  muted: "mute",
};

export function StateBadge({ state, small }: { state: BeliefState; small?: boolean }) {
  return (
    <span className={`badge st-${state} ${small ? "small" : ""}`}>
      <Icon name={STATE_ICON[state]} size={small ? 12 : 14} />
      {STATE_LABEL[state]}
    </span>
  );
}

export function StateIcon({ state }: { state: BeliefState }) {
  return (
    <span className={`state-icon st-${state}`} title={STATE_LABEL[state]}>
      <Icon name={STATE_ICON[state]} size={14} />
    </span>
  );
}

const HEALTH: Record<Health, [string, string]> = {
  broken: ["Broken beliefs", "x"],
  weakened: ["Weakened beliefs", "alert"],
  ok: ["All beliefs hold", "check"],
  unchecked: ["Not checked yet", "dot"],
};

export function HealthBadge({ health }: { health: Health }) {
  const [label, icon] = HEALTH[health];
  return (
    <span className={`badge health-${health}`}>
      <Icon name={icon} size={14} />
      {label}
    </span>
  );
}

/** Breaks per check, as little bars. */
export function Spark({ values, height = 26 }: { values: number[]; height?: number }) {
  if (values.length === 0) return <span className="spark empty">no checks yet</span>;
  const max = Math.max(1, ...values);
  const w = 8;
  const gap = 3;
  return (
    <svg className="spark" width={values.length * (w + gap)} height={height} aria-label={`Breaks per check: ${values.join(", ")}`}>
      {values.map((v, i) => {
        const h = v === 0 ? 3 : Math.max(5, (v / max) * (height - 2));
        return <rect key={i} x={i * (w + gap)} y={height - h} width={w} height={h} rx={2} className={v === 0 ? "ok" : "bad"} />;
      })}
    </svg>
  );
}

/** A coloured initial for a commit author. */
export function Avatar({ name, size = 20 }: { name: string; size?: number }) {
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) % 360;
  const agent = /claude|agent|bot/i.test(name);
  return (
    <span
      className={`avatar ${agent ? "agent" : ""}`}
      style={{ width: size, height: size, fontSize: size * 0.48, background: agent ? undefined : `hsl(${h} 45% 42%)` }}
      title={name}
    >
      {agent ? <Icon name="sparkle" size={size * 0.62} /> : (name.trim()[0] ?? "?").toUpperCase()}
    </span>
  );
}

export function Empty({ icon, title, children }: { icon: string; title: string; children?: ReactNode }) {
  return (
    <div className="blank">
      <Icon name={icon} size={28} />
      <h3>{title}</h3>
      {children && <p>{children}</p>}
    </div>
  );
}

export function Box({ title, right, children, className }: { title?: ReactNode; right?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`box ${className ?? ""}`}>
      {title && (
        <header className="box-head">
          <h3>{title}</h3>
          {right}
        </header>
      )}
      {children}
    </section>
  );
}

export function Counter({ n }: { n: number }) {
  return <span className="counter">{n}</span>;
}

export function Code({ children }: { children: ReactNode }) {
  return <code className="inline">{children}</code>;
}

/** Text with `backticks` shown as code. */
export function Ticks({ text }: { text: string }) {
  const parts = text.split(/(`[^`]+`)/g);
  return (
    <>
      {parts.map((p, i) => (p.startsWith("`") && p.endsWith("`") && p.length > 2 ? <code className="inline" key={i}>{p.slice(1, -1)}</code> : p))}
    </>
  );
}
