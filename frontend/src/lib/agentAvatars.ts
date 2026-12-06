// Maps each real local agent session to a BotAvatar personality and adaptive ThinkingOrb state.
import type { BotAvatarProps } from 'bot-avatars';
import type { ThinkingOrbProps } from 'thinking-orbs';
import type { AgentSession, ComposerVoiceStatus, HalftoneBackground } from '../types/pong';
import type { ActiveRunMeta } from './pongController';

export type BotType = NonNullable<BotAvatarProps['type']>;
export type BotState = NonNullable<BotAvatarProps['state']>;
export type BotGlasses = NonNullable<BotAvatarProps['glasses']>;
export type OrbState = NonNullable<ThinkingOrbProps['state']>;

const BOT_TYPES: readonly BotType[] = ['ghost', 'blob', 'droid', 'mech', 'star', 'hexagon', 'cat', 'cloud', 'alien', 'clover'];

export function avatarTypeForSession(session: Pick<AgentSession, 'id' | 'backgroundIndex'>): BotType {
  return BOT_TYPES[Math.abs(session.backgroundIndex) % BOT_TYPES.length] ?? 'ghost';
}

export function sessionDisplayTitle(
  session: Pick<AgentSession, 'displayTitle' | 'name'>,
  bg?: Pick<HalftoneBackground, 'title'>,
): string {
  const custom = session.displayTitle?.trim() || session.name?.trim();
  return custom || bg?.title || 'Agent';
}

export interface SessionAvatarProps {
  readonly type: BotType;
  readonly state: BotState;
  readonly speed: number;
  readonly whirl: number;
  readonly glasses: BotGlasses;
  readonly headphones: boolean;
}

export function avatarPropsForSession(
  session: AgentSession,
  activeRun: ActiveRunMeta | undefined,
  voiceStatus: ComposerVoiceStatus | undefined,
): SessionAvatarProps {
  const type = avatarTypeForSession(session);
  const listening = voiceStatus === 'listening';
  const transcribing = voiceStatus === 'transcribing';

  if (listening) return { type, state: 'default', speed: 1.05, whirl: 0.35, glasses: 'none', headphones: true };
  if (transcribing || activeRun || session.status === 'running') {
    const highEffort = session.thinkingEffort === 'high' || session.thinkingEffort === 'max';
    return {
      type,
      state: 'working',
      speed: highEffort ? 1.55 : 1.2,
      whirl: highEffort ? 0.9 : 0.6,
      glasses: highEffort ? 'round' : 'none',
      headphones: false,
    };
  }
  if (session.status === 'needs-approval') return { type, state: 'default', speed: 0.9, whirl: 0.25, glasses: 'square', headphones: false };
  if (session.status === 'error') return { type, state: 'sleeping', speed: 0.85, whirl: 0.2, glasses: 'none', headphones: false };
  return {
    type,
    state: 'default',
    speed: 0.85,
    whirl: 0.2,
    glasses: session.thinkingEffort === 'max' ? 'round' : 'none',
    headphones: false,
  };
}

export interface SessionOrbProps {
  readonly state: OrbState;
  readonly speed: number;
  readonly dots: number;
  readonly label: string;
  readonly visible: boolean;
}

export function orbPropsForSession(
  session: AgentSession | undefined,
  activeRun: ActiveRunMeta | undefined,
  voiceStatus: ComposerVoiceStatus,
): SessionOrbProps {
  if (voiceStatus === 'listening') return { state: 'listening', speed: 1.25, dots: 7, label: 'Listening…', visible: true };
  if (voiceStatus === 'transcribing') return { state: 'working', speed: 1.35, dots: 7, label: 'Transcribing locally…', visible: true };
  if (activeRun) {
    const high = session?.thinkingEffort === 'high' || session?.thinkingEffort === 'max';
    return {
      state: activeRun.label.includes('approval') ? 'breathing' : high ? 'solving' : 'working',
      speed: high ? 1.55 : 1.18,
      dots: high ? 9 : 7,
      label: activeRun.label,
      visible: true,
    };
  }
  if (session?.status === 'needs-approval') {
    return { state: 'breathing', speed: 0.8, dots: 6, label: 'Waiting for approval…', visible: true };
  }
  return { state: 'breathing', speed: 0.7, dots: 5, label: 'Ready', visible: false };
}
