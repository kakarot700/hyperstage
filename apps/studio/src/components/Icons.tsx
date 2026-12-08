/** Hand-drawn inline SVG icons for the Resolve-style chrome (no third-party or trademarked artwork). */

export type IconName =
  | "media"
  | "edit"
  | "nodes"
  | "physics"
  | "deliver"
  | "tree"
  | "dsl"
  | "inspector"
  | "diagnostics"
  | "gear"
  | "home"
  | "spark"
  | "command"
  | "first"
  | "prev"
  | "stop"
  | "play"
  | "pause"
  | "next"
  | "last"
  | "loop"
  | "import"
  | "folder"
  | "render"
  | "trash"
  | "fit";

export function Icon({ name, size = 16, className }: { name: IconName; size?: number; className?: string }) {
  const common = {
    width: size,
    height: size,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.5,
    strokeLinecap: "round",
    strokeLinejoin: "round",
    "aria-hidden": true,
    className,
  } as const;
  switch (name) {
    case "media":
      return (
        <svg {...common}>
          <rect x="3" y="5" width="13" height="10" rx="1.5" />
          <rect x="8" y="9" width="13" height="10" rx="1.5" />
          <path d="m12 15 2.5-2.5L18 16" />
        </svg>
      );
    case "edit":
      return (
        <svg {...common}>
          <rect x="3" y="6" width="18" height="4" rx="1" />
          <rect x="3" y="14" width="11" height="4" rx="1" />
          <path d="M17 3v18" />
        </svg>
      );
    case "nodes":
      return (
        <svg {...common}>
          <rect x="2.5" y="4" width="7" height="5" rx="1" />
          <rect x="2.5" y="15" width="7" height="5" rx="1" />
          <rect x="14.5" y="9.5" width="7" height="5" rx="1" />
          <path d="M9.5 6.5c3 0 2 5.5 5 5.5M9.5 17.5c3 0 2-5.5 5-5.5" />
        </svg>
      );
    case "physics":
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="8.5" />
          <path d="M12 3.5v17M3.5 12h17" opacity="0.45" />
          <circle cx="15" cy="9" r="2.2" />
        </svg>
      );
    case "deliver":
      return (
        <svg {...common}>
          <path d="M5 13l3 3 3-3M8 16V5" />
          <path d="M14 7h6M14 11h6M14 15h6M5 20h15" />
        </svg>
      );
    case "tree":
      return (
        <svg {...common}>
          <path d="M5 4v14h5M5 9h5" />
          <rect x="10" y="7" width="9" height="4" rx="1" />
          <rect x="10" y="16" width="9" height="4" rx="1" />
        </svg>
      );
    case "dsl":
      return (
        <svg {...common}>
          <path d="m8 7-5 5 5 5M16 7l5 5-5 5M13.5 5l-3 14" />
        </svg>
      );
    case "inspector":
      return (
        <svg {...common}>
          <path d="M4 7h9M17 7h3M4 17h3M11 17h9" />
          <circle cx="15" cy="7" r="2" />
          <circle cx="9" cy="17" r="2" />
        </svg>
      );
    case "diagnostics":
      return (
        <svg {...common}>
          <path d="M3 12h4l2.5-6 4 12 2.5-6H21" />
        </svg>
      );
    case "gear":
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="3" />
          <path d="M12 2.8v2.6M12 18.6v2.6M2.8 12h2.6M18.6 12h2.6M5.5 5.5l1.8 1.8M16.7 16.7l1.8 1.8M5.5 18.5l1.8-1.8M16.7 7.3l1.8-1.8" />
          <circle cx="12" cy="12" r="6.2" />
        </svg>
      );
    case "home":
      return (
        <svg {...common}>
          <path d="M3.5 11 12 4l8.5 7M6 9.5V20h12V9.5" />
          <path d="M10 20v-5h4v5" />
        </svg>
      );
    case "spark":
      return (
        <svg {...common}>
          <path d="M12 3c.6 4.3 2.7 6.4 7 7-4.3.6-6.4 2.7-7 7-.6-4.3-2.7-6.4-7-7 4.3-.6 6.4-2.7 7-7z" />
          <path d="M19 16.5c.2 1.3.9 2 2.2 2.2-1.3.2-2 .9-2.2 2.2-.2-1.3-.9-2-2.2-2.2 1.3-.2 2-.9 2.2-2.2z" />
        </svg>
      );
    case "command":
      return (
        <svg {...common}>
          <path d="M9 9V6.5A2.5 2.5 0 1 0 6.5 9H9zm0 0h6m-6 0v6m6-6V6.5A2.5 2.5 0 1 1 17.5 9H15zm0 0v6m0 0h2.5a2.5 2.5 0 1 1-2.5 2.5V15zm0 0H9m0 0v2.5A2.5 2.5 0 1 1 6.5 15H9z" />
        </svg>
      );
    case "first":
      return (
        <svg {...common} fill="currentColor" stroke="none">
          <rect x="5" y="6" width="2" height="12" rx="0.5" />
          <path d="M19 6v12l-9-6z" />
        </svg>
      );
    case "prev":
      return (
        <svg {...common} fill="currentColor" stroke="none">
          <path d="M17 6v12l-9-6z" />
        </svg>
      );
    case "stop":
      return (
        <svg {...common} fill="currentColor" stroke="none">
          <rect x="7" y="7" width="10" height="10" rx="1" />
        </svg>
      );
    case "play":
      return (
        <svg {...common} fill="currentColor" stroke="none">
          <path d="M8 6v12l9-6z" />
        </svg>
      );
    case "pause":
      return (
        <svg {...common} fill="currentColor" stroke="none">
          <rect x="7" y="6" width="3.5" height="12" rx="0.6" />
          <rect x="13.5" y="6" width="3.5" height="12" rx="0.6" />
        </svg>
      );
    case "next":
      return (
        <svg {...common} fill="currentColor" stroke="none">
          <path d="M7 6v12l9-6z" />
          <rect x="16" y="6" width="2" height="12" rx="0.5" />
        </svg>
      );
    case "last":
      return (
        <svg {...common} fill="currentColor" stroke="none">
          <path d="M5 6v12l9-6z" />
          <rect x="17" y="6" width="2" height="12" rx="0.5" />
        </svg>
      );
    case "loop":
      return (
        <svg {...common}>
          <path d="M4 12V10a3 3 0 0 1 3-3h12l-3-3M20 12v2a3 3 0 0 1-3 3H5l3 3" />
        </svg>
      );
    case "import":
      return (
        <svg {...common}>
          <path d="M12 4v11M7.5 10.5 12 15l4.5-4.5" />
          <path d="M4 15v4h16v-4" />
        </svg>
      );
    case "folder":
      return (
        <svg {...common}>
          <path d="M3 7.5V18a1 1 0 0 0 1 1h16a1 1 0 0 0 1-1V9a1 1 0 0 0-1-1h-8l-2-2.5H4a1 1 0 0 0-1 1z" />
        </svg>
      );
    case "render":
      return (
        <svg {...common}>
          <rect x="3" y="5" width="18" height="12" rx="1.5" />
          <path d="M8 21h8M12 17v4" />
          <path d="m10.5 8.5 4 2.5-4 2.5z" fill="currentColor" />
        </svg>
      );
    case "trash":
      return (
        <svg {...common}>
          <path d="M4 7h16M9.5 7V4.5h5V7M6.5 7l1 13h9l1-13" />
        </svg>
      );
    case "fit":
      return (
        <svg {...common}>
          <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />
        </svg>
      );
  }
}
