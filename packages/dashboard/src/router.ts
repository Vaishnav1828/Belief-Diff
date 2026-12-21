import { useEffect, useState } from "react";

/**
 * Hash routes (#/p/canteen/beliefs/3), so the same build works from
 * `bd dashboard`, from a folder, and from a GitHub Pages sub-path.
 */

export interface Route {
  parts: string[];
  query: URLSearchParams;
}

function parse(): Route {
  const raw = window.location.hash.replace(/^#\/?/, "");
  const [path = "", q = ""] = raw.split("?");
  return { parts: path.split("/").filter(Boolean).map(decodeURIComponent), query: new URLSearchParams(q) };
}

export function useRoute(): Route {
  const [route, setRoute] = useState(parse);
  useEffect(() => {
    const on = () => {
      setRoute(parse());
    };
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return route;
}

export function href(...parts: (string | number | undefined)[]): string {
  return "#/" + parts.filter((p) => p !== undefined && p !== "").map((p) => encodeURIComponent(String(p))).join("/");
}

export function withQuery(base: string, query: Record<string, string | undefined>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) if (v) q.set(k, v);
  const s = q.toString();
  return s ? `${base}?${s}` : base;
}
