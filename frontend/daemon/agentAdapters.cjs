// Real multi-CLI agent runtime supervisor supporting Claude Code, Codex (app-server JSON-RPC),
// and Antigravity (agy stream-json), with true mid-turn tool approvals, streaming text deltas,
// real token usage, session resumption, context compaction, and process-group cancellation.
const { spawn } = require('node:child_process');
const { EventEmitter } = require('node:events');
const path = require('node:path');
const { resolveBinary, resolveUserPath } = require('./pathResolver.cjs');
const { classifyToolAction } = require('./riskClassifier.cjs');

const APPROVAL_TIMEOUT_MS = 10 * 60 * 1000;

function killProcessGroup(child) {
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
  }, 1500);
  timer.unref?.();
}

function summarizeToolInput(toolName, input) {
  if (!input) return toolName;
  if (typeof input === 'string') return `${toolName}: ${input.slice(0, 120)}`;
  if (typeof input.command === 'string') return input.command.slice(0, 140);
  if (Array.isArray(input.command)) return input.command.join(' ').slice(0, 140);
  if (typeof input.file_path === 'string') return `${toolName} ${path.basename(input.file_path)}`;
  if (typeof input.filePath === 'string') return `${toolName} ${path.basename(input.filePath)}`;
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
  if (mode === 'plan') return 'plan';
  if (mode === 'auto' || mode === 'bypass') return 'auto';
  return 'accept-edits';
}

class AgentProcessManager extends EventEmitter {
  constructor() {
    super();
    /** @type {Map<string, { child: import('node:child_process').ChildProcess, provider: string, cancel: () => void, respondApproval: (reqId: string, decision: string, note?: string) => boolean, compact?: () => boolean }>} */
    this.activeRuns = new Map();
    /** @type {Map<string, { sessionId: string, timer: NodeJS.Timeout, resolve: (decision: string, note?: string) => void }>} */
    this.pendingApprovals = new Map();
  }

  isRunning(sessionId) {
    return this.activeRuns.has(sessionId);
  }

  /** Starts a real CLI turn for `session` and streams structured events (`delta`, `tool_start`, `tool_end`, `approval_request`, `usage`, `session_id`, `turn_done`, `error`). */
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

  /** Responds to a live mid-turn tool approval request (`allow`, `allow-session`, `deny`). */
  respondToApproval(approvalId, decision, note) {
    const entry = this.pendingApprovals.get(approvalId);
    if (!entry) return false;
    clearTimeout(entry.timer);
    this.pendingApprovals.delete(approvalId);
    entry.resolve(decision, note);
    return true;
  }

  cancelSession(sessionId) {
    const run = this.activeRuns.get(sessionId);
    if (!run) return false;
    for (const [aid, pending] of this.pendingApprovals.entries()) {
      if (pending.sessionId === sessionId) {
        clearTimeout(pending.timer);
        this.pendingApprovals.delete(aid);
      }
    }
    run.cancel();
    return true;
  }

  shutdownAll() {
    for (const sessionId of [...this.activeRuns.keys()]) {
      this.cancelSession(sessionId);
    }
  }

  registerPendingApproval(approvalId, sessionId, resolveFn) {
    const timer = setTimeout(() => {
      this.pendingApprovals.delete(approvalId);
      resolveFn('deny', 'Approval request timed out.');
    }, APPROVAL_TIMEOUT_MS);
    timer.unref?.();
    this.pendingApprovals.set(approvalId, { sessionId, timer, resolve: resolveFn });
  }

