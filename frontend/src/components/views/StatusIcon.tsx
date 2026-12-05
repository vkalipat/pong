import type { AgentSession } from '../../types/cockpit';

type StatusGlyph = 'running' | 'waiting' | 'done' | 'blocked' | 'idle';

export function statusGlyph(status: AgentSession['status']): StatusGlyph {
  if (status === 'waiting-human' || status === 'waiting-step-up') return 'waiting';
  return status;
}

export const STATUS_TEXT: Readonly<Record<StatusGlyph, string>> = {
  running: 'Running',
  waiting: 'Waiting on you',
  done: 'Done',
  blocked: 'Blocked',
  idle: 'Idle',
};

/** Hoplite-style thread status: teal spinner, amber pulse, green check, red cross, hollow circle. */
export function StatusIcon({ status }: { status: AgentSession['status'] }) {
  const glyph = statusGlyph(status);
  return (
    <span className={`hl-status ${glyph}`} role="img" aria-label={STATUS_TEXT[glyph]}>
      {glyph === 'done' && (
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <circle cx="12" cy="12" r="9.5" />
          <polyline points="8 12.5 11 15.5 16 9.5" />
        </svg>
      )}
      {glyph === 'blocked' && (
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
          <circle cx="12" cy="12" r="9.5" />
          <path d="m9 9 6 6M15 9l-6 6" />
        </svg>
      )}
    </span>
  );
}
