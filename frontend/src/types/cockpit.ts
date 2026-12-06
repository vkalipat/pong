// Shared domain types for Pong — an agent cockpit for Ping teams (SPEC-cockpit-draft2.md)

export interface HalftoneBackground {
  readonly index: number; // 1..80
  readonly id: string;
  readonly slug: string;
  readonly title: string;
  readonly landmark: string;
  readonly description: string;
  readonly src: string;
  readonly sourceDownloadUrl: string;
  readonly skyHex: string;
  readonly horizonHex: string;
  readonly accentHex: string;
  readonly isDarkSky: boolean;
}

export type CockpitView = 'needs-you' | 'crews' | 'trail';

export type CrewTemplateId =
  | 'demo-tenant-builder'
  | 'case-reader'
  | 'help-desk'
  | 'ci-medic'
  | 'page-prep'
  | 'release-notes-docs'
  | 'migration-triage'
  | 'custom';

export type ClaudeModelId =
  | 'claude-opus-5-5'
  | 'claude-fable-5-2'
  | 'claude-sonnet-5-5'
  | 'claude-haiku-5-5';

export type ThinkingEffort = 'off' | 'low' | 'medium' | 'high' | 'max';

export type AgentHarnessMode =
  | 'captain'
  | 'worker'
  | 'gate-enforced'
  | 'read-only';

export type AnthropicRouteKind = 'anthropic-org' | 'bedrock' | 'vertex';

export interface ClaudeModelSpec {
  readonly id: ClaudeModelId;
  readonly label: string;
  readonly shortLabel: string;
  readonly description: string;
  readonly contextWindowTokens: number;
  readonly supportsThinking: boolean;
  readonly defaultThinking: ThinkingEffort;
  readonly speedTier: 'fast' | 'balanced' | 'deep';
}

export interface ImportedMcpServer {
  readonly id: string;
  readonly name: string;
  readonly transport: 'stdio' | 'http';
  readonly endpointOrCommand: string;
  readonly enabled: boolean;
  readonly gatedByPingOne: boolean;
  readonly source: 'org-policy' | 'claude-json' | 'project-mcp-json';
}

export interface ImportedClaudeSetup {
  readonly claudeMdPath?: string;
  readonly claudeMdSummary?: string;
  readonly preToolUseGateHook: boolean;
  readonly hookOnFailure: 'block' | 'allow';
  readonly settingSourcesPolicy: 'isolated-empty' | 'org-allowlist';
  readonly scrubbedWorkerEnv: boolean;
  readonly mcpServers: readonly ImportedMcpServer[];
  readonly skillsDetected: readonly string[];
}

export interface AnthropicOrgConfig {
  readonly connected: boolean;
  readonly orgId: string;
  readonly orgName: string;
  readonly workspaceId: string;
  readonly workspaceName: string;
  readonly route: AnthropicRouteKind;
  readonly bedrockRegion?: string;
  readonly bedrockRoleArn?: string;
  readonly vertexProjectId?: string;
  readonly vertexRegion?: string;
  readonly pingOneSsoEnabled: boolean;
  readonly pingOneHomeEnv: string;
  readonly pingOneSandboxEnv: string;
  readonly userEmail: string;
  readonly userDisplayName: string;
  readonly defaultModel: ClaudeModelId;
  readonly importedSetup: ImportedClaudeSetup;
}

export interface SlackWorkspaceConfig {
  readonly connected: boolean;
  readonly workspaceName: string;
  readonly workspaceDomain: string;
  readonly teamId: string;
  readonly appName: string;
  readonly transportMode: 'socket-mode' | 'events-api';
  readonly eventsEndpointUrl: string;
  readonly defaultChannels: readonly string[];
  readonly enforcePingOneGateForSlack: true;
}

export interface SlackAgentBinding {
  readonly agentId: string;
  readonly handle: string; // Always starts with "@pong-"
  readonly slug: string;
  readonly enabled: boolean;
  readonly channels: readonly string[];
  readonly replyInThread: boolean;
  readonly requirePingOneGate: true;
  readonly mentionCount: number;
  readonly lastMentionAt?: string;
}

