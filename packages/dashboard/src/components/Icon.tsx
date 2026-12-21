// Small line icons, drawn for this site (16px grid, stroke = currentColor).

const PATHS: Record<string, string> = {
  home: "M2.5 7.5 8 3l5.5 4.5M4 6.5V13h3V9.5h2V13h3V6.5",
  bulb: "M8 1.8a4.2 4.2 0 0 0-2.5 7.6c.5.4.8 1 .8 1.6v.5h3.4V11c0-.6.3-1.2.8-1.6A4.2 4.2 0 0 0 8 1.8ZM6.3 13.2h3.4M6.8 14.7h2.4",
  code: "m5.5 4.5-3.5 3.5 3.5 3.5M10.5 4.5l3.5 3.5-3.5 3.5",
  commit: "M1.5 8h3.7M10.8 8h3.7M8 5.2a2.8 2.8 0 1 1 0 5.6 2.8 2.8 0 0 1 0-5.6Z",
  clock: "M8 1.8a6.2 6.2 0 1 1 0 12.4A6.2 6.2 0 0 1 8 1.8ZM8 4.5V8l2.4 1.6",
  alert: "M8 1.8 1.6 13.2h12.8L8 1.8ZM8 6v3.4M8 11.2v.3",
  check: "m3 8.5 3.2 3L13 4.5",
  x: "m4 4 8 8M12 4l-8 8",
  pin: "M10.2 1.8 14.2 5.8 11.6 7.2 9.4 11.4 4.6 6.6 8.8 4.4 10.2 1.8ZM7 9l-5 5",
  flask: "M6 1.8h4M6.6 1.8v4L2.7 12.6a1.1 1.1 0 0 0 1 1.6h8.6a1.1 1.1 0 0 0 1-1.6L9.4 5.8v-4M4.6 9.6h6.8",
  branch: "M4.5 2.5v11M4.5 13.5a1.5 1.5 0 1 0 0-.1M11.5 5.5a1.5 1.5 0 1 0 0-.1M11.5 5.5c0 4-7 3-7 6",
  file: "M4 1.8h5l3 3v9.4H4V1.8ZM9 1.8v3h3",
  search: "M7 2.5a4.5 4.5 0 1 1 0 9 4.5 4.5 0 0 1 0-9ZM10.3 10.3 13.5 13.5",
  sun: "M8 5a3 3 0 1 1 0 6 3 3 0 0 1 0-6ZM8 1v1.5M8 13.5V15M1 8h1.5M13.5 8H15M3 3l1 1M12 12l1 1M3 13l1-1M12 4l1-1",
  moon: "M13.5 10A6 6 0 0 1 6 2.5a6 6 0 1 0 7.5 7.5Z",
  wrench: "M10.5 1.8a3.4 3.4 0 0 0-3.2 4.6L2 11.7 4.3 14l5.3-5.3a3.4 3.4 0 0 0 4.6-3.2l-2 2-2-.5-.5-2 2-2a3.4 3.4 0 0 0-1.2-.2Z",
  mute: "M2 5.8h2.6L8 3v10L4.6 10.2H2V5.8ZM11 6l3.5 4M14.5 6 11 10",
  eye: "M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8ZM8 6a2 2 0 1 1 0 4 2 2 0 0 1 0-4Z",
  play: "M4.5 2.8v10.4L13 8 4.5 2.8Z",
  flag: "M3 14.5V2M3 2.5h8.5l-1.8 3 1.8 3H3",
  chat: "M2 3h12v8H7l-3 2.5V11H2V3Z",
  layers: "M8 1.8 1.8 5 8 8.2 14.2 5 8 1.8ZM1.8 8 8 11.2 14.2 8M1.8 11 8 14.2 14.2 11",
  arrowLeft: "M13 8H3M7 4 3 8l4 4",
  external: "M9 2.5h4.5V7M13.5 2.5 7 9M11.5 9.5v4h-9v-9h4",
  split: "M2 2.5h12v11H2v-11ZM8 2.5v11",
  unified: "M2 2.5h12v11H2v-11ZM2 8h12",
  dot: "M8 6a2 2 0 1 1 0 4 2 2 0 0 1 0-4Z",
  repo: "M3 2.5h8.5a1 1 0 0 1 1 1v9H4.5a1.5 1.5 0 0 0 0 3H12.5M3 2.5v11.5M5.5 2.5v6l1.2-.9 1.3.9v-6",
  diff: "M8 2v5M5.5 4.5h5M5.5 11.5h5M3 1.8h10v12.4H3V1.8Z",
  sparkle: "M8 1.5v3M8 11.5v3M1.5 8h3M11.5 8h3M3.6 3.6l2 2M10.4 10.4l2 2M3.6 12.4l2-2M10.4 5.6l2-2",
};

export function Icon({ name, size = 16, className }: { name: keyof typeof PATHS | string; size?: number; className?: string }) {
  return (
    <svg
      className={`icon ${className ?? ""}`}
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d={PATHS[name] ?? PATHS.dot} />
    </svg>
  );
}

/** Belief Diff's mark: a split brain (belief blue, diff rose) with the green delta. */
export function Logo({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden className="logo-mark">
      <defs>
        <linearGradient id="bd-tile" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#1D2130" />
          <stop offset="1" stopColor="#0B0D12" />
        </linearGradient>
        <linearGradient id="bd-belief" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#B4C8FF" />
          <stop offset="1" stopColor="#5C7BE6" />
        </linearGradient>
        <linearGradient id="bd-diff" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#FFA486" />
          <stop offset="1" stopColor="#DE5679" />
        </linearGradient>
        <linearGradient id="bd-delta" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#A6F2CF" />
          <stop offset="1" stopColor="#36C987" />
        </linearGradient>
      </defs>
      <rect width="64" height="64" rx="14" fill="url(#bd-tile)" />
      <path d="M30 13c-6-3-15 1-15 8-4 2-5 8-1 11-2 6 3 12 10 12 2 4 5 5 6 4z" fill="url(#bd-belief)" />
      <path d="M34 13c6-3 15 1 15 8 4 2 5 8 1 11 2 6-3 12-10 12-2 4-5 5-6 4z" fill="url(#bd-diff)" transform="translate(1.5 2)" />
      <path d="M32 40l6 10H26z" fill="url(#bd-delta)" />
    </svg>
  );
}
