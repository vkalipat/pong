// Typed HTTP + SSE client talking to the local pongd loopback daemon (both in Pong.app and localhost).
import type {
  AgentSession,
  ApprovalCard,
  AuditEntry,
  AuditVerification,
  DeviceFoldRequest,
  DeviceFoldResult,
  DeviceScanPayload,
  GitDiffResult,
  McpProbeResult,
  McpServerInfo,
  PermissionMode,
  PongAnalyticsPayload,
  PongDiscovery,
  PongProfile,
  PongState,
  ProjectInfo,
  ProviderId,
  ResumableCliSession,
  ThinkingEffort,
  WorkspaceFileEntry,
} from '../types/pong';

interface DaemonBridge {
  readonly url: string;
  readonly token: string;
}

declare global {
  interface Window {
    pongDesktop?: {
      readonly isDesktop: boolean;
      readonly isMacApp: boolean;
      readonly platform: string;
      readonly daemonUrl?: string;
      readonly daemonToken?: string;
      readonly triggerHaptic?: (pattern: 'generic' | 'alignment' | 'levelChange') => void;
    };
    __PONG_DEV_DAEMON__?: DaemonBridge;
  }
}

export class DaemonHttpError extends Error {
  readonly status: number;
  readonly code?: string;
  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = 'DaemonHttpError';
    this.status = status;
    this.code = code;
  }
}

export interface BootstrapPayload {
  readonly state: PongState;
  readonly discovery: PongDiscovery;
  readonly auditVerification: AuditVerification;
  readonly runningSessionIds: readonly string[];
  readonly corruptBackupPath?: string;
}

export type DaemonEvent =
  | { readonly type: 'state_sync' }
  | { readonly type: 'session_id'; readonly sessionId: string; readonly cliSessionId: string }
  | { readonly type: 'delta'; readonly sessionId: string; readonly text: string }
  | { readonly type: 'reasoning'; readonly sessionId: string; readonly text: string }
  | { readonly type: 'tool_start'; readonly sessionId: string; readonly toolId: string; readonly toolName: string; readonly summary: string }
  | { readonly type: 'tool_end'; readonly sessionId: string; readonly toolId: string; readonly ok: boolean; readonly durationMs: number }
  | { readonly type: 'approval_request'; readonly sessionId: string; readonly approval: ApprovalCard }
  | { readonly type: 'approval_resolved'; readonly sessionId: string; readonly approvalId: string; readonly reason: string }
  | {
      readonly type: 'usage';
      readonly sessionId: string;
      readonly usage: {
        inputTokens?: number;
        cachedInputTokens?: number;
        outputTokens?: number;
        reasoningTokens?: number;
        contextWindow?: number;
        costUsd?: number;
        isTotalSnapshot?: boolean;
        contextOnly?: boolean;
        compacted?: boolean;
      };
    }
  | { readonly type: 'error'; readonly sessionId: string; readonly message: string }
  | { readonly type: 'turn_done'; readonly sessionId: string; readonly cancelled?: boolean; readonly compacted?: boolean }
  | { readonly type: 'terminal_data'; readonly terminalId: string; readonly data: string }
  | { readonly type: 'terminal_exit'; readonly terminalId: string; readonly code: number };

export function resolveDaemonBridge(): DaemonBridge | null {
  if (typeof window === 'undefined') return null;
  if (window.pongDesktop?.daemonUrl && window.pongDesktop?.daemonToken) {
    return { url: window.pongDesktop.daemonUrl, token: window.pongDesktop.daemonToken };
  }
  if (window.__PONG_DEV_DAEMON__?.url && window.__PONG_DEV_DAEMON__?.token) {
    return window.__PONG_DEV_DAEMON__;
  }
  return null;
}

export interface CreateSessionInput {
  readonly cwd: string;
  readonly name?: string;
  readonly displayTitle?: string;
  readonly provider?: ProviderId;
  readonly model?: string;
  readonly thinkingEffort?: ThinkingEffort;
  readonly permissionMode?: PermissionMode;
  readonly isolateWorktree?: boolean;
  readonly branchName?: string;
  readonly backgroundIndex?: number;
  readonly cliSessionId?: string;
  readonly initialPreview?: string;
}

export interface SubscribeCallbacks {
  readonly onOpen?: (isReconnect: boolean) => void;
  readonly onError?: (closed: boolean) => void;
}

export class DaemonClient {
  private readonly url: string;
  private readonly token: string;
  private readonly clientId: string;