export interface SlackMentionEvent {
  readonly id: string;
  readonly handle: string;
  readonly channel: string;
  readonly senderName: string;
  readonly senderSlackId: string;
  readonly text: string;
  readonly threadTs: string;
  readonly timestamp: string;
  readonly routedSessionId?: string;
  readonly status: 'routed' | 'unmatched' | 'disabled';
}

export type LocalVoiceModelId =
  | 'Workmind/moonshine-streaming-small-ONNX'
  | 'onnx-community/moonshine-base-ONNX'
  | 'onnx-community/moonshine-tiny-ONNX'
  | 'onnx-community/whisper-tiny.en'
  | 'onnx-community/whisper-base.en';

export interface LocalVoiceModelSpec {
  readonly id: LocalVoiceModelId;
  readonly label: string;
  readonly family: 'moonshine' | 'whisper';
  readonly approxSizeMb: number;
  readonly sampleRate: 16000;
  readonly localBasePath: string;
  readonly description: string;
  readonly license: string;
}

export type VoiceModelInstallStatus =
  | 'not-installed'
  | 'downloading'
  | 'loading'
  | 'ready'
  | 'error';

export type ComposerVoiceStatus =
  | 'idle'
  | 'listening'
  | 'transcribing'
  | 'thinking'
  | 'error';

export interface VoiceVisualizerFrame {
  readonly bars: readonly number[]; // normalized 0..1 values per dot-matrix column
  readonly energy: number; // 0..1 RMS energy
  readonly peak: number; // 0..1 peak value
  readonly sparks: readonly { readonly col: number; readonly intensity: number }[];
  readonly mode: 'idle' | 'listening' | 'thinking';
  readonly timestamp: number;
}

export interface AskCardOption {
  readonly id: string;
  readonly label: string;
  readonly description?: string;
  readonly destructive?: boolean;
}

export interface AskCard {
  readonly id: string;
  readonly kind: 'ask';
  readonly sessionId: string;
  readonly crewId: string;
  readonly crewName: string;
  readonly title: string;
  readonly prompt: string;
  readonly options: readonly AskCardOption[];
  readonly status: 'pending' | 'answered';
  readonly selectedOptionId?: string;
  readonly responseNote?: string;
  readonly answeredAt?: string;
  readonly createdAt: string;
}

export type DangerFlagKind =
  | 'weaker-sign-on-rule'
  | 'new-worker-application'
  | 'role-assignment'
  | 'secret'
  | 'webhook'
  | 'identity-provider';

export interface PlannedChange {
  readonly id: string;
  readonly resource: string;
  readonly resourceType: string;
  readonly action: 'create' | 'update' | 'delete';
  readonly summary: string;
  readonly dangerFlag?: DangerFlagKind;
  readonly dangerLabel?: string;
}

export interface StepUpCard {
  readonly id: string;
  readonly kind: 'step-up';
  readonly sessionId: string;
  readonly crewId: string;
  readonly crewName: string;
  readonly ownerEmail: string;
  readonly environment: string;
  readonly planSha256: string;
  readonly bindingCode: string; // 1..8 chars per PingOne CIBA limit
  readonly changes: readonly PlannedChange[];
  readonly dangerFlags: readonly DangerFlagKind[];
  readonly agentProseNote?: string; // Untrusted agent prose kept visibly separate from Gate truth
  readonly status: 'pending' | 'approved' | 'denied' | 'expired' | 'applied';
  readonly createdAt: string;
  readonly expiresAt: string; // At most 300s after createdAt
  readonly cibaRequestId: string;
  readonly pingOneTokenFingerprint?: string;
  readonly usedAt?: string;
  readonly readbackSummary?: string;
  readonly excludedChangeIds?: readonly string[];
  readonly operatorNote?: string;
}

