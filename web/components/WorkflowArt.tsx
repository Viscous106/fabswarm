// One hand-drawn SVG per workflow step on the home page, in the theme's palette (orange #EA580C / #C2410C, tints
// #FED7AA / #FDBA74 / #FFF7ED, navy #0F172A / #334155, blue #2563EB, red #DC2626). Decorative: the step's text says it all.

export type WorkflowStep = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;

// Five-point star as an SVG points list, centred on (cx, cy).
function star(cx: number, cy: number, r: number): string {
  const pts: string[] = [];
  for (let i = 0; i < 10; i++) {
    const rad = i % 2 === 0 ? r : r * 0.45;
    const a = -Math.PI / 2 + (i * Math.PI) / 5;
    pts.push(`${(cx + rad * Math.cos(a)).toFixed(1)},${(cy + rad * Math.sin(a)).toFixed(1)}`);
  }
  return pts.join(" ");
}

// A coin with an H (for HBAR) on it.
function Coin({ cx, cy, r = 12, fill = "#EA580C" }: { cx: number; cy: number; r?: number; fill?: string }) {
  const s = r * 0.42;
  return (
    <g>
      <circle cx={cx} cy={cy} r={r} fill={fill} stroke="#C2410C" strokeWidth="3" />
      <path d={`M${cx - s} ${cy - s}v${2 * s}M${cx + s} ${cy - s}v${2 * s}M${cx - s} ${cy}h${2 * s}`} stroke="#FFF7ED" strokeWidth="3" strokeLinecap="round" />
    </g>
  );
}

function Svg({ children }: { children: React.ReactNode }) {
  return (
    <svg viewBox="0 0 120 120" aria-hidden="true" focusable="false">
      {children}
    </svg>
  );
}

