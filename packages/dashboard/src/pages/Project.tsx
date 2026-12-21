import { useCallback, useEffect, useRef, useState } from "react";
import { Loading } from "../App.js";
import { Icon, Logo } from "../components/Icon.js";
import { Counter, HealthBadge } from "../components/bits.js";
import { loadProject, post, type ActionResult } from "../data.js";
import { href, type Route } from "../router.js";
import type { FixRun, ProjectJson, ProjectSummary } from "../types.js";
import { short } from "../util.js";
import { BeliefPage, BeliefsTab } from "./Beliefs.js";
import { BreaksTab } from "./Breaks.js";
import { CodeTab, CommitPage } from "./Code.js";
import { Overview } from "./Overview.js";
import { TimelineTab } from "./Timeline.js";

/** What every tab gets: the data, and the actions when the site is live. */
export interface Ctx {
  p: ProjectJson;
  live: boolean;
  busy?: string;
  run: (key: string, fn: () => Promise<unknown>) => Promise<void>;
  act: (id: number, action: string) => Promise<ActionResult>;
  call: (path: string) => Promise<unknown>;
  say: (text: string) => void;
}

export function ProjectPage({ summary, route, live }: { summary: ProjectSummary; route: Route; live: boolean }) {
  const slug = summary.slug;
  const [p, setP] = useState<ProjectJson>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState<string>();
  const [toast, setToast] = useState<string>();

  const refresh = useCallback(async () => {
    try {
      setP(await loadProject(slug));
      setError(undefined);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [slug]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Poll while a check or a fix runs.
  const running = p?.card.checking || p?.card.fixRun?.running;
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => void refresh(), 1500);
    return () => clearInterval(t);
  }, [running, refresh]);

  const say = useCallback((text: string) => {
    setToast(text);
    setTimeout(() => setToast(undefined), 5000);
  }, []);

  const run = useCallback(
    async (key: string, fn: () => Promise<unknown>) => {
      setBusy(key);
      try {
        await fn();
      } catch (e) {
        say((e as Error).message);
      } finally {
        setBusy(undefined);
        await refresh();
      }
    },
    [refresh, say],
  );

  const act = useCallback((id: number, action: string) => post<ActionResult>(slug, `/beliefs/${id}/${action}`), [slug]);
  const call = useCallback((path: string) => post(slug, path), [slug]);

  // When a fix run finishes cleanly, re-run the probe so the card turns green on its own.
  const lastRun = useRef<FixRun | undefined>(undefined);
  useEffect(() => {
    const prev = lastRun.current;
    const now = p?.card.fixRun;
    lastRun.current = now;
    if (prev?.running && now && !now.running && now.exitCode === 0) {
      void run(`probe-${now.beliefId}`, async () => {
        const { result } = await act(now.beliefId, "probe");
        say(result.passed ? `#${now.beliefId}: the probe passes now.` : `#${now.beliefId}: the probe still fails.`);
      });
    }
  }, [p?.card.fixRun]);

  const tab = route.parts[2] ?? "";
  const sub = route.parts[3];
  const data = p;
  const breaks = data ? data.card.items.length : summary.broken + summary.weakened;

  const tabs: [string, string, string, number | undefined][] = [
    ["", "Overview", "home", undefined],
    ["beliefs", "Beliefs", "bulb", data?.beliefList.filter((b) => !b.muted).length ?? summary.beliefs],
    ["breaks", "Breaks", "alert", breaks],
    ["code", "Code", "code", undefined],
    ["timeline", "Timeline", "clock", undefined],
  ];
  const activeTab = tab === "commit" ? "code" : tab;

  return (
    <div className="project">
      <div className="phead">
        <div className="phead-in">
          <div className="ptitle">
            <Icon name="repo" size={20} />
            <a href={href("p", slug)} className="pname">
              {summary.name}
            </a>
            <HealthBadge health={data?.health ?? summary.health} />
            <div className="ptitle-right">
              {data?.branch && (
                <span className="chip">
                  <Icon name="branch" size={14} /> {data.branch}
                </span>
              )}
              {data?.card.baseline && (
                <span className="chip" title="The checkpoint the next check compares against">
                  <Icon name="flag" size={14} /> checkpoint {short(data.card.baseline)}
                </span>
              )}
              {live && data && (
                <button
                  className="btn primary"
                  disabled={data.card.checking || !!busy}
                  onClick={() =>
                    run("check", async () => {
                      await call("/check");
                      say("Check finished.");
                    })
                  }
                >
                  <Icon name="flask" size={14} /> {data.card.checking || busy === "check" ? "Checking…" : "Run check"}
                </button>
              )}
            </div>
          </div>
          <nav className="tabs">
            {tabs.map(([key, label, icon, n]) => (
              <a key={key} className={`tab ${activeTab === key ? "on" : ""} ${key === "breaks" && n ? "has-bad" : ""}`} href={href("p", slug, key || undefined)}>
                <Icon name={icon} size={16} />
                {label}
                {n !== undefined && <Counter n={n} />}
              </a>
            ))}
          </nav>
        </div>
      </div>

      {toast && (
        <div className="toast">
          <Logo size={18} /> {toast}
        </div>
      )}

      <div className="pbody">
        {error && !data ? (
          <div className="blank">
            <h3>Can't load {summary.name}</h3>
            <p>{error}</p>
          </div>
        ) : !data ? (
          <Loading />
        ) : (
          <Tab ctx={{ p: data, live, busy, run, act, call, say }} tab={tab} sub={sub} route={route} />
        )}
      </div>
    </div>
  );
}

function Tab({ ctx, tab, sub, route }: { ctx: Ctx; tab: string; sub?: string; route: Route }) {
  switch (tab) {
    case "beliefs":
      return sub ? <BeliefPage ctx={ctx} id={Number(sub)} /> : <BeliefsTab ctx={ctx} query={route.query} />;
    case "breaks":
      return <BreaksTab ctx={ctx} />;
    case "code":
      return <CodeTab ctx={ctx} view={sub} />;
    case "commit":
      return <CommitPage ctx={ctx} sha={sub ?? ""} />;
    case "timeline":
      return <TimelineTab ctx={ctx} query={route.query} />;
    default:
      return <Overview ctx={ctx} />;
  }
}
