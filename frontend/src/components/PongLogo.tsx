import { useId } from 'react';

export interface PongLogoProps {
  readonly size?: number;
  readonly active?: boolean;
  readonly className?: string;
}

/** Pong mark on a transparent background: twin PingOne Gate paddles framing a kinetic teal rally orb. */
export function PongLogo({ size = 24, active = false, className }: PongLogoProps) {
  const uid = useId();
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
        <linearGradient id={padId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#ffffff" />
          <stop offset="100%" stopColor="#cbd5e1" />
        </linearGradient>
        <radialGradient id={glowId} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#5eead4" stopOpacity="0.6" />
          <stop offset="100%" stopColor="#2dd4bf" stopOpacity="0" />
        </radialGradient>
        <radialGradient id={orbId} cx="35%" cy="30%" r="70%">
          <stop offset="0%" stopColor="#f0fdfa" />
          <stop offset="45%" stopColor="#5eead4" />
          <stop offset="100%" stopColor="#0d9488" />
        </radialGradient>
      </defs>

      <rect x="4.5" y="4.5" width="4" height="15" rx="2" fill={`url(#${padId})`} />
      <rect x="23.5" y="12.5" width="4" height="15" rx="2" fill={`url(#${padId})`} />
      <circle cx="11.6" cy="13.8" r="1.2" fill="#5eead4" fillOpacity="0.45" className="pong-logo-trail" />
      <g className="pong-logo-orb">
        <circle cx="16.4" cy="16.2" r="7" fill={`url(#${glowId})`} />
        <circle cx="16.4" cy="16.2" r="3.6" fill={`url(#${orbId})`} />
        <circle cx="15.3" cy="15.1" r="0.95" fill="#ffffff" fillOpacity="0.88" />
      </g>
    </svg>
  );
}
