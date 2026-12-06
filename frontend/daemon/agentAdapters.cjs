// Real multi-CLI agent runtime supervisor supporting Claude Code, Codex (app-server JSON-RPC),
// and Antigravity (agy stream-json), with true mid-turn tool approvals, streaming text deltas,
// real token usage, session resumption, context compaction, and process-group cancellation.
const { spawn } = require('node:child_process');
const { EventEmitter } = require('node:events');
const path = require('node:path');
const { resolveBinary, resolveUserPath } = require('./pathResolver.cjs');
const { classifyToolAction } = require('./riskClassifier.cjs');

const APPROVAL_TIMEOUT_MS = 10 * 60 * 1000;
const RPC_TIMEOUT_MS = 20 * 1000;

function killProcessGroup(child, graceMs = 1500) {
  if (!child || !child.pid) return;
  try {
    process.kill(-child.pid, 'SIGTERM');
  } catch {
    try { child.kill('SIGTERM'); } catch {}
  }
  const pid = child.pid;
  const timer = setTimeout(() => {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      try { child.kill('SIGKILL'); } catch {}
    }
  }, graceMs);
  timer.unref?.();
}

function summarizeToolInput(toolName, input) {
  if (!input) return toolName;
  if (typeof input === 'string') return `${toolName}: ${input.slice(0, 120)}`;
  if (typeof input.command === 'string') return input.command.slice(0, 140);
  if (Array.isArray(input.command)) return input.command.join(' ').slice(0, 140);
  if (typeof input.file_path === 'string') return `${toolName} ${path.basename(input.file_path)}`;
  if (typeof input.filePath === 'string') return `${toolName} ${path.basename(input.filePath)}`;
  if (typeof input.Path === 'string') return `${toolName} ${path.basename(input.Path)}`;
  if (typeof input.path === 'string') return `${toolName} ${input.path}`;
  if (typeof input.pattern === 'string') return `${toolName} ${input.pattern}`;
  if (typeof input.query === 'string') return `${toolName} ${input.query}`;
  return toolName;
}

function mapClaudeEffort(effort) {
  if (effort === 'off') return undefined;
  if (effort === 'low' || effort === 'medium' || effort === 'high' || effort === 'max') return effort;
  return 'medium';
}

function mapClaudePermissionMode(mode) {
  switch (mode) {
    case 'plan': return 'plan';
    case 'auto': return 'auto';
    case 'bypass': return 'bypassPermissions';
    case 'acceptEdits': return 'acceptEdits';
    case 'ask':
    default:
      return 'manual';
  }
}

function mapCodexApprovalPolicy(mode) {
  switch (mode) {
    case 'auto':
    case 'bypass':
      return 'never';
    case 'acceptEdits':
    case 'plan':
      return 'on-request';
    case 'ask':
    default:
      return 'untrusted';
  }
}

function mapCodexSandbox(mode) {
  if (mode === 'plan') return 'read-only';
  if (mode === 'bypass') return 'danger-full-access';
  return 'workspace-write';
}

function mapAgyMode(mode) {
  if (mode === 'ask') {
    throw new Error('Antigravity CLI does not support interactive "Ask every tool" approvals. Choose Plan, Accept edits, Auto, or Full access.');
  }
  if (mode === 'plan') return 'plan';
  if (mode === 'auto' || mode === 'bypass') return 'auto';
  return 'accept-edits';
}

function safeWriteLine(stream, payload) {
  if (!stream || stream.destroyed || stream.writableEnded) return false;
  try {
    stream.write(`${JSON.stringify(payload)}\n`);
    return true;
  } catch {
    return false;
  }
}

class AgentProcessManager extends EventEmitter {
  constructor() {
    super();
    /** @type {Map<string, { runId: number, child: import('node:child_process').ChildProcess, provider: string, cancel: () => void, closedPromise: Promise<void> }>} */
    this.activeRuns = new Map();
    /** @type {Map<string, { sessionId: string, runId: number, upstreamId?: string | number, timer: NodeJS.Timeout, resolve: (decision: string, note?: string) => void }>} */
    this.pendingApprovals = new Map();
    /** @type {Map<string, Set<string>>} Session-scoped safe-tool allowances for Claude */
    this.sessionAllowedTools = new Map();
    this.runSeq = 0;
  }

  isRunning(sessionId) {
    return this.activeRuns.has(sessionId);
  }

  getActivePids() {
    const pids = new Set();
    for (const run of this.activeRuns.values()) {
      if (run?.child?.pid) pids.add(run.child.pid);
    }
    return pids;
  }

  clearSessionAllowances(sessionId) {
    this.sessionAllowedTools.delete(sessionId);
  }

  /** Starts a real CLI turn for `session` and streams structured events. */
  startTurn({ session, prompt, providerPaths = {} }) {
    if (this.activeRuns.has(session.id)) {
      throw new Error('Agent is already running a turn.');
    }
    const provider = session.provider || 'claude';
    if (provider === 'codex') {
      return this.runCodexTurn({ session, prompt, binaryOverride: providerPaths.codex });
    }
    if (provider === 'agy') {
      return this.runAgyTurn({ session, prompt, binaryOverride: providerPaths.agy });
    }
    return this.runClaudeTurn({ session, prompt, binaryOverride: providerPaths.claude });
  }

  /** Runs provider-native context compaction where supported (Claude `/compact`, Codex `thread/compact/start`). */
  startCompact({ session, providerPaths = {} }) {
    if (this.activeRuns.has(session.id)) {
      throw new Error('Wait for the current turn to finish before compacting.');
    }
    const provider = session.provider || 'claude';
    if (provider === 'claude') {
      return this.runClaudeTurn({ session, prompt: '/compact', binaryOverride: providerPaths.claude, isCompact: true });
    }
    if (provider === 'codex') {
      if (!session.cliSessionId) {
        throw new Error('Send at least one prompt before compacting a Codex thread.');
      }
      return this.runCodexCompact({ session, binaryOverride: providerPaths.codex });
    }
    throw new Error('Antigravity CLI does not expose a native context compaction command.');
  }

