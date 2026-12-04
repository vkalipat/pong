// Makes every agent @-able in Slack as `@pong-<slug>`. One Slack app (one bot
// user) carries all agents: it reads channel and DM messages and routes the
// `@pong-...` handle in the text to the bound agent. Every Slack-started run
// still goes through the PingOne gate.
import type { SlackAgentBinding, SlackMentionEvent, SlackWorkspaceConfig } from '../types/cockpit';

const HANDLE_PREFIX = 'pong-';
export const MAX_HANDLE_NAME_LENGTH = 32; // characters after "@"

function slugify(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/^pong-/, '');
}

const trimToLength = (value: string, max: number) => value.slice(0, max).replace(/-+$/, '');

/** `@pong-<slug>`: lowercase letters, digits and hyphens, at most 32 characters after "@". */
export function generateUniqueSlackHandle(agentName: string, existingHandles: readonly string[]): string {
  const taken = new Set(existingHandles.map((h) => h.toLowerCase()));
  const room = MAX_HANDLE_NAME_LENGTH - HANDLE_PREFIX.length;
  const slug = trimToLength(slugify(agentName), room) || 'agent';
  for (let n = 1; ; n += 1) {
    const suffix = n === 1 ? '' : `-${n}`;
    const handle = `@${HANDLE_PREFIX}${trimToLength(slug, room - suffix.length)}${suffix}`;
    if (!taken.has(handle)) return handle;
  }
}

export function createSlackBinding(
  agentId: string,
  agentName: string,
  existingHandles: readonly string[],
  channels: readonly string[] = [],
): SlackAgentBinding {
  const handle = generateUniqueSlackHandle(agentName, existingHandles);
  return {
    agentId,
    handle,
    slug: handle.slice(1 + HANDLE_PREFIX.length),
    enabled: true,
    channels,
    replyInThread: true,
    requirePingOneGate: true,
    mentionCount: 0,
  };
}

export function createDefaultSlackWorkspaceConfig(): SlackWorkspaceConfig {
  return {
    connected: false, // becomes true once an app token is installed
    workspaceName: 'Ping Identity',
    workspaceDomain: 'pingidentity.slack.com',
    teamId: 'T00000000',
    appName: 'Pong',
    transportMode: 'socket-mode', // the server binds to 127.0.0.1, so no public events URL
    eventsEndpointUrl: '',
    defaultChannels: ['#pong-demo'],
    enforcePingOneGateForSlack: true,
  };
}

export const SLACK_BOT_SCOPES = ['app_mentions:read', 'chat:write', 'channels:history', 'im:history'] as const;
export const SLACK_BOT_EVENTS = ['app_mention', 'message.channels', 'message.im'] as const;

export interface SlackAppManifest {
  readonly display_information: { readonly name: string; readonly description: string; readonly background_color: string };
  readonly features: { readonly bot_user: { readonly display_name: string; readonly always_online: boolean } };
  readonly oauth_config: { readonly scopes: { readonly bot: readonly string[] } };
  readonly settings: {
    readonly event_subscriptions: { readonly request_url?: string; readonly bot_events: readonly string[] };
    readonly org_deploy_enabled: boolean;
    readonly socket_mode_enabled: boolean;
    readonly token_rotation_enabled: boolean;
  };
}

export interface GeneratedSlackManifest {
  readonly manifest: SlackAppManifest;
  readonly yaml: string;
  readonly registeredHandles: readonly string[];
}

function toYaml(value: unknown, indent = 0): string {
  const pad = ' '.repeat(indent);
  if (Array.isArray(value)) {
    return value.map((item) => `${pad}- ${JSON.stringify(item)}`).join('\n');
  }
  return Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .map(([key, v]) => {
      if (Array.isArray(v) || (typeof v === 'object' && v !== null)) return `${pad}${key}:\n${toYaml(v, indent + 2)}`;
      return `${pad}${key}: ${JSON.stringify(v)}`; // JSON strings are valid YAML double-quoted scalars
    })
    .join('\n');
}

export function generateSlackAppManifest(
  workspace: SlackWorkspaceConfig,
  bindings: readonly SlackAgentBinding[],
): GeneratedSlackManifest {
  const socket = workspace.transportMode === 'socket-mode';
  const manifest: SlackAppManifest = {
    display_information: {
      name: workspace.appName,
      description: 'Agent cockpit for Ping teams. Mention @pong-<agent> to start a run.',
      background_color: '#1a1a1a',
    },
    features: { bot_user: { display_name: workspace.appName.toLowerCase(), always_online: true } },
    oauth_config: { scopes: { bot: [...SLACK_BOT_SCOPES] } },
    settings: {
      event_subscriptions: {
        ...(socket ? {} : { request_url: workspace.eventsEndpointUrl }),
        bot_events: [...SLACK_BOT_EVENTS],
      },
      org_deploy_enabled: false,
      socket_mode_enabled: socket,
      token_rotation_enabled: false,
    },
  };
  const registeredHandles = bindings.map((b) => `${b.handle}${b.enabled ? '' : ' (disabled)'}`);
  const header = [
    `# Slack app manifest for ${workspace.appName} (${workspace.workspaceDomain})`,
    '# Registered agent handles (routed by the Pong server, PingOne gate enforced):',
    ...(registeredHandles.length ? registeredHandles.map((h) => `#   ${h}`) : ['#   (none)']),
  ].join('\n');
  return { manifest, yaml: `${header}\n${toYaml(manifest)}\n`, registeredHandles };
}

const HANDLE_IN_TEXT = /@pong-[a-z0-9-]+[,:]?/i; // swallows a trailing comma or colon
const SLACK_USER_MENTION = /<@[A-Z0-9]+(?:\|[^>]*)?>/g;

/** Slack-style message timestamp ("seconds.microseconds"). */
const slackTs = (ms: number) => `${Math.floor(ms / 1000)}.${String((ms % 1000) * 1000).padStart(6, '0')}`;

export function parseAndRouteSlackMention(
  rawText: string,
  channel: string,
  senderName: string,
  senderSlackId: string,
  bindings: readonly SlackAgentBinding[],
  now: number,
): SlackMentionEvent {
  const withoutBotMention = rawText.replace(SLACK_USER_MENTION, ' ');
  const match = HANDLE_IN_TEXT.exec(withoutBotMention);
  const handle = match ? match[0].toLowerCase().replace(/[,:]$/, '').replace(/-+$/, '') : '';
  const text = (match ? withoutBotMention.replace(match[0], ' ') : withoutBotMention)
    .replace(/^[\s,:]+/, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  const binding = handle ? bindings.find((b) => b.handle === handle) : undefined;
  const status: SlackMentionEvent['status'] = !binding
    ? 'unmatched'
    : !binding.enabled || (binding.channels.length > 0 && !binding.channels.includes(channel))
      ? 'disabled'
      : 'routed';
  return {
    id: `slack-${globalThis.crypto.randomUUID()}`,
    handle,
    channel,
    senderName,
    senderSlackId,
    text,
    threadTs: slackTs(now),
    timestamp: new Date(now).toISOString(),
    ...(status === 'routed' && binding ? { routedSessionId: binding.agentId } : {}),
    status,
  };
}
