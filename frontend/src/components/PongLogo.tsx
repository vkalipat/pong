import { useId } from 'react';

export interface PongLogoProps {
  readonly size?: number;
  readonly badge?: boolean;
  readonly active?: boolean;
  readonly className?: string;
}

/** Pong mark: twin PingOne Gate paddles framing a kinetic teal rally orb. */
export function PongLogo({ size = 24, badge = true, active = false, className }: PongLogoProps) {
  const uid = useId();
  const bgId = `${uid}-bg`;
  const rimId = `${uid}-rim`;
  const padId = `${uid}-pad`;
  const glowId = `${uid}-glow`;
  const orbId = `${uid}-orb`;

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      className={`${className ?? ''}${active ? ' pong-logo-active' : ''}`.trim() || undefined}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={bgId} x1="2" y1="1" x2="30" y2="31" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#142230" />
          <stop offset="100%" stopColor="#070c12" />
        </linearGradient>
        <linearGradient id={rimId} x1="2" y1="1" x2="30" y2="31" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#ffffff" stopOpacity="0.38" />
          <stop offset="55%" stopColor="#ffffff" stopOpacity="0.12" />
          <stop offset="100%" stopColor="#5eead4" stopOpacity="0.32" />
        </linearGradient>
        <linearGradient id={padId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#ffffff" />
          <stop offset="100%" stopColor="#cbd5e1" />
        </linearGradient>
        <radialGradient id={glowId} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#5eead4" stopOpacity="0.55" />
          <stop offset="100%" stopColor="#2dd4bf" stopOpacity="0" />
        </radialGradient>
        <radialGradient id={orbId} cx="35%" cy="30%" r="70%">
          <stop offset="0%" stopColor="#f0fdfa" />
          <stop offset="45%" stopColor="#5eead4" />
          <stop offset="100%" stopColor="#0d9488" />
        </radialGradient>
      </defs>

      {badge && (
        <rect
          x="1"
          y="1"
          width="30"
          height="30"
          rx="8"
          fill={`url(#${bgId})`}
          stroke={`url(#${rimId})`}
          strokeWidth="1"
        />
      )}
      <rect x="6.5" y="7" width="3.5" height="12.5" rx="1.75" fill={`url(#${padId})`} />
      <rect x="22" y="12.5" width="3.5" height="12.5" rx="1.75" fill={`url(#${padId})`} />
      <circle cx="12.6" cy="14.3" r="1.15" fill="#5eead4" fillOpacity="0.45" className="pong-logo-trail" />
      <g className="pong-logo-orb">
        <circle cx="16.5" cy="16.2" r="6" fill={`url(#${glowId})`} />
        <circle cx="16.5" cy="16.2" r="3.2" fill={`url(#${orbId})`} />
        <circle cx="15.5" cy="15.2" r="0.85" fill="#ffffff" fillOpacity="0.88" />
      </g>
    </svg>
  );
}
