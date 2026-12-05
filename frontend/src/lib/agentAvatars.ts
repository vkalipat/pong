import type { BotAvatarGlasses, BotAvatarState, BotAvatarType } from 'bot-avatars';
import type { OrbState } from 'thinking-orbs';
import type { AgentSession, HalftoneBackground } from '../types/cockpit';
import { getEffortProfile, getModelProfile, type ActiveAgentRun } from './runtimeEngine';

const AVATAR_TYPES: readonly BotAvatarType[] = [
  'clover',
  'drop',
  'cat',
  'droid',
  'flower',
  'star',
  'cloud',
  'hexagon',
  'alien',
  'ghost',
  'pebble',
  'circle',
  'mech',
  'pill',
  'triangle',
  'square',
  'blob',
  'puddle',
];

/** Stable bot-avatars shape for a session based on its scene index. */
export function avatarTypeForSession(session: Pick<AgentSession, 'id' | 'backgroundIndex'>): BotAvatarType {
  const idx = Math.max(0, (session.backgroundIndex - 1) % AVATAR_TYPES.length);
  return AVATAR_TYPES[idx] ?? 'clover';
}

export function avatarStateForSession(status: AgentSession['status']): BotAvatarState {
  if (status === 'running' || status === 'waiting-human' || status === 'waiting-step-up') return 'working';
  if (status === 'done') return 'sleeping';
  return 'default';
}

export interface AdaptiveAvatarProps {
  readonly type: BotAvatarType;
  readonly state: BotAvatarState;
  readonly speed: number;
  readonly whirl: number;
  readonly glasses: BotAvatarGlasses;
  readonly headphones: boolean;
}

/** Derives live BotAvatar motion, accessories, and speed from real session model, effort, tools, and run state. */
export function avatarPropsForSession(
  session: AgentSession,
  activeRun?: ActiveAgentRun,
  voiceStatus?: string,
): AdaptiveAvatarProps {
  const modelProf = getModelProfile(session.model);
  const isRunning = Boolean(activeRun) || session.status === 'running';
  const isListening = voiceStatus === 'listening';
  const state: BotAvatarState = isRunning || isListening
    ? 'working'
    : session.status === 'done'
      ? 'sleeping'
      : session.status === 'waiting-step-up' || session.status === 'waiting-human'
        ? 'working'
        : session.thinkingEffort === 'off' && session.status === 'idle'
          ? 'sleeping'
          : 'default';

  return {
    type: avatarTypeForSession(session),
    state,
    speed: isRunning ? Number((modelProf.avatarSpeed * 1.25).toFixed(2)) : modelProf.avatarSpeed,
    whirl: isRunning ? 1 : session.thinkingEffort === 'max' && state === 'working' ? 0.55 : 0,
    glasses: session.thinkingEffort === 'max' ? 'square' : session.thinkingEffort === 'high' ? 'round' : 'none',
    headphones: isListening || session.allowedTools.includes('slack'),
  };
}

export function orbStateForSession(
  status: AgentSession['status'],
  voiceStatus?: string,
  activeRun?: ActiveAgentRun,
): OrbState {
  if (voiceStatus === 'listening') return 'listening';
  if (voiceStatus === 'transcribing') return 'composing';
  if (activeRun) return activeRun.phase;
  if (status === 'waiting-step-up' || status === 'waiting-human') return 'solving';
  if (status === 'running') return 'working';
  return 'breathing';
}

export interface AdaptiveOrbProps {
  readonly state: OrbState;
  readonly speed: number;
  readonly dots: number;
  readonly label: string;
  readonly visible: boolean;
}

/** Derives live ThinkingOrb geometry, speed, density, and label from model, effort, active run, and voice state. */
export function orbPropsForSession(
  session: AgentSession | undefined,
  activeRun?: ActiveAgentRun,
  voiceStatus?: string,
): AdaptiveOrbProps {
  if (!session) {
    return { state: 'breathing', speed: 1, dots: 1, label: '', visible: false };
  }
  const modelProf = getModelProfile(session.model);
  const effortProf = getEffortProfile(session.thinkingEffort);
  const state = orbStateForSession(session.status, voiceStatus, activeRun);
  const visible =
    voiceStatus === 'listening' ||
    voiceStatus === 'transcribing' ||
    Boolean(activeRun) ||
    session.status === 'running' ||
    session.status === 'waiting-human' ||
    session.status === 'waiting-step-up';

  const modelShort = session.model.replace('claude-', '');
  const label =
    voiceStatus === 'listening'
      ? 'Listening…'
      : voiceStatus === 'transcribing'
        ? 'Transcribing voice…'
        : activeRun
          ? activeRun.label
          : session.status === 'waiting-step-up'
            ? `${modelShort} (${session.thinkingEffort}) · waiting on PingOne Gate approval…`
            : session.status === 'waiting-human'
              ? `${modelShort} (${session.thinkingEffort}) · waiting for your decision…`
              : `${modelShort} (${session.thinkingEffort}) · running policy checks…`;

  return {
    state,
    speed: modelProf.orbSpeed,
    dots: effortProf.orbDotDensity,
    label,
    visible,
  };
}

export function sessionDisplayTitle(session: AgentSession, bg: HalftoneBackground): string {
  return session.displayTitle?.trim() || bg.title;
}

export interface SelectableTool {
  readonly id: string;
  readonly label: string;
  readonly gated?: boolean;
}

/** Focused user-selectable tools for each agent. */
export const SELECTABLE_TOOLS: readonly SelectableTool[] = [
  { id: 'pingone', label: 'PingOne', gated: true },
  { id: 'terminal', label: 'Terminal' },
  { id: 'browser', label: 'Browser' },
  { id: 'slack', label: 'Slack' },
];