  /** Responds to a live mid-turn tool approval request (`allow`, `allow-session`, `deny`). */
  respondToApproval(approvalId, decision, note) {
    const entry = this.pendingApprovals.get(approvalId);
    if (!entry) return false;
    clearTimeout(entry.timer);
    this.pendingApprovals.delete(approvalId);
    entry.resolve(decision, note);
    return true;
  }

  expireSessionApprovals(sessionId, runId, reason) {
    for (const [aid, pending] of [...this.pendingApprovals.entries()]) {
      if (pending.sessionId === sessionId && (runId === undefined || pending.runId === runId)) {
        clearTimeout(pending.timer);
        this.pendingApprovals.delete(aid);
        this.emit('event', { type: 'approval_resolved', sessionId, approvalId: aid, reason });
      }
    }
  }

  expireApprovalByUpstream(sessionId, runId, upstreamId, reason = 'withdrawn') {
    for (const [aid, pending] of [...this.pendingApprovals.entries()]) {
      if (pending.sessionId === sessionId && pending.runId === runId && String(pending.upstreamId) === String(upstreamId)) {
        clearTimeout(pending.timer);
        this.pendingApprovals.delete(aid);
        this.emit('event', { type: 'approval_resolved', sessionId, approvalId: aid, reason });
        return true;
      }
    }
    return false;
  }

  cancelSession(sessionId) {
    const run = this.activeRuns.get(sessionId);
    if (!run) return false;
    this.expireSessionApprovals(sessionId, run.runId, 'cancelled');
    run.cancel();
    return true;
  }

  shutdownAll() {
    for (const sessionId of [...this.activeRuns.keys()]) {
      this.cancelSession(sessionId);
    }
  }

  async shutdownAllAsync(timeoutMs = 1800) {
    const waitList = [...this.activeRuns.values()].map((r) => r.closedPromise);
    this.shutdownAll();
    if (waitList.length === 0) return;
    await Promise.race([
      Promise.allSettled(waitList),
      new Promise((resolve) => setTimeout(resolve, timeoutMs)),
    ]);
  }

  registerPendingApproval(approvalId, sessionId, runId, upstreamId, resolveFn) {
    const timer = setTimeout(() => {
      if (!this.pendingApprovals.has(approvalId)) return;
      this.pendingApprovals.delete(approvalId);
      resolveFn('deny', 'Approval request timed out.');
      this.emit('event', { type: 'approval_resolved', sessionId, approvalId, reason: 'timeout' });
    }, APPROVAL_TIMEOUT_MS);
    timer.unref?.();
    this.pendingApprovals.set(approvalId, { sessionId, runId, upstreamId, timer, resolve: resolveFn });
  }