  constructor(bridge: DaemonBridge) {
    this.url = bridge.url.replace(/\/+$/, '');
    this.token = bridge.token;
    this.clientId = `ui-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  }

  getOrigin(): string {
    try {
      return new URL(this.url).origin;
    } catch {
      return this.url;
    }
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await fetch(`${this.url}${path}`, {
      method,
      headers: {
        'x-pong-token': this.token,
        'x-pong-client-id': this.clientId,
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const rec = data as { error?: string; code?: string };
      throw new DaemonHttpError(rec.error || `Request failed (${res.status})`, res.status, rec.code);
    }
    return data as T;
  }

  subscribe(onEvent: (ev: DaemonEvent) => void, callbacks?: SubscribeCallbacks): () => void {
    const es = new EventSource(
      `${this.url}/api/events?token=${encodeURIComponent(this.token)}&clientId=${encodeURIComponent(this.clientId)}`,
    );
    let openedOnce = false;
    es.onopen = () => {
      const isReconnect = openedOnce;
      openedOnce = true;
      callbacks?.onOpen?.(isReconnect);
    };
    es.onerror = () => {
      callbacks?.onError?.(es.readyState === EventSource.CLOSED);
    };
    es.onmessage = (ev) => {
      try {
        onEvent(JSON.parse(ev.data) as DaemonEvent);
      } catch {
        // Ignore malformed frame
      }
    };
    return () => es.close();
  }

  bootstrap(): Promise<BootstrapPayload> {
    return this.request('GET', '/api/bootstrap');
  }

  discover(): Promise<{ discovery: PongDiscovery }> {
    return this.request('POST', '/api/discover');
  }

  listCliSessions(): Promise<{ sessions: readonly ResumableCliSession[] }> {
    return this.request('GET', '/api/cli-sessions');
  }

  updateProfile(patch: Partial<PongProfile>): Promise<{ profile: PongProfile; discovery: PongDiscovery }> {
    return this.request('PATCH', '/api/profile', patch);
  }

  pickProjectFolder(): Promise<{ project?: ProjectInfo; cancelled?: boolean }> {
    return this.request('POST', '/api/projects/pick');
  }

  addProject(projectPath: string, name?: string): Promise<{ project: ProjectInfo }> {
    return this.request('POST', '/api/projects', { path: projectPath, name });
  }

  removeProject(id: string): Promise<{ removed: string }> {
    return this.request('DELETE', `/api/projects/${encodeURIComponent(id)}`);
  }

  createSession(input: CreateSessionInput): Promise<{ session: AgentSession; project?: ProjectInfo; existing?: boolean }> {
    return this.request('POST', '/api/sessions', input);
  }

  updateSession(
    id: string,
    patch: Partial<Pick<AgentSession, 'displayTitle' | 'name' | 'model' | 'thinkingEffort' | 'permissionMode' | 'backgroundIndex'>>,
  ): Promise<{ session: AgentSession }> {
    return this.request('PATCH', `/api/sessions/${encodeURIComponent(id)}`, patch);
  }

  deleteSession(id: string, opts?: { force?: boolean }): Promise<{ deleted: string }> {
    const suffix = opts?.force ? '?force=true' : '';
    return this.request('DELETE', `/api/sessions/${encodeURIComponent(id)}${suffix}`);
  }

  sendPrompt(sessionId: string, text: string): Promise<{ started: boolean }> {
    return this.request('POST', `/api/sessions/${encodeURIComponent(sessionId)}/prompt`, { text });
  }

  cancelSession(sessionId: string): Promise<{ cancelled: boolean }> {
    return this.request('POST', `/api/sessions/${encodeURIComponent(sessionId)}/cancel`);
  }

  compactSession(sessionId: string): Promise<{ compacting: boolean }> {
    return this.request('POST', `/api/sessions/${encodeURIComponent(sessionId)}/compact`);
  }

  getDiff(sessionId: string): Promise<GitDiffResult> {
    return this.request('GET', `/api/sessions/${encodeURIComponent(sessionId)}/diff`);
  }

  listFiles(sessionId: string, query = ''): Promise<{ files: readonly WorkspaceFileEntry[] }> {
    return this.request('GET', `/api/sessions/${encodeURIComponent(sessionId)}/files?q=${encodeURIComponent(query)}`);
  }

  respondApproval(
    approvalId: string,
    decision: 'allow' | 'allow-session' | 'deny',
    note?: string,
  ): Promise<{ approval: ApprovalCard; delivered: boolean }> {
    return this.request('POST', `/api/approvals/${encodeURIComponent(approvalId)}/respond`, { decision, note });
  }

  testMcp(server: Pick<McpServerInfo, 'transport' | 'endpointOrCommand'>): Promise<McpProbeResult> {
    return this.request('POST', '/api/mcp/test', { server });
  }

  addMcp(input: { name: string; transport: 'stdio' | 'http'; endpointOrCommand: string }): Promise<{ server: McpServerInfo }> {
    return this.request('POST', '/api/mcp', input);
  }

  toggleMcp(id: string, enabled: boolean): Promise<{ ok: boolean }> {
    return this.request('POST', '/api/mcp/toggle', { id, enabled });
  }

  removeMcp(id: string): Promise<{ removed: string }> {
    return this.request('DELETE', `/api/mcp/${encodeURIComponent(id)}`);
  }

  openTerminal(cwd: string, cols = 100, rows = 28): Promise<{ id: string; pid: number; cwd: string; interactive: boolean }> {
    return this.request('POST', '/api/terminal/open', { cwd, cols, rows });
  }

  writeTerminal(terminalId: string, data: string): Promise<{ ok: boolean }> {
    return this.request('POST', `/api/terminal/${encodeURIComponent(terminalId)}/write`, { data });
  }

  resizeTerminal(terminalId: string, cols: number, rows: number): Promise<{ ok: boolean }> {
    return this.request('POST', `/api/terminal/${encodeURIComponent(terminalId)}/resize`, { cols, rows });
  }

  closeTerminal(terminalId: string): Promise<{ ok: boolean }> {
    return this.request('DELETE', `/api/terminal/${encodeURIComponent(terminalId)}`);
  }

  verifyAudit(): Promise<AuditVerification & { readonly auditTrail?: readonly AuditEntry[] }> {
    return this.request('GET', '/api/audit/verify');
  }

  getAnalytics(refresh = false): Promise<PongAnalyticsPayload> {
    return this.request('GET', `/api/analytics${refresh ? '?refresh=true' : ''}`);
  }

  scanDevice(): Promise<DeviceScanPayload> {
    return this.request('GET', '/api/device/scan');
  }

  foldDevice(input: DeviceFoldRequest): Promise<DeviceFoldResult> {
    return this.request('POST', '/api/device/fold', input);
  }
}
