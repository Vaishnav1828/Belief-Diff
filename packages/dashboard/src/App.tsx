import { useEffect, useState } from "react";
import { Icon, Logo } from "./components/Icon.js";
import { loadProjects } from "./data.js";
import { Home } from "./pages/Home.js";
import { ProjectPage } from "./pages/Project.js";
import { href, useRoute } from "./router.js";
import type { ProjectsIndex } from "./types.js";

type Theme = "dark" | "light";

function useTheme(): [Theme, () => void] {
  const [theme, setTheme] = useState<Theme>(() => {
    const saved = localStorage.getItem("bd-theme");
    if (saved === "dark" || saved === "light") return saved;
    return window.matchMedia?.("(prefers-color-scheme: light)").matches ? "light" : "dark";
  });
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);
  return [
    theme,
    () => {
      const next = theme === "dark" ? "light" : "dark";
      localStorage.setItem("bd-theme", next);
      setTheme(next);
    },
  ];
}

export function App() {
  const route = useRoute();
  const [theme, toggle] = useTheme();
  const [index, setIndex] = useState<ProjectsIndex>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    loadProjects()
      .then(setIndex)
      .catch((e: Error) => setError(e.message));
  }, []);

  const [page, slug] = route.parts;
  const current = page === "p" ? index?.projects.find((p) => p.slug === slug) : undefined;

  useEffect(() => {
    document.title = current ? `${current.name} · Belief Diff` : "Belief Diff";
  }, [current]);

  return (
    <div className="app">
      <header className="topbar">
        <div className="topbar-in">
          <a className="brand" href={href()}>
            <Logo size={30} />
            <span className="brand-name">
              Belief <b>Diff</b>
            </span>
          </a>
          {current && (
            <nav className="crumbs">
              <span className="sep">/</span>
              <a href={href("p", current.slug)}>{current.name}</a>
            </nav>
          )}
          <div className="topbar-right">
            {index && (
              <span className={`mode ${index.live ? "live" : "static"}`} title={index.live ? "Running on your machine: the buttons work" : "A read-only copy"}>
                <i /> {index.live ? "Live on your machine" : "Read-only demo"}
              </span>
            )}
            <button className="icon-btn" onClick={toggle} title={`Switch to ${theme === "dark" ? "light" : "dark"} theme`}>
              <Icon name={theme === "dark" ? "sun" : "moon"} />
            </button>
          </div>
        </div>
      </header>

      {index && !index.live && <StaticNote exportedAt={index.exportedAt} />}

      <main className="main">
        {error && !index ? (
          <div className="blank">
            <h3>Can't load Belief Diff</h3>
            <p>{error}</p>
            <p className="muted">Start it from a repo with: bd dashboard</p>
          </div>
        ) : !index ? (
          <Loading />
        ) : page === "p" && slug ? (
          current ? (
            <ProjectPage key={slug} summary={current} route={route} live={index.live} />
          ) : (
            <div className="blank">
              <h3>No project called "{slug}"</h3>
              <a href={href()}>See all projects</a>
            </div>
          )
        ) : (
          <Home index={index} />
        )}
      </main>

      <footer className="sitefoot">
        <Logo size={18} /> Belief Diff · know what changed in what you know ·{" "}
        <a href="https://github.com/Vaishnav1828/Belief-Diff" target="_blank" rel="noreferrer">
          GitHub
        </a>
      </footer>
    </div>
  );
}

function StaticNote({ exportedAt }: { exportedAt?: string }) {
  const [hidden, setHidden] = useState(() => sessionStorage.getItem("bd-note") === "1");
  if (hidden) return null;
  return (
    <div className="static-note">
      <Icon name="eye" size={14} />
      <span>
        You're looking at a read-only copy{exportedAt ? ` made ${new Date(exportedAt).toLocaleDateString()}` : ""}. Run <code className="inline">bd dashboard</code> in
        your repo to check, fix and pin beliefs live.
      </span>
      <button
        className="icon-btn"
        onClick={() => {
          sessionStorage.setItem("bd-note", "1");
          setHidden(true);
        }}
        aria-label="Hide"
      >
        <Icon name="x" size={14} />
      </button>
    </div>
  );
}

export function Loading() {
  return (
    <div className="loading">
      <span className="spinner" /> Loading…
    </div>
  );
}
