// Core domain types for Pong — a personal local multi-agent desktop workspace.

export type ProviderId = 'claude' | 'codex' | 'agy';

export type PermissionMode = 'ask' | 'acceptEdits' | 'plan' | 'auto' | 'bypass';

export type ThinkingEffort = 'off' | 'low' | 'medium' | 'high' | 'max';

export type AgentStatus = 'ready' | 'running' | 'needs-approval' | 'idle' | 'error';

export type LocalVoiceModelId =
  | 'melser/cohere-transcribe-2.0-nano-onnx'
  | 'Workmind/moonshine-streaming-small-ONNX'
  | 'onnx-community/moonshine-base-ONNX'
  | 'onnx-community/moonshine-tiny-ONNX'
  | 'onnx-community/whisper-tiny.en'
  | 'onnx-community/whisper-base.en';

export interface LocalVoiceModelSpec {
  readonly id: LocalVoiceModelId;
  readonly label: string;
  readonly family: 'cohere' | 'moonshine' | 'whisper';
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
  readonly bars: readonly number[];
  readonly energy: number;
  readonly peak: number;
  readonly sparks: readonly { readonly col: number; readonly intensity: number }[];
  readonly mode: 'idle' | 'listening' | 'thinking';
  readonly timestamp: number;
}

export interface HalftoneBackground {
  readonly index: number;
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

export interface ModelInfo {
  readonly id: string;
  readonly label: string;
  readonly contextWindow: number;
}

export interface ProviderInfo {
  readonly id: ProviderId;
  readonly label: string;
  readonly available: boolean;
  readonly binaryPath?: string;
  readonly version?: string;
  readonly supportsInteractiveApprovals: boolean;
  readonly models: readonly ModelInfo[];
}

export interface ProjectInfo {
  readonly id: string;
  readonly name: string;
  readonly path: string;
  readonly branch?: string;
  readonly isGitRepo: boolean;
  readonly addedAt?: string;
  readonly source?: string;
}

export interface McpServerInfo {
  readonly id: string;
  readonly name: string;
  readonly source: string;
  readonly transport: 'stdio' | 'http';
  readonly endpointOrCommand: string;
  readonly enabled: boolean;
  readonly commandAvailable?: boolean;
}

export interface ResumableCliSession {
  readonly provider: ProviderId;
  readonly cliSessionId: string;
  readonly cwd: string;
  readonly projectName: string;
  readonly title: string;
  readonly preview: string;
  readonly updatedAt: string;
}

export interface SessionMessage {
  readonly id: string;
  readonly role: 'user' | 'assistant' | 'system';
  readonly author: string;
  readonly text: string;
  readonly streaming?: boolean;
  readonly timestamp: string;
}

export interface ToolEventRecord {
  readonly id: string;
  readonly toolName: string;
  readonly summary: string;
  readonly status: 'running' | 'done' | 'error';
  readonly startedAt: string;
  readonly durationMs?: number;
}

export interface TokenUsage {
  readonly input: number;
  readonly cached: number;
  readonly output: number;
  readonly reasoning: number;
  readonly contextMax: number;
}

export interface AgentSession {
  readonly id: string;
  readonly projectId: string;
  readonly projectName: string;
  readonly name: string;
  readonly displayTitle?: string;
  readonly provider: ProviderId;
  readonly cliSessionId?: string;
  readonly externalPid?: number;
  readonly model: string;
  readonly thinkingEffort: ThinkingEffort;
  readonly permissionMode: PermissionMode;
  readonly cwd: string;
  readonly worktreePath?: string;
  readonly repoRoot?: string;
  readonly branch?: string;
  readonly backgroundIndex: number;
  readonly status: AgentStatus;
  readonly messages: readonly SessionMessage[];
  readonly toolEvents: readonly ToolEventRecord[];
  readonly tokenUsage: TokenUsage;
  readonly costUsd?: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface RiskFlag {
  readonly kind: string;
  readonly label: string;
}

export interface ApprovalCard {
  readonly id: string;
  readonly sessionId: string;
  readonly provider: ProviderId;
  readonly toolName: string;
  readonly summary: string;
  readonly command?: string;
  readonly paths?: readonly string[];
  readonly inputPreview?: string;
  readonly inputTruncated?: boolean;
  readonly allowSessionAllowed?: boolean;
  readonly risks: readonly RiskFlag[];
  readonly actionSha256: string;
  readonly cwd: string;
  readonly createdAt: string;
  readonly status: 'pending' | 'approved' | 'denied';
  readonly resolvedAt?: string;
  readonly responseNote?: string;
}

export interface AuditEntry {
  readonly id: string;
  readonly seq: number;
  readonly timestamp: string;
  readonly sessionId: string;
  readonly provider: ProviderId;
  readonly tool: string;
  readonly decision: string;
  readonly summary: string;
  readonly cwd: string;
  readonly actionSha256?: string;
  readonly note?: string;
  readonly prevHash: string;
  readonly entryHash: string;
}

export interface AuditVerification {
  readonly valid: boolean;
  readonly checkedCount: number;
  readonly verified?: boolean;
  readonly brokenAtSeq?: number;
  readonly reason?: string;
}

export interface GitDiffLine {
  readonly type: 'add' | 'del' | 'ctx';
  readonly ln: number;
  readonly text: string;
}

export interface GitDiffFile {
  readonly path: string;
  readonly additions: number;
  readonly deletions: number;
  readonly lines: readonly GitDiffLine[];
}

export interface GitDiffResult {
  readonly isGitRepo: boolean;
  readonly branch: string | null;
  readonly dirtyCount: number;
  readonly files: readonly GitDiffFile[];
}

export interface WorkspaceFileEntry {
  readonly path: string;
  readonly absPath: string;
  readonly size: number;
}

export interface ComposerAttachment {
  readonly id: string;
  readonly name: string;
  readonly path?: string;
  readonly sizeLabel: string;
}

export interface ComposerState {
  readonly draft: string;
  readonly attachments: readonly ComposerAttachment[];
  readonly voiceStatus: ComposerVoiceStatus;
  readonly liveTranscript: string;
  readonly voiceModelId: LocalVoiceModelId;
  readonly voiceModelStatus: VoiceModelInstallStatus;
  readonly voiceModelProgress: number;
  readonly voiceError?: string;
}

export interface PongProfile {
  readonly userName: string;
  readonly userEmail: string;
  readonly onboardingCompleted: boolean;
  readonly defaultProvider: ProviderId;
  readonly defaultModel: string;
  readonly defaultPermissionMode: PermissionMode;
  readonly providerPaths: Partial<Record<ProviderId, string>>;
}

export interface PongState {
  readonly version: number;
  readonly profile: PongProfile;
  readonly projects: readonly ProjectInfo[];
  readonly sessions: readonly AgentSession[];
  readonly approvals: readonly ApprovalCard[];
  readonly auditTrail: readonly AuditEntry[];
  readonly customMcpServers: readonly McpServerInfo[];
  readonly disabledMcpIds: readonly string[];
}

export interface PongDiscovery {
  readonly providers: readonly ProviderInfo[];
  readonly discoveredProjects: readonly ProjectInfo[];
  readonly discoveredMcpServers: readonly McpServerInfo[];
  readonly resumableSessions: readonly ResumableCliSession[];
  readonly hasNativePty: boolean;
  readonly homeDir: string;
}

export interface McpProbeResult {
  readonly status: 'ok' | 'warn' | 'err';
  readonly label: string;
  readonly detail: string;
}

export interface ThroughputPoint {
  readonly value: number;
  readonly marker?: 'hold' | 'blocked';
}

export type AnalyticsRangeId = 'today' | 'week' | 'month';

export interface RepoAnalyticsItem {
  readonly id: string;
  readonly name: string;
  readonly path: string;
  readonly branch: string;
  readonly isGitRepo: boolean;
  readonly dirtyCount: number | null;
  readonly stale?: boolean;
  readonly trusted?: boolean;
  readonly commitsWeek: number;
  readonly commitsMonth: number;
  readonly additionsWeek: number;
  readonly deletionsWeek: number;
  readonly lastCommitAt?: string;
  readonly lastCommitSubject?: string;
  readonly language: string;
  readonly languageColor: string;
  readonly dailyActivity: readonly number[];
  readonly activeAgents: number;
  readonly recentCommits?: readonly RecentCommitItem[];
}

export interface AnalyticsSeriesMeta {
  readonly key: string;
  readonly label: string;
  readonly color: string;
  readonly path: string;
}

export interface AnalyticsRangeBundle {
  readonly id: AnalyticsRangeId;
  readonly label: string;
  readonly caption: string;
  readonly commitsTotal: number;
  readonly commitsDelta: number | null;
  readonly commitSpark: readonly number[];
  readonly toolCount: number;
  readonly toolDelta: number | null;
  readonly toolSuccessRate: number;
  readonly toolSpark: readonly number[];
  readonly auditSpark: readonly number[];
  readonly totalTokens: number;
  readonly totalCostUsd: number;
  readonly labels: readonly string[];
  readonly seriesMeta: readonly AnalyticsSeriesMeta[];
  readonly series: Readonly<Record<string, readonly number[]>>;
  readonly lines: Readonly<Record<string, { readonly added: number; readonly removed: number }>>;
}

export interface RecentCommitItem {
  readonly hash: string;
  readonly subject: string;
  readonly author: string;
  readonly repoName: string;
  readonly repoPath: string;
  readonly timestamp: string;
  readonly additions: number;
  readonly deletions: number;
}

export interface PongAnalyticsPayload {
  readonly generatedAt: string;
  readonly repos: readonly RepoAnalyticsItem[];
  readonly ranges: Readonly<Record<AnalyticsRangeId, AnalyticsRangeBundle>>;
  readonly recentCommits: readonly RecentCommitItem[];
}

export interface RunningDeviceAgent {
  readonly pid: number;
  readonly provider: ProviderId;
  readonly cwd: string;
  readonly repoRoot?: string;
  readonly projectName: string;
  readonly branch?: string;
  readonly cliSessionId?: string;
  readonly title: string;
  readonly preview?: string;
  readonly alreadyFolded: boolean;
}

export interface DeviceDevServer {
  readonly pid: number;
  readonly command: string;
  readonly port: number;
  readonly url: string;
  readonly cwd?: string;
  readonly repoRoot?: string;
  readonly projectName?: string;
}

export interface DeviceDiscoveredRepo {
  readonly path: string;
  readonly name: string;
  readonly branch?: string;
  readonly isGitRepo: boolean;
  readonly source: 'live-agent' | 'dev-server' | 'cli-session' | 'local-scan';
  readonly liveAgentsCount: number;
  readonly livePorts: readonly number[];
  readonly alreadyFolded: boolean;
}

export interface DeviceScanSession {
  readonly provider: ProviderId;
  readonly cliSessionId: string;
  readonly cwd: string;
  readonly repoRoot?: string;
  readonly projectName: string;
  readonly branch?: string;
  readonly title: string;
  readonly preview: string;
  readonly updatedAt: string;
  readonly isLive: boolean;
  readonly livePid?: number;
  readonly alreadyFolded: boolean;
}

export interface DeviceScanPayload {
  readonly scannedAt: string;
  readonly runningAgents: readonly RunningDeviceAgent[];
  readonly recentSessions: readonly DeviceScanSession[];
  readonly repositories: readonly DeviceDiscoveredRepo[];
  readonly devServers: readonly DeviceDevServer[];
  readonly summary: {
    readonly liveAgents: number;
    readonly recentSessions: number;
    readonly repositories: number;
    readonly devServers: number;
    readonly providersAvailable: number;
    readonly mcpServers: number;
  };
}

export interface DeviceFoldSessionInput {
  readonly provider: ProviderId;
  readonly cwd: string;
  readonly repoRoot?: string;
  readonly cliSessionId?: string;
  readonly livePid?: number;
  readonly title?: string;
  readonly preview?: string;
}

export interface DeviceFoldRequest {
  readonly repoPaths?: readonly string[];
  readonly sessions?: readonly DeviceFoldSessionInput[];
}

export interface DeviceFoldResult {
  readonly foldedRepos: number;
  readonly foldedSessions: number;
  readonly skippedRepos: number;
  readonly skippedSessions: number;
  readonly firstSessionId: string | null;
  readonly foldedProjectPaths?: readonly string[];
}
