import { Icon } from "../components/Icon.js";
import { Box, HealthBadge, Spark } from "../components/bits.js";
import { href } from "../router.js";
import type { ProjectsIndex, ProjectSummary } from "../types.js";
import { ago, plural } from "../util.js";

export function Home({ index }: { index: ProjectsIndex }) {
  const ps = index.projects;
  const sum = (f: (p: ProjectSummary) => number) => ps.reduce((n, p) => n + f(p), 0);
  return (
    <div className="home">
      <section className="home-hero">
        <img className="hero-banner" src="brand/banner.webp" alt="Belief Diff: know what changed in what you know" />
        <div className="hero-text">
          <h1>Your projects</h1>
          <p>
            Each project keeps its <span className="idea-word">ideas</span> (what you believe about the code) apart from its{" "}
            <span className="code-word">code</span> (what actually changed), and one timeline shows how they meet.
          </p>
          <div className="stats">
          <Stat n={ps.length} label={ps.length === 1 ? "project" : "projects"} icon="repo" />
          <Stat n={sum((p) => p.beliefs)} label="beliefs tracked" icon="bulb" tone="idea" />
          <Stat n={sum((p) => p.broken + p.weakened)} label="open breaks" icon="alert" tone={sum((p) => p.broken + p.weakened) ? "bad" : undefined} />
          <Stat n={sum((p) => p.fixed)} label="fixed" icon="check" tone="good" />
          </div>
        </div>
      </section>

      <div className="home-grid">
        <div className="project-list">
          {ps.length === 0 && (
            <Box>
              <div className="blank">
                <Icon name="repo" size={28} />
                <h3>No projects yet</h3>
                <p>
                  Run <code className="inline">bd init</code> in a git repo, then <code className="inline">bd dashboard</code>.
                </p>
              </div>
            </Box>
          )}
          {ps.map((p) => (
            <ProjectRow key={p.slug} p={p} />
          ))}
        </div>

        <aside className="home-side">
          <Box title="How a project reads">
            <ul className="legend">
              <li>
                <span className="lg idea">
                  <Icon name="bulb" size={14} />
                </span>
                <div>
                  <b>Beliefs</b> are the idea side: what you or your prompts say must stay true, like "students only see their own
                  orders".
                </div>
              </li>
              <li>
                <span className="lg code">
                  <Icon name="code" size={14} />
                </span>
                <div>
                  <b>Code</b> is what your agents changed: commits, checkpoints and the diff since the last one.
                </div>
              </li>
              <li>
                <span className="lg bad">
                  <Icon name="alert" size={14} />
                </span>
                <div>
                  <b>Breaks</b> are where the two disagree. A probe test that passed before and fails now makes it proven.
                </div>
              </li>
              <li>
                <span className="lg info">
                  <Icon name="clock" size={14} />
                </span>
                <div>
                  <b>Timeline</b> puts both sides on one line, so you can see which change broke which belief.
                </div>
              </li>
            </ul>
          </Box>
          <Box title="Add a project">
            <div className="cmds">
              <div className="muted">In another repo:</div>
              <pre>bd init</pre>
              <pre>bd pin "what must stay true"</pre>
              <div className="muted">Share a read-only copy:</div>
              <pre>bd export --all</pre>
            </div>
          </Box>
        </aside>
      </div>
    </div>
  );
}

function Stat({ n, label, icon, tone }: { n: number; label: string; icon: string; tone?: string }) {
  return (
    <div className={`stat ${tone ?? ""}`}>
      <Icon name={icon} size={18} />
      <b>{n}</b>
      <span>{label}</span>
    </div>
  );
}

function ProjectRow({ p }: { p: ProjectSummary }) {
  const kinds = Object.entries(p.kinds).sort((a, b) => b[1] - a[1]);
  const total = kinds.reduce((n, [, c]) => n + c, 0) || 1;
  return (
    <a className={`project-row h-${p.health}`} href={href("p", p.slug)}>
      <div className="pr-top">
        <Icon name="repo" />
        <span className="pr-name">{p.name}</span>
        <HealthBadge health={p.health} />
        <span className="pr-when">{p.lastActivity ? `Updated ${ago(p.lastActivity)}` : ""}</span>
      </div>
      <div className="pr-mid">
        <div className="pr-counts">
          <span className="c idea">
            <Icon name="bulb" size={14} /> {plural(p.beliefs, "belief")}
          </span>
          {p.broken + p.weakened > 0 && (
            <span className="c bad">
              <Icon name="alert" size={14} /> {p.broken + p.weakened} open break{p.broken + p.weakened === 1 ? "" : "s"}{p.proven ? `, ${p.proven} proven` : ""}
            </span>
          )}
          {p.fixed > 0 && (
            <span className="c good">
              <Icon name="check" size={14} /> {p.fixed} fixed
            </span>
          )}
          <span className="c">
            <Icon name="commit" size={14} /> {plural(p.commits, "commit")}
          </span>
          <span className="c">
            <Icon name="flask" size={14} /> {plural(p.checks, "check")}
          </span>
        </div>
        <div className="pr-spark" title="Beliefs broken at each check">
          <Spark values={p.spark} />
        </div>
      </div>
      <div className="pr-bottom">
        <div className="kindbar">
          {kinds.map(([k, c]) => (
            <i key={k} className={`k-${k}`} style={{ width: `${(c / total) * 100}%` }} title={`${k}: ${c}`} />
          ))}
        </div>
        <div className="pr-meta">
          {kinds.map(([k, c]) => (
            <span key={k}>
              <i className={`dot k-${k}`} />
              {k} {c}
            </span>
          ))}
          <span className="right">
            {p.branch && (
              <>
                <Icon name="branch" size={13} /> {p.branch} ·{" "}
              </>
            )}
            {p.provider}
          </span>
        </div>
      </div>
    </a>
  );
}
