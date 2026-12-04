// Hand-drawn SVG illustration in the theme's palette (orange #EA580C / #C2410C, tint #FED7AA, navy #0F172A,
// blue #2563EB). No photographs exist of this market yet, so it is drawn, not pictured.

export function BrandMark() {
  return (
    <svg viewBox="0 0 40 40" aria-hidden="true" focusable="false">
      <rect x="7" y="8" width="26" height="22" rx="4" fill="#EA580C" />
      <path d="M12 14h6l3 4h7M12 24h5l2-3" fill="none" stroke="#FDBA74" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="12" cy="14" r="2" fill="#FFF7ED" />
      <circle cx="28" cy="18" r="2" fill="#FFF7ED" />
      <circle cx="12" cy="24" r="2" fill="#FFF7ED" />
      <path d="M6 35h28" stroke="#0F172A" strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}

// The hero: a board on the mill bed, the spindle above it, the toolpath dotted around it. Three layers drift at
// different speeds when the page scrolls (data-speed, read by components/Motion.tsx).
export function HeroArt() {
  return (
    <svg viewBox="0 0 480 440" role="img" aria-label="Illustration of a circuit board on a milling machine bed, with the cutting spindle above it">
      <g className="layer" data-speed="0.10">
        <circle cx="250" cy="205" r="185" fill="#FED7AA" />
      </g>
      <g className="layer" data-speed="0.18">
        <circle cx="78" cy="100" r="26" fill="#2563EB" />
        <circle cx="424" cy="334" r="16" fill="#F97316" />
        <path d="M384 74c14-10 30-10 44 0" fill="none" stroke="#0F172A" strokeWidth="5" strokeLinecap="round" />
        <path d="M394 94c9-6 18-6 27 0" fill="none" stroke="#0F172A" strokeWidth="5" strokeLinecap="round" />
      </g>
      <g className="layer" data-speed="0.05">
        {/* toolpath */}
        <path d="M86 316c42 26 94 38 154 38s112-12 154-38" fill="none" stroke="#2563EB" strokeWidth="5" strokeLinecap="round" strokeDasharray="2 16" />
        {/* bed and stand */}
        <rect x="196" y="366" width="88" height="48" rx="8" fill="#0F172A" />
        <rect x="78" y="336" width="324" height="30" rx="15" fill="#0F172A" />
        <rect x="78" y="328" width="324" height="28" rx="14" fill="#334155" />
        {/* the board */}
        <rect x="118" y="214" width="244" height="118" rx="14" fill="#EA580C" />
        <rect x="118" y="214" width="244" height="118" rx="14" fill="none" stroke="#C2410C" strokeWidth="5" />
        <path
          d="M146 246h44l18 18h30M146 306h52l14-14M272 262h44l16-16M262 300h52l12 12"
          fill="none"
          stroke="#FDBA74"
          strokeWidth="6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <rect x="216" y="248" width="56" height="54" rx="6" fill="#0F172A" />
        <path d="M226 248v-8M240 248v-8M254 248v-8M226 310v-8M240 310v-8M254 310v-8" stroke="#FDBA74" strokeWidth="4" strokeLinecap="round" />
        {[
          [146, 246],
          [146, 306],
          [332, 246],
          [326, 312],
        ].map(([x, y]) => (
          <g key={`${x}-${y}`}>
            <circle cx={x} cy={y} r="9" fill="#FFF7ED" />
            <circle cx={x} cy={y} r="3.5" fill="#7C2D12" />
          </g>
        ))}
        {/* the spindle */}
        <rect x="210" y="34" width="60" height="112" rx="12" fill="#0F172A" />
        <rect x="222" y="58" width="36" height="8" rx="4" fill="#334155" />
        <rect x="222" y="74" width="36" height="8" rx="4" fill="#334155" />
        <rect x="224" y="146" width="32" height="22" rx="5" fill="#334155" />
        <path d="M232 168h16l-8 34z" fill="#C2410C" />
        <path d="M216 196c-6-4-10-4-16 0M264 196c6-4 10-4 16 0" fill="none" stroke="#2563EB" strokeWidth="4" strokeLinecap="round" />
      </g>
    </svg>
  );
}

export function ChapterArt({ step }: { step: 1 | 2 | 3 }) {
  if (step === 1) {
    return (
      <svg viewBox="0 0 120 120" aria-hidden="true" focusable="false">
        <rect x="14" y="30" width="92" height="66" rx="10" fill="#EA580C" />
        <path d="M30 50h22l10 10h28M30 80h30l8-8" fill="none" stroke="#FDBA74" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" />
        <circle cx="30" cy="50" r="6" fill="#FFF7ED" />
        <circle cx="90" cy="60" r="6" fill="#FFF7ED" />
        <circle cx="30" cy="80" r="6" fill="#FFF7ED" />
        <path d="M78 20l14 14M70 12c6-4 14-2 18 4" fill="none" stroke="#2563EB" strokeWidth="4" strokeLinecap="round" />
        <path d="M18 106h84" stroke="#0F172A" strokeWidth="5" strokeLinecap="round" />
      </svg>
    );
  }
  if (step === 2) {
    return (
      <svg viewBox="0 0 120 120" aria-hidden="true" focusable="false">
        <path d="M28 12h64v94l-10-7-11 7-11-7-11 7-11-7-10 7z" fill="#0F172A" />
        <path d="M40 32h40M40 46h40M40 60h24" stroke="#FDBA74" strokeWidth="5" strokeLinecap="round" />
        <circle cx="80" cy="80" r="20" fill="#EA580C" />
        <path d="m71 80 6 6 12-12" fill="none" stroke="#FFF7ED" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" />
        <path d="M14 30c-4 6-4 14 0 20" fill="none" stroke="#2563EB" strokeWidth="4" strokeLinecap="round" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 120 120" aria-hidden="true" focusable="false">
      <rect x="44" y="6" width="32" height="44" rx="8" fill="#0F172A" />
      <rect x="50" y="50" width="20" height="10" rx="3" fill="#334155" />
      <path d="M54 60h12l-6 18z" fill="#C2410C" />
      <path d="M40 74c-4-3-8-3-12 0M80 74c4-3 8-3 12 0" fill="none" stroke="#2563EB" strokeWidth="4" strokeLinecap="round" />
      <rect x="16" y="82" width="88" height="20" rx="6" fill="#EA580C" />
      <path d="M28 92h18M74 92h18" stroke="#FDBA74" strokeWidth="4" strokeLinecap="round" />
      <path d="M10 110h100" stroke="#0F172A" strokeWidth="6" strokeLinecap="round" />
    </svg>
  );
}

// The empty-state drawing: an unrouted board waiting for a design.
export function EmptyArt() {
  return (
    <svg viewBox="0 0 72 72" aria-hidden="true" focusable="false">
      <rect x="8" y="16" width="56" height="42" rx="8" fill="#FED7AA" />
      <rect x="8" y="16" width="56" height="42" rx="8" fill="none" stroke="#EA580C" strokeWidth="3" strokeDasharray="4 5" />
      <circle cx="22" cy="30" r="4" fill="#EA580C" />
      <circle cx="50" cy="44" r="4" fill="#EA580C" />
      <circle cx="36" cy="37" r="2.5" fill="#C2410C" />
    </svg>
  );
}
