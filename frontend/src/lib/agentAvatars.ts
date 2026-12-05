import type { BotAvatarState, BotAvatarType } from 'bot-avatars';
import type { OrbState } from 'thinking-orbs';
import type { AgentSession, HalftoneBackground } from '../types/cockpit';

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

/** Stable bot-avatars shape for a session based on its scene index or id. */
export function avatarTypeForSession(session: Pick<AgentSession, 'id' | 'backgroundIndex'>): BotAvatarType {
  const idx = Math.max(0, (session.backgroundIndex - 1) % AVATAR_TYPES.length);
  return AVATAR_TYPES[idx] ?? 'clover';
}

export function avatarStateForSession(status: AgentSession['status']): BotAvatarState {
  if (status === 'running' || status === 'waiting-human' || status === 'waiting-step-up') return 'working';
  if (status === 'done') return 'sleeping';
  return 'default';
}

export function orbStateForSession(status: AgentSession['status'], voiceStatus?: string): OrbState {
  if (voiceStatus === 'listening') return 'listening';
  if (voiceStatus === 'transcribing') return 'composing';
  if (status === 'waiting-step-up' || status === 'waiting-human') return 'solving';
  if (status === 'running') return 'working';
  return 'breathing';
}

export function sessionDisplayTitle(session: AgentSession, bg: HalftoneBackground): string {
  return session.displayTitle?.trim() || bg.title;
}

export interface SelectableTool {
  readonly id: string;
  readonly label: string;
  readonly gated?: boolean;
}

/** Simple user-selectable tools replacing captain/worker/harness jargon. */
export const SELECTABLE_TOOLS: readonly SelectableTool[] = [
  { id: 'pingone', label: 'PingOne', gated: true },
  { id: 'terminal', label: 'Terminal' },
  { id: 'browser', label: 'Browser' },
  { id: 'diff', label: 'Diff' },
  { id: 'slack', label: 'Slack' },
  { id: 'voice', label: 'Local Voice' },
];