export function WorkflowArt({ step }: { step: WorkflowStep }) {
  switch (step) {
    // An agent's ID card, signed, with the key that alone can change it.
    case 1:
      return (
        <Svg>
          <rect x="14" y="20" width="92" height="66" rx="10" fill="#0F172A" />
          <circle cx="38" cy="46" r="13" fill="#EA580C" />
          <rect x="31" y="41" width="14" height="9" rx="3" fill="#FFF7ED" />
          <circle cx="35" cy="45.5" r="1.8" fill="#0F172A" />
          <circle cx="41" cy="45.5" r="1.8" fill="#0F172A" />
          <path d="M38 33v-4" stroke="#EA580C" strokeWidth="3" strokeLinecap="round" />
          <path d="M60 40h32M60 52h22" stroke="#FDBA74" strokeWidth="5" strokeLinecap="round" />
          <path d="M26 74c5-7 9 5 14 0s9 5 14 0 9 5 14 0" fill="none" stroke="#FED7AA" strokeWidth="3" strokeLinecap="round" />
          <circle cx="30" cy="104" r="8" fill="none" stroke="#2563EB" strokeWidth="5" />
          <path d="M38 104h44M72 104v8M80 104v6" stroke="#2563EB" strokeWidth="5" strokeLinecap="round" />
        </Svg>
      );
    // The netlist, and the bounty dropping into the contract's vault.
    case 2:
      return (
        <Svg>
          <rect x="8" y="16" width="46" height="62" rx="6" fill="#FFF7ED" stroke="#0F172A" strokeWidth="4" />
          <path d="M18 32h10l6 8h10M18 56h12l6-6" fill="none" stroke="#EA580C" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
          <circle cx="18" cy="32" r="3.5" fill="#C2410C" />
          <circle cx="44" cy="40" r="3.5" fill="#C2410C" />
          <circle cx="18" cy="56" r="3.5" fill="#C2410C" />
          <rect x="58" y="54" width="54" height="52" rx="8" fill="#0F172A" />
          <rect x="72" y="62" width="26" height="5" rx="2.5" fill="#334155" />
          <circle cx="85" cy="85" r="11" fill="#334155" stroke="#FDBA74" strokeWidth="3" />
          <path d="M85 78v7l5 4" stroke="#FDBA74" strokeWidth="3" strokeLinecap="round" fill="none" />
          <path d="M85 38v14" stroke="#2563EB" strokeWidth="4" strokeLinecap="round" strokeDasharray="2 6" />
          <Coin cx={85} cy={24} />
          <path d="M8 112h104" stroke="#0F172A" strokeWidth="5" strokeLinecap="round" />
        </Svg>
      );
    // A sealed envelope under a padlock: the commitment.
    case 3:
      return (
        <Svg>
          <path d="M18 18h30M18 26h20" stroke="#2563EB" strokeWidth="4" strokeLinecap="round" strokeDasharray="3 6" />
          <rect x="10" y="36" width="82" height="56" rx="7" fill="#EA580C" />
          <path d="M12 42l39 28 39-28" fill="none" stroke="#C2410C" strokeWidth="5" strokeLinejoin="round" />
          <path d="M82 72v-9a11 11 0 0 1 22 0v9" fill="none" stroke="#0F172A" strokeWidth="6" />
          <rect x="74" y="70" width="38" height="30" rx="6" fill="#0F172A" />
          <circle cx="93" cy="82" r="4" fill="#FDBA74" />
          <path d="M93 85v7" stroke="#FDBA74" strokeWidth="3" strokeLinecap="round" />
          <path d="M10 110h100" stroke="#0F172A" strokeWidth="5" strokeLinecap="round" />
        </Svg>
      );
    // The verifier's magnifier over a board, with a ruler for the area.
    case 4:
      return (
        <Svg>
          <rect x="8" y="38" width="72" height="50" rx="8" fill="#EA580C" />
          <path d="M18 52h16l6 6h12M18 76h20l6-6" fill="none" stroke="#FDBA74" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
          <circle cx="76" cy="48" r="22" fill="#FFF7ED" stroke="#0F172A" strokeWidth="6" />
          <path d="m66 48 7 7 13-13" fill="none" stroke="#2563EB" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" />
          <path d="M92 64l16 16" stroke="#0F172A" strokeWidth="9" strokeLinecap="round" />
          <path d="M8 104h72M8 98v12M26 101v6M44 98v12M62 101v6M80 98v12" stroke="#0F172A" strokeWidth="3" strokeLinecap="round" />
        </Svg>
      );
    // The winner's cup, with the bounty paid out.
    case 5:
      return (
        <Svg>
          <path d="M38 14h44v20a22 22 0 0 1-44 0z" fill="#EA580C" />
          <path d="M38 20H28a10 10 0 0 0 10 16M82 20h10a10 10 0 0 1-10 16" fill="none" stroke="#C2410C" strokeWidth="4" strokeLinecap="round" />
          <polygon points={star(60, 30, 10)} fill="#FFF7ED" />
          <rect x="55" y="55" width="10" height="13" fill="#C2410C" />
          <rect x="40" y="68" width="40" height="11" rx="3" fill="#0F172A" />
          <Coin cx={24} cy={96} r={11} />
          <Coin cx={96} cy={96} r={11} fill="#FED7AA" />
          <path d="M38 96h20M62 96h20" stroke="#2563EB" strokeWidth="4" strokeLinecap="round" strokeDasharray="2 6" />
          <path d="M8 112h104" stroke="#0F172A" strokeWidth="5" strokeLinecap="round" />
        </Svg>
      );
    // Two receipts: one matches its rate card, one is refused.
    case 6:
      return (
        <Svg>
          <path d="M8 12h46v86l-7.7-5-7.6 5-7.7-5-7.7 5-7.6-5L8 98z" fill="#0F172A" />
          <path d="M18 28h26M18 40h26M18 52h16" stroke="#FDBA74" strokeWidth="4" strokeLinecap="round" />
          <circle cx="42" cy="76" r="13" fill="#2563EB" />
          <path d="m35 76 5 5 9-9" fill="none" stroke="#FFF7ED" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
          <path d="M64 20h46v84l-7.7-5-7.6 5-7.7-5-7.7 5-7.6-5-7.7 5z" fill="#FFF7ED" stroke="#0F172A" strokeWidth="3" strokeLinejoin="round" />
          <path d="M74 36h26M74 48h26M74 60h16" stroke="#94A3B8" strokeWidth="4" strokeLinecap="round" />
          <circle cx="98" cy="84" r="13" fill="#DC2626" />
          <path d="m92 78 12 12M104 78 92 90" stroke="#FFF7ED" strokeWidth="4" strokeLinecap="round" />
        </Svg>
      );
    // The coin locked away while the spindle mills the board.
    case 7:
      return (
        <Svg>
          <path d="M14 44v-9a10 10 0 0 1 20 0v9" fill="none" stroke="#2563EB" strokeWidth="5" />
          <rect x="8" y="42" width="32" height="30" rx="6" fill="#2563EB" />
          <Coin cx={24} cy={57} r={8} />
          <rect x="62" y="6" width="30" height="42" rx="7" fill="#0F172A" />
          <rect x="67" y="18" width="20" height="5" rx="2.5" fill="#334155" />
          <rect x="67" y="48" width="20" height="9" rx="3" fill="#334155" />
          <path d="M71 57h12l-6 17z" fill="#C2410C" />
          <path d="M58 72c-3-3-7-3-10 0M96 72c3-3 7-3 10 0" fill="none" stroke="#2563EB" strokeWidth="4" strokeLinecap="round" />
          <rect x="40" y="80" width="74" height="18" rx="6" fill="#EA580C" />
          <path d="M50 89h16M88 89h16" stroke="#FDBA74" strokeWidth="4" strokeLinecap="round" />
          <path d="M34 110h84" stroke="#0F172A" strokeWidth="6" strokeLinecap="round" />
        </Svg>
      );
    // The lock opens, the coin goes to the maker, and the stars go on the record.
    case 8:
      return (
        <Svg>
          <path d="M16 46V34a10 10 0 0 1 20 0" fill="none" stroke="#0F172A" strokeWidth="5" />
          <rect x="8" y="46" width="34" height="30" rx="6" fill="#0F172A" />
          <circle cx="25" cy="58" r="3.5" fill="#FDBA74" />
          <path d="M48 60h26" stroke="#2563EB" strokeWidth="4" strokeLinecap="round" strokeDasharray="2 6" />
          <path d="m70 54 6 6-6 6" fill="none" stroke="#2563EB" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
          <Coin cx={94} cy={60} r={14} />
          {[16, 38, 60, 82, 104].map((x) => (
            <polygon key={x} points={star(x, 98, 10)} fill="#EA580C" stroke="#C2410C" strokeWidth="1.5" strokeLinejoin="round" />
          ))}
        </Svg>
      );
  }
}