export type DecisionCard = AskCard | StepUpCard;

export type GateDecision =
  | 'allowed-read'
  | 'ask-card'
  | 'step-up-held'
  | 'step-up-approved'
  | 'step-up-denied'
  | 'denied-out-of-scope'
  | 'denied-replay'
  | 'denied-hash-mismatch'
  | 'denied-expired'
  | 'blocked-hook-error';

export interface GateToolRequest {
  readonly sessionId: string;
  readonly crewId: string;
  readonly crewName: string;
  readonly ownerEmail: string;
  readonly tool: string;
  readonly kind: 'read' | 'ask' | 'tenant-write' | 'shell' | 'web' | 'credential-read' | 'card-answer';
  readonly environment?: string;
  readonly allowedEnvironment: string;
  readonly allowedTools: readonly string[];
  readonly summary: string;
  readonly changes?: readonly PlannedChange[];
  readonly agentProseNote?: string;
  readonly hookThrows?: boolean;
}

export interface BypassTestResult {
  readonly id: string;
  readonly label: string;
  readonly attempt: string;
  readonly decision: GateDecision;
  readonly refused: boolean;
  readonly detail: string;
}

export interface TrailEntry {
  readonly seq: number;
  readonly id: string;
  readonly timestamp: string;
  readonly crewId: string;
  readonly crewName: string;
  readonly owner: string;
  readonly tool: string;
  readonly summary: string;
  readonly planSha256?: string;
  readonly decision: GateDecision;
  readonly cibaRequestId?: string;
  readonly pingOneTokenFingerprint?: string;
  readonly readbackSummary?: string;
  readonly prevHash: string;
  readonly entryHash: string;
}

export interface TrailVerificationResult {
  readonly valid: boolean;
  readonly checkedCount: number;
  readonly brokenAtSeq?: number;
  readonly reason?: string;
}

export interface ComposerAttachment {
  readonly id: string;
  readonly name: string;
  readonly kind: 'har' | 'terraform-spec' | 'forgerock-export' | 'file' | 'mcp-resource';
  readonly sizeLabel: string;
}

export interface SessionMessage {
  readonly id: string;
  readonly role: 'user' | 'assistant' | 'gate' | 'slack';
  readonly author: string;
  readonly text: string;
  readonly cleanText?: string; // text with yoji:ask comment markers stripped for display
  readonly timestamp: string;
  readonly parsedAskCardIds?: readonly string[];
  readonly stepUpCardId?: string;
  readonly slackMeta?: {
    readonly channel: string;
    readonly senderName: string;
    readonly handle: string;
  };
}

export interface AgentSession {
  readonly id: string;
  readonly name: string;
  readonly displayTitle?: string;
  readonly role: 'captain' | 'worker';
  readonly crewId: string;
  readonly crewName: string;
  readonly crewTemplate: CrewTemplateId;
  readonly status: 'idle' | 'running' | 'waiting-human' | 'waiting-step-up' | 'done' | 'blocked';
  readonly environment: string;
  readonly backgroundIndex: number; // 1..80 unique halftone background index
  readonly slackHandle: string; // unique @pong-... handle
  readonly model: ClaudeModelId;
  readonly thinkingEffort: ThinkingEffort;
  readonly harnessMode: AgentHarnessMode;
  readonly enabledMcpServers: readonly string[];
  readonly allowedTools: readonly string[];
  readonly parentSessionId?: string;
  readonly messages: readonly SessionMessage[];
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly tokenUsage: {
    readonly input: number;
    readonly output: number;
    readonly contextMax: number;
  };
}

export interface ComposerState {
  readonly draft: string;
  readonly voiceStatus: ComposerVoiceStatus;
  readonly liveTranscript: string;
  readonly voiceModelId: LocalVoiceModelId;
  readonly voiceModelStatus: VoiceModelInstallStatus;
  readonly voiceModelProgress: number; // 0..100
  readonly voiceError?: string;
  readonly attachments: readonly ComposerAttachment[];
}
