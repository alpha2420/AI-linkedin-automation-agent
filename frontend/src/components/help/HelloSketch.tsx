// A hand-drawn style sketch of a friendly person waving hello. Pure SVG line art, so it is
// crisp at any size and follows the theme colours. The hand waves gently (respects reduced motion).

export function HelloSketch({ size = 56, waving = true, className }: { size?: number; waving?: boolean; className?: string }) {
  const ink = 'hsl(176 30% 18%)';
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 120 120"
      className={className}
      role="img"
      aria-label="Sketch of a person waving hi"
    >
      <defs>
        <radialGradient id="hs-bg" cx="35%" cy="30%" r="75%">
          <stop offset="0%" stopColor="hsl(54 100% 92%)" />
          <stop offset="100%" stopColor="hsl(174 50% 88%)" />
        </radialGradient>
      </defs>
      <circle cx="60" cy="60" r="58" fill="url(#hs-bg)" />
      <g transform="translate(-6 4) scale(0.95)" fill="none" stroke={ink} strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
        {/* Shoulders and shirt */}
        <path d="M24 116 C26 94 40 84 60 84 C80 84 94 94 96 116" fill="hsl(0 0% 100%)" />
        <path d="M50 85 L60 97 L70 85" />
        {/* Neck */}
        <path d="M53 74 L53 84 M67 74 L67 84" />
        {/* Head */}
        <path d="M60 22 C45 22 38 33 38 48 C38 64 47 76 60 76 C73 76 82 64 82 48 C82 33 75 22 60 22 Z" fill="hsl(32 60% 92%)" />
        {/* Hair, sketchy strokes */}
        <path d="M38 46 C36 30 46 18 61 19 C75 19 85 29 82 46" fill="hsl(176 25% 22%)" stroke={ink} />
        <path d="M45 30 C52 34 62 33 70 27" stroke="hsl(54 90% 75%)" strokeWidth="1.6" />
        {/* Ears */}
        <path d="M38 50 C33 49 33 58 39 58 M82 50 C87 49 87 58 81 58" />
        {/* Eyes (closed, happy) */}
        <path d="M47 50 C49 47 53 47 55 50 M65 50 C67 47 71 47 73 50" />
        {/* Cheeks */}
        <circle cx="47" cy="59" r="3" fill="hsl(8 80% 85%)" stroke="none" />
        <circle cx="73" cy="59" r="3" fill="hsl(8 80% 85%)" stroke="none" />
        {/* Smile */}
        <path d="M52 62 C56 68 64 68 68 62" />
      </g>
      {/* Waving arm + hand */}
      <g className={waving ? 'hello-wave' : undefined} style={{ transformOrigin: '82px 98px' }}>
        <g transform="translate(-14 4)" fill="none" stroke={ink} strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
          <path d="M92 104 C96 92 100 80 102 70" fill="none" />
          <path d="M97 70 C95 62 96 56 100 55 C101 50 105 50 106 54 C108 50 112 51 112 56 C115 54 118 57 116 62 C116 68 112 74 105 74 C101 74 98 73 97 70 Z" fill="hsl(32 60% 92%)" />
          <path d="M104 50 L103 46 M110 51 L111 47 M115 56 L118 53" stroke="hsl(45 95% 50%)" strokeWidth="2" />
        </g>
      </g>
    </svg>
  );
}