  // ---------------------------------------------------------------------------
  // 1. Claude Code Adapter (bidirectional stream-json + control_request approvals)
  // ---------------------------------------------------------------------------
  runClaudeTurn({ session, prompt, binaryOverride }) {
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

    const toolStartTimes = new Map();
    const sessionAllowTools = new Set();
    let buffer = '';
    let stderrBuf = '';
    let streamedText = false;
    let finished = false;
    let killed = false;

    const finish = (errMsg) => {
      if (finished) return;
      finished = true;
      this.activeRuns.delete(session.id);
      for (const [aid, p] of this.pendingApprovals.entries()) {
        if (p.sessionId === session.id) {
          clearTimeout(p.timer);
          this.pendingApprovals.delete(aid);
        }
      }
      if (errMsg && !killed) {
        this.emit('event', { type: 'error', sessionId: session.id, message: errMsg });
      }
      this.emit('event', { type: 'turn_done', sessionId: session.id, cancelled: killed });
    };

    const writeJsonLine = (obj) => {
      if (child.stdin && !child.stdin.destroyed) {
        child.stdin.write(`${JSON.stringify(obj)}\n`);
      }
    };

    const handleLine = (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      let msg;
      try { msg = JSON.parse(trimmed); } catch { return; }

      if (typeof msg.session_id === 'string' && msg.session_id) {
        this.emit('event', { type: 'session_id', sessionId: session.id, cliSessionId: msg.session_id });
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
          toolStartTimes.set(id, Date.now());
          this.emit('event', { type: 'tool_start', sessionId: session.id, toolId: id, toolName: name, summary: name });
        }
        return;
      }

      // Full assistant turn frame (catches tool_use inputs, non-streamed text, and usage)
      if (msg.type === 'assistant' && msg.message) {
        const blocks = Array.isArray(msg.message.content) ? msg.message.content : [];
        for (const block of blocks) {
          if (block.type === 'text' && typeof block.text === 'string' && !streamedText) {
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
          this.emit('event', {
            type: 'usage',
            sessionId: session.id,
            usage: {
              inputTokens: Number(u.input_tokens) || 0,
              cachedInputTokens: Number(u.cache_read_input_tokens) || 0,
              cacheWriteTokens: Number(u.cache_creation_input_tokens) || 0,
              outputTokens: Number(u.output_tokens) || 0,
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
        if (sessionAllowTools.has(toolName)) {
          writeJsonLine({
            type: 'control_response',
            response: {
              subtype: 'success',
              request_id: reqId,
              response: { behavior: 'allow', updatedInput: input },
            },
          });
          return;
        }
        const summary = summarizeToolInput(toolName, input);
        const risk = classifyToolAction({ toolName, input, cwd: session.cwd, summary });
        const approvalId = `apr-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

        this.registerPendingApproval(approvalId, session.id, (decision, note) => {
          if (decision === 'allow' || decision === 'allow-session') {
            if (decision === 'allow-session') sessionAllowTools.add(toolName);
            writeJsonLine({
              type: 'control_response',
              response: {
                subtype: 'success',
                request_id: reqId,
                response: { behavior: 'allow', updatedInput: input },
              },
            });
          } else {
            writeJsonLine({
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
            inputPreview: JSON.stringify(input, null, 2).slice(0, 1200),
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
              cachedInputTokens: Number(u.cache_read_input_tokens) || 0,
              cacheWriteTokens: Number(u.cache_creation_input_tokens) || 0,
              outputTokens: Number(u.output_tokens) || 0,
              costUsd: typeof msg.total_cost_usd === 'number' ? msg.total_cost_usd : undefined,
            },
          });
        }
        if (msg.is_error) {
          finish(typeof msg.result === 'string' ? msg.result : 'Claude turn failed.');
        } else {
          if (!streamedText && typeof msg.result === 'string' && msg.result.trim()) {
            this.emit('event', { type: 'delta', sessionId: session.id, text: msg.result });
          }
          // Close stdin cleanly so Claude exits promptly after the single turn
          try { child.stdin?.end(); } catch {}
          finish();
        }
      }
    };

    child.stdout.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      let nl = buffer.indexOf('\n');
      while (nl !== -1) {
        handleLine(buffer.slice(0, nl));
        buffer = buffer.slice(nl + 1);
        nl = buffer.indexOf('\n');
      }
    });

    child.stderr.on('data', (chunk) => {
      stderrBuf += chunk.toString('utf8');
      if (stderrBuf.length > 4000) stderrBuf = stderrBuf.slice(-4000);
    });

    child.on('error', (err) => finish(`Failed to start claude: ${err.message}`));
    child.on('close', (code) => {
      if (buffer.trim()) handleLine(buffer);
      if (!finished) {
        finish(code && code !== 0 && !killed ? (stderrBuf.trim() || `Claude exited with code ${code}`) : undefined);
      }
    });

    this.activeRuns.set(session.id, {
      child,
      provider: 'claude',
      cancel: () => {
        killed = true;
        killProcessGroup(child);
        finish();
      },
      respondApproval: (id, dec, note) => this.respondToApproval(id, dec, note),
    });

    // Send the user prompt over stream-json stdin (keep stdin open until result so control_response can be written!)
    writeJsonLine({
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

    let buffer = '';
    let stderrBuf = '';
    let nextRpcId = 1;
    let threadId = session.cliSessionId || null;
    let activeTurnId = null;
    let finished = false;
    let killed = false;
    let streamedText = false;
    const rpcCallbacks = new Map();
    const itemStarts = new Map();

    const finish = (errMsg) => {
      if (finished) return;
      finished = true;
      this.activeRuns.delete(session.id);
      for (const [aid, p] of this.pendingApprovals.entries()) {
        if (p.sessionId === session.id) {
          clearTimeout(p.timer);
          this.pendingApprovals.delete(aid);
        }
      }
      killProcessGroup(child);
      if (errMsg && !killed) {
        this.emit('event', { type: 'error', sessionId: session.id, message: errMsg });
      }
      this.emit('event', { type: 'turn_done', sessionId: session.id, cancelled: killed });
    };

    const sendRpc = (method, params) =>
      new Promise((resolve, reject) => {
        const id = nextRpcId++;
        rpcCallbacks.set(id, { resolve, reject });
        if (child.stdin && !child.stdin.destroyed) {
          child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
        } else {
          reject(new Error('Codex stdin closed'));
        }
      });

    const sendNotification = (method, params) => {
      if (child.stdin && !child.stdin.destroyed) {
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
      }
    };

    const sendServerResponse = (id, result) => {
      if (child.stdin && !child.stdin.destroyed) {
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, result })}\n`);
      }
    };

    const handleLine = (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      let msg;
      try { msg = JSON.parse(trimmed); } catch { return; }

      // Response to our client RPC request
      if (msg.id !== undefined && !msg.method && rpcCallbacks.has(msg.id)) {
        const { resolve, reject } = rpcCallbacks.get(msg.id);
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
          const risk = classifyToolAction({ toolName, input: { command: cmd, cwd: p.cwd || session.cwd }, cwd: session.cwd, summary: cmd });
          const approvalId = `apr-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

          this.registerPendingApproval(approvalId, session.id, (decision) => {
            const codexDecision =
              decision === 'allow-session' ? 'acceptForSession' : decision === 'allow' ? 'accept' : 'decline';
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
              inputPreview: JSON.stringify(p, null, 2).slice(0, 1200),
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

          this.registerPendingApproval(approvalId, session.id, (decision) => {
            const codexDecision =
              decision === 'allow-session' ? 'acceptForSession' : decision === 'allow' ? 'accept' : 'decline';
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
              inputPreview: JSON.stringify(p, null, 2).slice(0, 1200),
              risks: risk.risks,
              actionSha256: risk.actionSha256,
              cwd: session.cwd,
              createdAt: new Date().toISOString(),
              status: 'pending',
            },
          });
          return;
        }

        // Unknown server request: decline safely so server never deadlocks
        sendServerResponse(rpcId, { decision: 'decline' });
        return;
      }

      // Server notifications
      const method = msg.method;
      const params = msg.params || {};

      if (method === 'item/agentMessage/delta' && typeof params.delta === 'string') {
        streamedText = true;
        this.emit('event', { type: 'delta', sessionId: session.id, text: params.delta });
      } else if ((method === 'item/reasoning/summaryTextDelta' || method === 'item/reasoning/textDelta') && typeof params.delta === 'string') {
        this.emit('event', { type: 'reasoning', sessionId: session.id, text: params.delta });
      } else if (method === 'item/started' && params.item) {
        const it = params.item;
        if (it.type && it.type !== 'agentMessage' && it.type !== 'userMessage' && it.type !== 'reasoning') {
          const toolId = it.id || `codex-item-${Date.now()}`;
          itemStarts.set(toolId, Date.now());
          const toolName = it.type === 'commandExecution' ? 'Bash' : it.type === 'fileChange' ? 'FileEdit' : it.tool || it.type;
          const summary = it.command || it.tool || toolName;
          this.emit('event', { type: 'tool_start', sessionId: session.id, toolId, toolName, summary: String(summary).slice(0, 140) });
        }
      } else if (method === 'item/completed' && params.item) {
        const it = params.item;
        if (it.type === 'agentMessage' && !streamedText && typeof it.text === 'string') {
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
      } else if (method === 'thread/tokenUsage/updated' && params.tokenUsage?.total) {
        const t = params.tokenUsage.total;
        this.emit('event', {
          type: 'usage',
          sessionId: session.id,
          usage: {
            inputTokens: Number(t.inputTokens) || 0,
            cachedInputTokens: Number(t.cachedInputTokens) || 0,
            cacheWriteTokens: Number(t.cacheWriteInputTokens) || 0,
            outputTokens: Number(t.outputTokens) || 0,
            reasoningTokens: Number(t.reasoningOutputTokens) || 0,
            contextWindow: Number(params.tokenUsage.modelContextWindow) || undefined,
          },
        });
      } else if (method === 'turn/completed') {
        const err = params.turn?.error?.message;
        finish(err || undefined);
      }
    };

    child.stdout.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      let nl = buffer.indexOf('\n');
      while (nl !== -1) {
        handleLine(buffer.slice(0, nl));
        buffer = buffer.slice(nl + 1);
        nl = buffer.indexOf('\n');
      }
    });

    child.stderr.on('data', (chunk) => {
      stderrBuf += chunk.toString('utf8');
      if (stderrBuf.length > 4000) stderrBuf = stderrBuf.slice(-4000);
    });

    child.on('error', (err) => finish(`Failed to start codex: ${err.message}`));
    child.on('close', (code) => {
      if (!finished) {
        finish(code && code !== 0 && !killed ? (stderrBuf.trim() || `Codex exited with code ${code}`) : undefined);
      }
    });

    this.activeRuns.set(session.id, {
      child,
      provider: 'codex',
      cancel: () => {
        killed = true;
        if (threadId && activeTurnId) {
          void sendRpc('turn/interrupt', { threadId, turnId: activeTurnId }).catch(() => {});
        }
        finish();
      },
      respondApproval: (id, dec, note) => this.respondToApproval(id, dec, note),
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
        try {
          const resumed = await sendRpc('thread/resume', {
            threadId,
            cwd: session.cwd,
            model: session.model || null,
            approvalPolicy,
            sandbox,
          });
          threadId = resumed?.thread?.id || threadId;
        } catch {
          threadId = null;
        }
      }
      if (!threadId) {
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

      const turnRes = await sendRpc('turn/start', {
        threadId,
        input: [{ type: 'text', text: prompt, text_elements: [] }],
        effort: session.thinkingEffort === 'off' ? 'low' : session.thinkingEffort || 'medium',
      });
      activeTurnId = turnRes?.turn?.id || null;
    })().catch((err) => {
      finish(err instanceof Error ? err.message : String(err));
    });
  }

  // ---------------------------------------------------------------------------
  // 3. Antigravity Adapter (`agy -p --output-format stream-json --add-dir <abs>`)
  // ---------------------------------------------------------------------------
  runAgyTurn({ session, prompt, binaryOverride }) {
    const bin = resolveBinary('agy', binaryOverride);
    if (!bin) {
      throw new Error('Antigravity CLI (`agy`) was not found on PATH.');
    }

    const absCwd = path.resolve(session.cwd);
    const args = [
      '-p',
      '--output-format', 'stream-json',
      '--mode', mapAgyMode(session.permissionMode),
      '--add-dir', absCwd,
    ];
    if (session.permissionMode === 'bypass') args.push('--dangerously-skip-permissions');
    if (session.model) args.push('--model', session.model);
    if (session.thinkingEffort && session.thinkingEffort !== 'off') {
      args.push('--effort', session.thinkingEffort);
    }
    if (session.cliSessionId) args.push('--conversation', session.cliSessionId);
    args.push(prompt);

    const env = { ...process.env, PATH: resolveUserPath() };
    const child = spawn(bin, args, {
      cwd: absCwd,
      env,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let buffer = '';
    let stderrBuf = '';
    let streamedText = false;
    let finished = false;
    let killed = false;
    const toolStarts = new Map();

    const finish = (errMsg) => {
      if (finished) return;
      finished = true;
      this.activeRuns.delete(session.id);
      if (errMsg && !killed) {
        this.emit('event', { type: 'error', sessionId: session.id, message: errMsg });
      }
      this.emit('event', { type: 'turn_done', sessionId: session.id, cancelled: killed });
    };

    const handleLine = (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      let msg;
      try { msg = JSON.parse(trimmed); } catch { return; }

      const convId = msg.conversation_id || msg.session_id || msg.conversationId;
      if (typeof convId === 'string' && convId) {
        this.emit('event', { type: 'session_id', sessionId: session.id, cliSessionId: convId });
      }

      if (msg.type === 'delta' && typeof msg.text === 'string') {
        streamedText = true;
        this.emit('event', { type: 'delta', sessionId: session.id, text: msg.text });
      } else if (msg.type === 'stream_event' && msg.event?.delta?.text) {
        streamedText = true;
        this.emit('event', { type: 'delta', sessionId: session.id, text: msg.event.delta.text });
      } else if (msg.type === 'assistant' && msg.message) {
        const blocks = Array.isArray(msg.message.content) ? msg.message.content : [];
        for (const b of blocks) {
          if (b.type === 'text' && typeof b.text === 'string' && !streamedText) {
            streamedText = true;
            this.emit('event', { type: 'delta', sessionId: session.id, text: b.text });
          } else if (b.type === 'tool_use') {
            const id = b.id || `agy-${Date.now()}`;
            toolStarts.set(id, Date.now());
            this.emit('event', { type: 'tool_start', sessionId: session.id, toolId: id, toolName: b.name || 'tool', summary: summarizeToolInput(b.name || 'tool', b.input) });
          }
        }
      } else if (msg.type === 'tool_call' || msg.type === 'tool_use') {
        const id = msg.id || `agy-${Date.now()}`;
        toolStarts.set(id, Date.now());
        this.emit('event', { type: 'tool_start', sessionId: session.id, toolId: id, toolName: msg.name || 'tool', summary: summarizeToolInput(msg.name || 'tool', msg.input) });
      } else if (msg.type === 'tool_result') {
        const id = msg.tool_use_id || msg.id || '';
        const started = toolStarts.get(id) || Date.now();
        toolStarts.delete(id);
        this.emit('event', { type: 'tool_end', sessionId: session.id, toolId: id, ok: !msg.is_error, durationMs: Math.max(1, Date.now() - started) });
      } else if (msg.type === 'result') {
        if (!streamedText && typeof msg.result === 'string' && msg.result.trim()) {
          streamedText = true;
          this.emit('event', { type: 'delta', sessionId: session.id, text: msg.result });
        }
        if (msg.usage) {
          this.emit('event', {
            type: 'usage',
            sessionId: session.id,
            usage: {
              inputTokens: Number(msg.usage.input_tokens || msg.usage.prompt_tokens) || 0,
              cachedInputTokens: Number(msg.usage.cache_read_input_tokens) || 0,
              outputTokens: Number(msg.usage.output_tokens || msg.usage.completion_tokens) || 0,
            },
          });
        }
      }
    };

    child.stdout.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      let nl = buffer.indexOf('\n');
      while (nl !== -1) {
        handleLine(buffer.slice(0, nl));
        buffer = buffer.slice(nl + 1);
        nl = buffer.indexOf('\n');
      }
    });

    child.stderr.on('data', (chunk) => {
      stderrBuf += chunk.toString('utf8');
      if (stderrBuf.length > 4000) stderrBuf = stderrBuf.slice(-4000);
    });

    child.on('error', (err) => finish(`Failed to start agy: ${err.message}`));
    child.on('close', (code) => {
      if (buffer.trim()) handleLine(buffer);
      finish(code && code !== 0 && !killed ? (stderrBuf.trim() || `agy exited with code ${code}`) : undefined);
    });

    this.activeRuns.set(session.id, {
      child,
      provider: 'agy',
      cancel: () => {
        killed = true;
        killProcessGroup(child);
        finish();
      },
      respondApproval: () => false,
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
