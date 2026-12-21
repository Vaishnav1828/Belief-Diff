import type { BeliefJson, Item } from "./types.js";

export const short = (sha?: string) => (sha ? sha.slice(0, 7) : "");

const rtf = typeof Intl !== "undefined" && "RelativeTimeFormat" in Intl ? new Intl.RelativeTimeFormat(undefined, { numeric: "auto" }) : undefined;

/** "3 hours ago", or the date when it's more than a month back. */
export function ago(iso?: string, now = Date.now()): string {
  if (!iso) return "";
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  const s = Math.round((t - now) / 1000);
  const abs = Math.abs(s);
  if (!rtf || abs > 30 * 86400) return dateOnly(iso);
  if (abs < 45) return "just now";
  if (abs < 3600) return rtf.format(Math.round(s / 60), "minute");
  if (abs < 86400) return rtf.format(Math.round(s / 3600), "hour");
  return rtf.format(Math.round(s / 86400), "day");
}

export function dateOnly(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

export function dateTime(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

export function timeOnly(iso: string): string {
  return new Date(iso).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
}

export function dayKey(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, { weekday: "long", year: "numeric", month: "long", day: "numeric" });
}

export type Tone = "proven" | "broken" | "likely" | "weak" | "fixed";

export function tone(item: Item): Tone {
  if (item.verdict?.verdict === "holds") return "fixed";
  if (item.source === "probe") return "proven";
  if (item.source === "static") return "broken";
  return item.verdict?.verdict === "weakened" ? "weak" : "likely";
}

export function sourceText(b: { sourceType: string; sourceRef: string }): string {
  if (b.sourceType === "pin") return b.sourceRef.startsWith("pinned as test") ? "pinned as a test" : "pinned by you";
  if (b.sourceType === "prompt") return "from your prompt";
  return "from a code comment";
}

/** What a belief's status is right now, for its badge: the card wins over the stored status. */
export type BeliefState = "proven" | "broken" | "weakened" | "fixed" | "holds" | "unchecked" | "muted";

export function beliefState(b: BeliefJson, items: Item[], fixed: Item[]): BeliefState {
  if (b.muted) return "muted";
  const item = items.find((i) => i.id === b.id);
  if (item) return item.source === "probe" ? "proven" : item.verdict?.verdict === "weakened" ? "weakened" : "broken";
  if (fixed.some((i) => i.id === b.id)) return "fixed";
  if (b.status === "holds") return "holds";
  if (b.status === "broken") return "broken";
  if (b.status === "weakened") return "weakened";
  return "unchecked";
}

export const STATE_LABEL: Record<BeliefState, string> = {
  proven: "Proven broken",
  broken: "Broken",
  weakened: "Weakened",
  fixed: "Fixed",
  holds: "Holds",
  unchecked: "Not checked yet",
  muted: "Muted",
};

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