  // ---------------------------------------------------------------------------
  // 1. Claude Code Adapter (bidirectional stream-json + control_request approvals)
  // ---------------------------------------------------------------------------
  runClaudeTurn({ session, prompt, binaryOverride, isCompact = false }) {
    const bin = resolveBinary('claude', binaryOverride);
    if (!bin) {
      throw new Error('Claude Code CLI (`claude`) was not found on PATH.');
    }

    const permMode = mapClaudePermissionMode(session.permissionMode);
    const args = [
      '-p',
      '--input-format', 'stream-json',
      '--output-format', 'stream-json',
      '--verbose',
      '--include-partial-messages',
      '--permission-mode', permMode,
    ];
    if (permMode !== 'bypassPermissions' && permMode !== 'auto') {
      args.push('--permission-prompt-tool', 'stdio');
    }
    if (session.model) args.push('--model', session.model);
    const effort = mapClaudeEffort(session.thinkingEffort);
    if (effort) args.push('--effort', effort);
    if (session.cliSessionId) args.push('--resume', session.cliSessionId);

    const env = { ...process.env, PATH: resolveUserPath() };
    const child = spawn(bin, args, {
      cwd: session.cwd,
      env,
      detached: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdin.on('error', () => {
      // Ignore EPIPE when child exits before stdin write finishes
    });

    const runId = ++this.runSeq;
    const toolStartTimes = new Map();
    let allowSet = this.sessionAllowedTools.get(session.id);
    if (!allowSet) {
      allowSet = new Set();
      this.sessionAllowedTools.set(session.id, allowSet);
    }

    let buffer = '';
    let stderrBuf = '';
    let streamedText = false;
    let emittedAssistantText = false;
    let finished = false;
    let killed = false;
    let postResultKillTimer = null;
    let resolveClosed;
    const closedPromise = new Promise((r) => { resolveClosed = r; });

    const isCurrentRun = () => !finished && this.activeRuns.get(session.id)?.runId === runId;

    const finish = (errMsg) => {
      if (finished) return;
      finished = true;
      if (this.activeRuns.get(session.id)?.runId === runId) {
        this.activeRuns.delete(session.id);
      }
      this.expireSessionApprovals(session.id, runId, killed ? 'cancelled' : 'finished');
      if (errMsg && !killed) {
        this.emit('event', { type: 'error', sessionId: session.id, message: errMsg });
      }
      this.emit('event', { type: 'turn_done', sessionId: session.id, cancelled: killed, compacted: isCompact && !errMsg && !killed });
    };

    const schedulePostResultExit = () => {
      try { child.stdin?.end(); } catch {}
      if (!postResultKillTimer) {
        postResultKillTimer = setTimeout(() => {
          killProcessGroup(child, 800);
        }, 1500);
        postResultKillTimer.unref?.();
      }
    };

    const handleLine = (line) => {
      if (!isCurrentRun()) return;
      const trimmed = line.trim();
      if (!trimmed) return;
      let msg;
      try { msg = JSON.parse(trimmed); } catch { return; }

      if (typeof msg.session_id === 'string' && msg.session_id) {
        this.emit('event', { type: 'session_id', sessionId: session.id, cliSessionId: msg.session_id });
      }

      if (msg.type === 'control_cancel_request' && msg.request_id) {
        this.expireApprovalByUpstream(session.id, runId, msg.request_id, 'withdrawn');
        return;
      }

      // Live streaming partial events
      if (msg.type === 'stream_event' && msg.event) {
        const ev = msg.event;
        if (ev.type === 'content_block_delta' && ev.delta) {
          if (ev.delta.type === 'text_delta' && typeof ev.delta.text === 'string') {
            streamedText = true;
            this.emit('event', { type: 'delta', sessionId: session.id, text: ev.delta.text });
          } else if (ev.delta.type === 'thinking_delta' && typeof ev.delta.thinking === 'string') {
            this.emit('event', { type: 'reasoning', sessionId: session.id, text: ev.delta.thinking });
          }
        } else if (ev.type === 'content_block_start' && ev.content_block?.type === 'tool_use') {
          const id = ev.content_block.id || `tool-${Date.now()}`;
          const name = ev.content_block.name || 'tool';
          if (!toolStartTimes.has(id)) toolStartTimes.set(id, Date.now());
          this.emit('event', { type: 'tool_start', sessionId: session.id, toolId: id, toolName: name, summary: name });
        }
        return;
      }

      // Full assistant turn frame (catches tool_use inputs and non-streamed text)
      if (msg.type === 'assistant' && msg.message) {
        const blocks = Array.isArray(msg.message.content) ? msg.message.content : [];
        for (const block of blocks) {
          if (block.type === 'text' && typeof block.text === 'string' && !streamedText && !emittedAssistantText) {
            emittedAssistantText = true;
            streamedText = true;
            this.emit('event', { type: 'delta', sessionId: session.id, text: block.text });
          } else if (block.type === 'tool_use') {
            const id = block.id || `tool-${Date.now()}`;
            if (!toolStartTimes.has(id)) toolStartTimes.set(id, Date.now());
            this.emit('event', {
              type: 'tool_start',
              sessionId: session.id,
              toolId: id,
              toolName: block.name || 'tool',
              summary: summarizeToolInput(block.name || 'tool', block.input),
            });
          }
        }
        if (msg.message.usage) {
          const u = msg.message.usage;
          // Emit current context size only (input + cache); output is recorded once at result
          this.emit('event', {
            type: 'usage',
            sessionId: session.id,
            usage: {
              inputTokens: Number(u.input_tokens) || 0,
              cachedInputTokens: (Number(u.cache_read_input_tokens) || 0) + (Number(u.cache_creation_input_tokens) || 0),
              contextOnly: true,
            },
          });
        }
        return;
      }

      // Tool result frame -> emit tool_end
      if (msg.type === 'user' && msg.message && Array.isArray(msg.message.content)) {
        for (const block of msg.message.content) {
          if (block.type === 'tool_result') {
            const id = block.tool_use_id || '';
            const started = toolStartTimes.get(id) || Date.now();
            toolStartTimes.delete(id);
            this.emit('event', {
              type: 'tool_end',
              sessionId: session.id,
              toolId: id,
              ok: !block.is_error,
              durationMs: Math.max(1, Date.now() - started),
            });
          }
        }
        return;
      }

      // Mid-turn interactive permission request from Claude Code
      if (msg.type === 'control_request' && msg.request?.subtype === 'can_use_tool') {
        const reqId = msg.request_id;
        const toolName = msg.request.tool_name || 'tool';
        const input = msg.request.input || {};
        const summary = summarizeToolInput(toolName, input);
        const risk = classifyToolAction({ toolName, input, cwd: session.cwd, summary });

        // Session-level allowance ONLY applies when the risk classifier flags zero risks!
        if (allowSet.has(toolName) && risk.risks.length === 0) {
          safeWriteLine(child.stdin, {
            type: 'control_response',
            response: {
              subtype: 'success',
              request_id: reqId,
              response: { behavior: 'allow', updatedInput: input },
            },
          });
          this.emit('event', {
            type: 'approval_auto_allowed',
            sessionId: session.id,
            toolName,
            summary,
            cwd: session.cwd,
            actionSha256: risk.actionSha256,
          });
          return;
        }

        const approvalId = `apr-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
        const fullInputJson = JSON.stringify(input, null, 2);
        const inputTruncated = fullInputJson.length > 2400;

        this.registerPendingApproval(approvalId, session.id, runId, reqId, (decision, note) => {
          if (decision === 'allow' || decision === 'allow-session') {
            if (decision === 'allow-session' && risk.risks.length === 0) {
              allowSet.add(toolName);
            }
            safeWriteLine(child.stdin, {
              type: 'control_response',
              response: {
                subtype: 'success',
                request_id: reqId,
                response: { behavior: 'allow', updatedInput: input },
              },
            });
          } else {
            safeWriteLine(child.stdin, {
              type: 'control_response',
              response: {
                subtype: 'success',
                request_id: reqId,
                response: { behavior: 'deny', message: note || 'Denied by user in Pong.' },
              },
            });
          }
        });

        this.emit('event', {
          type: 'approval_request',
          sessionId: session.id,
          approval: {
            id: approvalId,
            sessionId: session.id,
            provider: 'claude',
            toolName,
            summary,
            command: risk.command,
            paths: risk.paths,
            inputPreview: inputTruncated ? `${fullInputJson.slice(0, 2400)}\n… (truncated, ${fullInputJson.length} chars total)` : fullInputJson,
            inputTruncated,
            allowSessionAllowed: risk.risks.length === 0,
            risks: risk.risks,
            actionSha256: risk.actionSha256,
            cwd: session.cwd,
            createdAt: new Date().toISOString(),
            status: 'pending',
          },
        });
        return;
      }

      // Final result frame
      if (msg.type === 'result') {
        if (msg.usage || typeof msg.total_cost_usd === 'number') {
          const u = msg.usage || {};
          this.emit('event', {
            type: 'usage',
            sessionId: session.id,
            usage: {
              inputTokens: Number(u.input_tokens) || 0,
              cachedInputTokens: (Number(u.cache_read_input_tokens) || 0) + (Number(u.cache_creation_input_tokens) || 0),
              outputTokens: Number(u.output_tokens) || 0,
              costUsd: typeof msg.total_cost_usd === 'number' ? msg.total_cost_usd : undefined,
              isTurnDelta: true,
              compacted: isCompact && !msg.is_error,
            },
          });
        }
        schedulePostResultExit();
        if (msg.is_error) {
          finish(typeof msg.result === 'string' ? msg.result : 'Claude turn failed.');
        } else {
          if (!streamedText && typeof msg.result === 'string' && msg.result.trim()) {
            streamedText = true;
            this.emit('event', { type: 'delta', sessionId: session.id, text: msg.result });
          }
          finish();
        }
      }
    };

    child.stdout.on('data', (chunk) => {
      if (!isCurrentRun()) return;
      buffer += chunk;
      let nl = buffer.indexOf('\n');
      while (nl !== -1) {
        handleLine(buffer.slice(0, nl));
        buffer = buffer.slice(nl + 1);
        nl = buffer.indexOf('\n');
      }
    });

    child.stderr.on('data', (chunk) => {
      stderrBuf += chunk;
      if (stderrBuf.length > 4000) stderrBuf = stderrBuf.slice(-4000);
    });

    child.on('error', (err) => {
      if (postResultKillTimer) clearTimeout(postResultKillTimer);
      resolveClosed();
      finish(`Failed to start claude: ${err.message}`);
    });
    child.on('close', (code) => {
      if (postResultKillTimer) clearTimeout(postResultKillTimer);
      resolveClosed();
      if (buffer.trim() && isCurrentRun()) handleLine(buffer);
      if (!finished) {
        finish(code && code !== 0 && !killed ? (stderrBuf.trim() || `Claude exited with code ${code}`) : undefined);
      }
    });

    this.activeRuns.set(session.id, {
      runId,
      child,
      provider: 'claude',
      closedPromise,
      cancel: () => {
        killed = true;
        try { child.stdin?.end(); } catch {}
        killProcessGroup(child);
        finish();
      },
    });

    // Send the user prompt over stream-json stdin (keep stdin open until result so control_response can be written)
    safeWriteLine(child.stdin, {
      type: 'user',
      message: {
        role: 'user',
        content: prompt,
      },
    });
  }

  // ---------------------------------------------------------------------------
  // 2. Codex Adapter (`codex app-server --stdio` JSON-RPC 2.0 + interactive approvals)
  // ---------------------------------------------------------------------------
  runCodexTurn({ session, prompt, binaryOverride }) {
    const bin = resolveBinary('codex', binaryOverride);
    if (!bin) {
      throw new Error('Codex CLI (`codex`) was not found on PATH.');
    }

    const env = { ...process.env, PATH: resolveUserPath() };
    const child = spawn(bin, ['app-server', '--stdio'], {
      cwd: session.cwd,
      env,
      detached: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdin.on('error', () => {
      // Ignore EPIPE on exit
    });

    const runId = ++this.runSeq;
    let buffer = '';
    let stderrBuf = '';
    let nextRpcId = 1;
    let threadId = session.cliSessionId || null;
    let activeTurnId = null;
    let finished = false;
    let killed = false;
    let streamedText = false;
    let cancelTimer = null;
    const rpcCallbacks = new Map();
    const itemStarts = new Map();
    let resolveClosed;
    const closedPromise = new Promise((r) => { resolveClosed = r; });

    const isCurrentRun = () => !finished && this.activeRuns.get(session.id)?.runId === runId;

    const rejectAllRpcs = (reason) => {
      for (const [, cb] of rpcCallbacks.entries()) {
        clearTimeout(cb.timer);
        cb.reject(new Error(reason));
      }
      rpcCallbacks.clear();
    };

    const finish = (errMsg) => {
      if (finished) return;
      finished = true;
      if (cancelTimer) clearTimeout(cancelTimer);
      if (this.activeRuns.get(session.id)?.runId === runId) {
        this.activeRuns.delete(session.id);
      }
      this.expireSessionApprovals(session.id, runId, killed ? 'cancelled' : 'finished');
      rejectAllRpcs(errMsg || 'Codex turn ended');
      killProcessGroup(child);
      if (errMsg && !killed) {
        this.emit('event', { type: 'error', sessionId: session.id, message: errMsg });
      }
      this.emit('event', { type: 'turn_done', sessionId: session.id, cancelled: killed });
    };

    const sendRpc = (method, params) =>
      new Promise((resolve, reject) => {
        const id = nextRpcId++;
        const timer = setTimeout(() => {
          if (rpcCallbacks.delete(id)) {
            reject(new Error(`Codex RPC "${method}" timed out.`));
          }
        }, RPC_TIMEOUT_MS);
        timer.unref?.();
        rpcCallbacks.set(id, { resolve, reject, timer });
        if (!safeWriteLine(child.stdin, { jsonrpc: '2.0', id, method, params })) {
          clearTimeout(timer);
          rpcCallbacks.delete(id);
          reject(new Error('Codex stdin closed'));
        }
      });

    const sendNotification = (method, params) => {
      safeWriteLine(child.stdin, { jsonrpc: '2.0', method, params });
    };

    const sendServerResponse = (id, result) => {
      safeWriteLine(child.stdin, { jsonrpc: '2.0', id, result });
    };

    const sendServerError = (id, code, message) => {
      safeWriteLine(child.stdin, { jsonrpc: '2.0', id, error: { code, message } });
    };

    const matchesScope = (params) => {
      if (!params || typeof params !== 'object') return true;
      const evThread = params.threadId || params.thread?.id;
      if (threadId && evThread && evThread !== threadId) return false;
      const evTurn = params.turnId || params.turn?.id;
      if (activeTurnId && evTurn && evTurn !== activeTurnId) return false;
      return true;
    };

    const handleLine = (line) => {
      if (!isCurrentRun()) return;
      const trimmed = line.trim();
      if (!trimmed) return;
      let msg;
      try { msg = JSON.parse(trimmed); } catch { return; }

      // Response to our client RPC request
      if (msg.id !== undefined && !msg.method && rpcCallbacks.has(msg.id)) {
        const { resolve, reject, timer } = rpcCallbacks.get(msg.id);
        clearTimeout(timer);
        rpcCallbacks.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else resolve(msg.result);
        return;
      }

      // ServerRequest needing interactive approval from Pong UI
      if (msg.id !== undefined && msg.method) {
        const rpcId = msg.id;
        if (msg.method === 'item/commandExecution/requestApproval') {
          const p = msg.params || {};
          const cmd = typeof p.command === 'string' ? p.command : (Array.isArray(p.parsedCmd) ? p.parsedCmd.join(' ') : 'Shell command');
          const toolName = 'Command';
          const risk = classifyToolAction({
            toolName,
            input: p,
            cwd: session.cwd,
            summary: cmd,
          });
          const approvalId = `apr-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
          const available = Array.isArray(p.availableDecisions) ? p.availableDecisions : ['accept', 'acceptForSession', 'decline'];
          const allowSessionAllowed = available.includes('acceptForSession') && risk.risks.length === 0;
          const fullJson = JSON.stringify(p, null, 2);
          const inputTruncated = fullJson.length > 2400;

          this.registerPendingApproval(approvalId, session.id, runId, rpcId, (decision) => {
            const codexDecision =
              decision === 'allow-session' && allowSessionAllowed
                ? 'acceptForSession'
                : decision === 'allow' || decision === 'allow-session'
                  ? 'accept'
                  : 'decline';
            sendServerResponse(rpcId, { decision: codexDecision });
          });

          this.emit('event', {
            type: 'approval_request',
            sessionId: session.id,
            approval: {
              id: approvalId,
              sessionId: session.id,
              provider: 'codex',
              toolName,
              summary: cmd,
              command: cmd,
              paths: risk.paths,
              inputPreview: inputTruncated ? `${fullJson.slice(0, 2400)}\n… (truncated, ${fullJson.length} chars total)` : fullJson,
              inputTruncated,
              allowSessionAllowed,
              risks: risk.risks,
              actionSha256: risk.actionSha256,
              cwd: p.cwd || session.cwd,
              createdAt: new Date().toISOString(),
              status: 'pending',
            },
          });
          return;
        }

        if (msg.method === 'item/fileChange/requestApproval') {
          const p = msg.params || {};
          const summary = p.reason || (p.grantRoot ? `Write files under ${p.grantRoot}` : 'Apply file changes');
          const risk = classifyToolAction({ toolName: 'FileChange', input: p, cwd: session.cwd, summary });
          const approvalId = `apr-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
          const available = Array.isArray(p.availableDecisions) ? p.availableDecisions : ['accept', 'acceptForSession', 'decline'];
          const allowSessionAllowed = available.includes('acceptForSession') && risk.risks.length === 0;
          const fullJson = JSON.stringify(p, null, 2);
          const inputTruncated = fullJson.length > 2400;

          this.registerPendingApproval(approvalId, session.id, runId, rpcId, (decision) => {
            const codexDecision =
              decision === 'allow-session' && allowSessionAllowed
                ? 'acceptForSession'
                : decision === 'allow' || decision === 'allow-session'
                  ? 'accept'
                  : 'decline';
            sendServerResponse(rpcId, { decision: codexDecision });
          });

          this.emit('event', {
            type: 'approval_request',
            sessionId: session.id,
            approval: {
              id: approvalId,
              sessionId: session.id,
              provider: 'codex',
              toolName: 'FileChange',
              summary,
              paths: risk.paths,
              inputPreview: inputTruncated ? `${fullJson.slice(0, 2400)}\n… (truncated, ${fullJson.length} chars total)` : fullJson,
              inputTruncated,
              allowSessionAllowed,
              risks: risk.risks,
              actionSha256: risk.actionSha256,
              cwd: session.cwd,
              createdAt: new Date().toISOString(),
              status: 'pending',
            },
          });
          return;
        }

        // Unknown server request: reply with standard JSON-RPC Method Not Found
        sendServerError(rpcId, -32601, `Method not supported by Pong: ${msg.method}`);
        return;
      }

      // Server notifications
      const method = msg.method;
      const params = msg.params || {};

      if (method === 'serverRequest/resolved') {
        const resolvedId = params.requestId ?? params.id;
        if (resolvedId !== undefined) {
          this.expireApprovalByUpstream(session.id, runId, resolvedId, 'withdrawn');
        }
        return;
      }

      if (!matchesScope(params)) return;

      if (method === 'item/agentMessage/delta' && typeof params.delta === 'string') {
        streamedText = true;
        this.emit('event', { type: 'delta', sessionId: session.id, text: params.delta });
      } else if ((method === 'item/reasoning/summaryTextDelta' || method === 'item/reasoning/textDelta') && typeof params.delta === 'string') {
        this.emit('event', { type: 'reasoning', sessionId: session.id, text: params.delta });
      } else if (method === 'item/started' && params.item) {
        const it = params.item;
        if (it.type && it.type !== 'agentMessage' && it.type !== 'userMessage' && it.type !== 'reasoning') {
          const toolId = it.id || `codex-item-${Date.now()}`;
          if (!itemStarts.has(toolId)) itemStarts.set(toolId, Date.now());
          const toolName = it.type === 'commandExecution' ? 'Bash' : it.type === 'fileChange' ? 'FileEdit' : it.tool || it.type;
          const summary = it.command || it.tool || toolName;
          this.emit('event', { type: 'tool_start', sessionId: session.id, toolId, toolName, summary: String(summary).slice(0, 140) });
        }
      } else if (method === 'item/completed' && params.item) {
        const it = params.item;
        if (it.type === 'agentMessage' && !streamedText && typeof it.text === 'string') {
          streamedText = true;
          this.emit('event', { type: 'delta', sessionId: session.id, text: it.text });
        } else if (it.id && itemStarts.has(it.id)) {
          const started = itemStarts.get(it.id);
          itemStarts.delete(it.id);
          const ok = it.status !== 'failed' && it.status !== 'declined';
          this.emit('event', {
            type: 'tool_end',
            sessionId: session.id,
            toolId: it.id,
            ok,
            durationMs: Math.max(1, Date.now() - started),
          });
        }
      } else if (method === 'thread/tokenUsage/updated' && params.tokenUsage) {
        const last = params.tokenUsage.last || params.tokenUsage.total;
        const total = params.tokenUsage.total || last;
        if (last || total) {
          this.emit('event', {
            type: 'usage',
            sessionId: session.id,
            usage: {
              inputTokens: Number(last?.inputTokens) || 0,
              cachedInputTokens: Number(last?.cachedInputTokens) || 0,
              outputTokens: Number(total?.outputTokens) || 0,
              reasoningTokens: Number(total?.reasoningOutputTokens) || 0,
              contextWindow: Number(params.tokenUsage.modelContextWindow) || undefined,
              isTotalSnapshot: true,
            },
          });
        }
      } else if (method === 'turn/completed') {
        const status = params.turn?.status;
        const err = params.turn?.error?.message;
        if (status === 'interrupted') {
          killed = true;
          finish();
        } else if (status === 'failed' && !err) {
          finish('Codex turn failed.');
        } else {
          finish(err || undefined);
        }
      }
    };

    child.stdout.on('data', (chunk) => {
      if (!isCurrentRun()) return;
      buffer += chunk;
      let nl = buffer.indexOf('\n');
      while (nl !== -1) {
        handleLine(buffer.slice(0, nl));
        buffer = buffer.slice(nl + 1);
        nl = buffer.indexOf('\n');
      }
    });

    child.stderr.on('data', (chunk) => {
      stderrBuf += chunk;
      if (stderrBuf.length > 4000) stderrBuf = stderrBuf.slice(-4000);
    });

    child.on('error', (err) => {
      resolveClosed();
      finish(`Failed to start codex: ${err.message}`);
    });
    child.on('close', (code) => {
      resolveClosed();
      if (!finished) {
        finish(code && code !== 0 && !killed ? (stderrBuf.trim() || `Codex exited with code ${code}`) : undefined);
      }
    });

    this.activeRuns.set(session.id, {
      runId,
      child,
      provider: 'codex',
      closedPromise,
      cancel: () => {
        killed = true;
        if (threadId && activeTurnId) {
          void sendRpc('turn/interrupt', { threadId, turnId: activeTurnId }).catch(() => {});
          cancelTimer = setTimeout(() => finish(), 1000);
          cancelTimer.unref?.();
        } else {
          finish();
        }
      },
    });

    // Drive JSON-RPC handshake -> thread start/resume -> turn start
    (async () => {
      await sendRpc('initialize', {
        clientInfo: { name: 'pong', version: '0.2.0' },
        capabilities: null,
      });
      sendNotification('initialized', {});

      const approvalPolicy = mapCodexApprovalPolicy(session.permissionMode);
      const sandbox = mapCodexSandbox(session.permissionMode);

      if (threadId) {
        const resumed = await sendRpc('thread/resume', {
          threadId,
          cwd: session.cwd,
          model: session.model || null,
          approvalPolicy,
          sandbox,
        });
        threadId = resumed?.thread?.id || threadId;
      } else {
        const started = await sendRpc('thread/start', {
          cwd: session.cwd,
          model: session.model || null,
          approvalPolicy,
          sandbox,
        });
        threadId = started?.thread?.id;
        if (threadId) {
          this.emit('event', { type: 'session_id', sessionId: session.id, cliSessionId: threadId });
        }
      }
      if (!threadId) throw new Error('Codex failed to open thread.');

      const turnParams = {
        threadId,
        input: [{ type: 'text', text: prompt, text_elements: [] }],
      };
      if (session.thinkingEffort && session.thinkingEffort !== 'off') {
        turnParams.effort = session.thinkingEffort;
      }
      const turnRes = await sendRpc('turn/start', turnParams);
      activeTurnId = turnRes?.turn?.id || null;
    })().catch((err) => {
      finish(err instanceof Error ? err.message : String(err));
    });
  }

  runCodexCompact({ session, binaryOverride }) {
    const bin = resolveBinary('codex', binaryOverride);
    if (!bin) throw new Error('Codex CLI (`codex`) was not found on PATH.');

    const env = { ...process.env, PATH: resolveUserPath() };
    const child = spawn(bin, ['app-server', '--stdio'], {
      cwd: session.cwd,
      env,
      detached: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdin.on('error', () => {});

    const runId = ++this.runSeq;
    let buffer = '';
    let finished = false;
    let killed = false;
    let nextRpcId = 1;
    const rpcCallbacks = new Map();
    let resolveClosed;
    const closedPromise = new Promise((r) => { resolveClosed = r; });

    const finish = (errMsg) => {
      if (finished) return;
      finished = true;
      if (this.activeRuns.get(session.id)?.runId === runId) this.activeRuns.delete(session.id);
      for (const [, cb] of rpcCallbacks.entries()) {
        clearTimeout(cb.timer);
        cb.reject(new Error(errMsg || 'Compaction ended'));
      }
      rpcCallbacks.clear();
      killProcessGroup(child);
      if (errMsg && !killed) this.emit('event', { type: 'error', sessionId: session.id, message: errMsg });
      this.emit('event', { type: 'turn_done', sessionId: session.id, cancelled: killed, compacted: !errMsg && !killed });
    };

    const sendRpc = (method, params) =>
      new Promise((resolve, reject) => {
        const id = nextRpcId++;
        const timer = setTimeout(() => {
          if (rpcCallbacks.delete(id)) reject(new Error(`Codex RPC "${method}" timed out.`));
        }, 60_000);
        timer.unref?.();
        rpcCallbacks.set(id, { resolve, reject, timer });
        if (!safeWriteLine(child.stdin, { jsonrpc: '2.0', id, method, params })) {
          clearTimeout(timer);
          rpcCallbacks.delete(id);
          reject(new Error('Codex stdin closed'));
        }
      });

    child.stdout.on('data', (chunk) => {
      if (finished) return;
      buffer += chunk;
      let nl = buffer.indexOf('\n');
      while (nl !== -1) {
        const trimmed = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        nl = buffer.indexOf('\n');
        if (!trimmed) continue;
        let msg;
        try { msg = JSON.parse(trimmed); } catch { continue; }
        if (msg.id !== undefined && !msg.method && rpcCallbacks.has(msg.id)) {
          const { resolve, reject, timer } = rpcCallbacks.get(msg.id);
          clearTimeout(timer);
          rpcCallbacks.delete(msg.id);
          if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
          else resolve(msg.result);
        } else if (msg.method === 'thread/compacted' || msg.method === 'turn/completed') {
          finish(msg.params?.turn?.error?.message || undefined);
        }
      }
    });

    child.on('error', (err) => { resolveClosed(); finish(`Failed to start codex: ${err.message}`); });
    child.on('close', () => { resolveClosed(); if (!finished) finish(); });

    this.activeRuns.set(session.id, {
      runId,
      child,
      provider: 'codex',
      closedPromise,
      cancel: () => { killed = true; finish(); },
    });

    (async () => {
      await sendRpc('initialize', { clientInfo: { name: 'pong', version: '0.2.0' }, capabilities: null });
      safeWriteLine(child.stdin, { jsonrpc: '2.0', method: 'initialized', params: {} });
      await sendRpc('thread/resume', { threadId: session.cliSessionId, cwd: session.cwd });
      await sendRpc('thread/compact/start', { threadId: session.cliSessionId });
      finish();
    })().catch((err) => finish(err instanceof Error ? err.message : String(err)));
  }

  // ---------------------------------------------------------------------------
  // 3. Antigravity Adapter (`agy --output-format stream-json ... --print=<prompt>`)
  // ---------------------------------------------------------------------------
  runAgyTurn({ session, prompt, binaryOverride }) {
    const bin = resolveBinary('agy', binaryOverride);
    if (!bin) {
      throw new Error('Antigravity CLI (`agy`) was not found on PATH.');
    }

    const agyMode = mapAgyMode(session.permissionMode);
    const absCwd = path.resolve(session.cwd);
    const args = [
      '--output-format', 'stream-json',
      '--mode', agyMode,
      '--add-dir', absCwd,
    ];
    if (session.permissionMode === 'bypass') args.push('--dangerously-skip-permissions');
    if (session.model) args.push('--model', session.model);
    if (session.thinkingEffort && session.thinkingEffort !== 'off') {
      args.push('--effort', session.thinkingEffort);
    }
    if (session.cliSessionId) args.push('--conversation', session.cliSessionId);
    // Attach prompt directly to `--print=...` last so flag-like prompts (`-v`) are never misparsed
    args.push(`--print=${prompt}`);

    const env = { ...process.env, PATH: resolveUserPath() };
    const child = spawn(bin, args, {
      cwd: absCwd,
      env,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');

    const runId = ++this.runSeq;
    let buffer = '';
    let stderrBuf = '';
    let streamedText = false;
    let finished = false;
    let killed = false;
    const toolStarts = new Map();
    let resolveClosed;
    const closedPromise = new Promise((r) => { resolveClosed = r; });

    const isCurrentRun = () => !finished && this.activeRuns.get(session.id)?.runId === runId;

    const finish = (errMsg) => {
      if (finished) return;
      finished = true;
      if (this.activeRuns.get(session.id)?.runId === runId) {
        this.activeRuns.delete(session.id);
      }
      if (errMsg && !killed) {
        this.emit('event', { type: 'error', sessionId: session.id, message: errMsg });
      }
      this.emit('event', { type: 'turn_done', sessionId: session.id, cancelled: killed });
    };

    const emitAgyUsage = (u, isTotalSnapshot = false) => {
      if (!u || typeof u !== 'object') return;
      this.emit('event', {
        type: 'usage',
        sessionId: session.id,
        usage: {
          inputTokens: Number(u.input_tokens || u.prompt_tokens) || 0,
          cachedInputTokens: Number(u.cache_read_tokens || u.cache_read_input_tokens) || 0,
          outputTokens: Number(u.output_tokens || u.completion_tokens) || 0,
          reasoningTokens: Number(u.thinking_tokens) || 0,
          isTotalSnapshot,
        },
      });
    };

    const handleLine = (line) => {
      if (!isCurrentRun()) return;
      const trimmed = line.trim();
      if (!trimmed) return;
      let msg;
      try { msg = JSON.parse(trimmed); } catch { return; }

      const convId =
        msg.conversation_id ||
        msg.step_update?.conversation_id ||
        msg.result?.conversation_id ||
        msg.session_id ||
        msg.conversationId;
      if (typeof convId === 'string' && convId) {
        this.emit('event', { type: 'session_id', sessionId: session.id, cliSessionId: convId });
      }

      // Wire format 1: official agy stream-json (`{ event: 'init' | 'step_update' | 'result', ... }`)
      if (msg.event === 'step_update' && msg.step_update) {
        const step = msg.step_update;
        const stepId = `agy-step-${step.step_index ?? Date.now()}`;
        if (step.step_type === 'tool') {
          const toolName = step.tool_name || step.tool_info?.name || 'tool';
          const params = step.tool_info?.parameters;
          if (step.state === 'ACTIVE') {
            if (!toolStarts.has(stepId)) toolStarts.set(stepId, Date.now());
            this.emit('event', {
              type: 'tool_start',
              sessionId: session.id,
              toolId: stepId,
              toolName,
              summary: summarizeToolInput(toolName, params),
            });
          } else if (step.state === 'DONE' || step.state === 'ERROR' || step.state === 'FAILED') {
            if (!toolStarts.has(stepId)) {
              this.emit('event', {
                type: 'tool_start',
                sessionId: session.id,
                toolId: stepId,
                toolName,
                summary: summarizeToolInput(toolName, params),
              });
            }
            const started = toolStarts.get(stepId) || Date.now();
            toolStarts.delete(stepId);
            const dur = typeof step.duration_seconds === 'number'
              ? Math.max(1, Math.round(step.duration_seconds * 1000))
              : Math.max(1, Date.now() - started);
            this.emit('event', {
              type: 'tool_end',
              sessionId: session.id,
              toolId: stepId,
              ok: step.state === 'DONE' && !step.error,
              durationMs: dur,
            });
          }
        } else if (step.step_type === 'agent_response') {
          if (typeof step.text_delta === 'string' && step.text_delta.length > 0) {
            streamedText = true;
            this.emit('event', { type: 'delta', sessionId: session.id, text: step.text_delta });
          } else if (step.state === 'ACTIVE') {
            this.emit('event', { type: 'reasoning', sessionId: session.id, text: '' });
          }
          if (step.usage) emitAgyUsage(step.usage, false);
        }
        return;
      }

      if (msg.event === 'result' && msg.result) {
        const res = msg.result;
        if (res.usage) emitAgyUsage(res.usage, true);
        const failed = res.status && String(res.status).toUpperCase() !== 'SUCCESS';
        if (failed) {
          finish(res.error || res.message || `Antigravity ended with status ${res.status}`);
        } else {
          if (!streamedText && typeof res.response === 'string' && res.response.trim()) {
            streamedText = true;
            this.emit('event', { type: 'delta', sessionId: session.id, text: res.response });
          }
          finish();
        }
        return;
      }

      // Wire format 2: fallback generic stream-json envelopes if emitted
      if (msg.type === 'delta' && typeof msg.text === 'string') {
        streamedText = true;
        this.emit('event', { type: 'delta', sessionId: session.id, text: msg.text });
      } else if (msg.type === 'result') {
        if (!streamedText && typeof msg.result === 'string' && msg.result.trim()) {
          streamedText = true;
          this.emit('event', { type: 'delta', sessionId: session.id, text: msg.result });
        }
        if (msg.usage) emitAgyUsage(msg.usage, true);
      }
    };

    child.stdout.on('data', (chunk) => {
      if (!isCurrentRun()) return;
      buffer += chunk;
      let nl = buffer.indexOf('\n');
      while (nl !== -1) {
        handleLine(buffer.slice(0, nl));
        buffer = buffer.slice(nl + 1);
        nl = buffer.indexOf('\n');
      }
    });

    child.stderr.on('data', (chunk) => {
      stderrBuf += chunk;
      if (stderrBuf.length > 4000) stderrBuf = stderrBuf.slice(-4000);
    });

    child.on('error', (err) => {
      resolveClosed();
      finish(`Failed to start agy: ${err.message}`);
    });
    child.on('close', (code) => {
      resolveClosed();
      if (buffer.trim() && isCurrentRun()) handleLine(buffer);
      finish(code && code !== 0 && !killed ? (stderrBuf.trim() || `agy exited with code ${code}`) : undefined);
    });

    this.activeRuns.set(session.id, {
      runId,
      child,
      provider: 'agy',
      closedPromise,
      cancel: () => {
        killed = true;
        killProcessGroup(child);
        finish();
      },
    });
  }
}

module.exports = {
  AgentProcessManager,
  summarizeToolInput,
  mapClaudePermissionMode,
  mapCodexApprovalPolicy,
  mapCodexSandbox,
  mapAgyMode,
};
