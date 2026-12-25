interface SpinFilsLogoProps {
  size?: number;
  variant?: 'dark' | 'light';
  animateSplash?: boolean;
  className?: string;
}

export function SpinFilsLogo({
  size = 64,
  variant = 'dark',
  animateSplash = false,
  className = '',
}: SpinFilsLogoProps) {
  const ringStroke = variant === 'dark' ? '#FFFFFF' : '#070E24';
  const spokeStroke = variant === 'dark' ? 'rgba(255,255,255,0.22)' : 'rgba(7,14,36,0.16)';
  const hubFill = variant === 'dark' ? '#070E24' : '#FFFFFF';

  return (
    <div
      className={`inline-flex items-center justify-center shrink-0 ${className}`}
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      <svg
        width={size}
        height={size}
        viewBox="0 0 80 80"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        className={animateSplash ? 'animate-splash-wheel' : ''}
      >
        {/* Outer clean wheel rim */}
        <circle
          cx="40"
          cy="40"
          r="34"
          stroke={ringStroke}
          strokeWidth="3.5"
        />

        {/* Yellow Filsproduction highlight arc (top-right quadrant) */}
        <path
          d="M 40 6 A 34 34 0 0 1 74 40"
          stroke="#FACC15"
          strokeWidth="5"
          strokeLinecap="round"
        />

        {/* Subtle geometric wheel spokes */}
        <line x1="40" y1="10" x2="40" y2="70" stroke={spokeStroke} strokeWidth="2" />
        <line x1="10" y1="40" x2="70" y2="40" stroke={spokeStroke} strokeWidth="2" />
        <line x1="18.8" y1="18.8" x2="61.2" y2="61.2" stroke={spokeStroke} strokeWidth="2" />
        <line x1="61.2" y1="18.8" x2="18.8" y2="61.2" stroke={spokeStroke} strokeWidth="2" />

        {/* Yellow top pointer marker */}
        <circle cx="40" cy="6" r="4" fill="#FACC15" />

        {/* Center hub */}
        <circle
          cx="40"
          cy="40"
          r="11"
          fill={hubFill}
          stroke="#FACC15"
          strokeWidth="3.5"
        />
        <circle cx="40" cy="40" r="3.5" fill="#FACC15" />
      </svg>
    </div>
  );
}
