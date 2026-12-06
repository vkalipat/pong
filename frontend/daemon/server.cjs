// Pong local loopback daemon (pongd): pure Node HTTP + SSE server shared by both
// Electron Pong.app and localhost Vite dev, guarded by per-launch Bearer/X-Pong-Token + Origin check.
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { AgentProcessManager } = require('./agentAdapters.cjs');
const {
  discoverLocalMcpServers,
  discoverLocalProjects,
  discoverProviders,
  discoverResumableCliSessions,
  probeMcpServer,
  readGitBranchQuick,
} = require('./discovery.cjs');
const { PtyManager } = require('./ptyManager.cjs');
const { PongStateStore } = require('./stateStore.cjs');
const { createGitWorktree, getGitDiff, listWorkspaceFiles, removeGitWorktree } = require('./workspaceOps.cjs');

const MAX_BODY_BYTES = 2 * 1024 * 1024;
const ALLOWED_ORIGIN_RE = /^(pong:\/\/app|https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?)$/i;

function isOriginAllowed(origin) {
  if (!origin) return true; // Same-origin/non-CORS requests (token still enforced)
  return ALLOWED_ORIGIN_RE.test(origin);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(new Error('Body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) return resolve({});
      try { resolve(JSON.parse(raw)); } catch { reject(new Error('Invalid JSON')); }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, payload, origin) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    ...(origin && isOriginAllowed(origin) ? { 'access-control-allow-origin': origin, vary: 'Origin' } : {}),
  });
  res.end(body);
}

/**
 * Starts the local pongd server on 127.0.0.1.
 * Returns `{ port, url, token, close(), store, agents, pty }`.
 */
async function startPongDaemon(options = {}) {
  const token = options.token || crypto.randomBytes(24).toString('hex');
  const store = new PongStateStore(options.dataDir);
  const agents = new AgentProcessManager();
  const pty = new PtyManager();
  const pickFolder = options.pickFolder || null;
  const sseClients = new Set();

  let discoveryCache = null;

  function refreshDiscovery() {
    const pinnedPaths = store.state.projects.map((p) => p.path);
    const providers = discoverProviders(store.state.profile.providerPaths || {});
    const discoveredProjects = discoverLocalProjects(pinnedPaths);
    const allProjectPaths = [...new Set([...pinnedPaths, ...discoveredProjects.map((p) => p.path)])];
    const discoveredMcpServers = discoverLocalMcpServers(allProjectPaths);
    const resumableSessions = discoverResumableCliSessions(25);
    discoveryCache = {
      providers,
      discoveredProjects,
      discoveredMcpServers,
      resumableSessions,
      hasNativePty: pty.hasNativePty(),
      homeDir: os.homedir(),
    };
    // Ensure default provider points to an available CLI if possible
    const currentProv = providers.find((p) => p.id === store.state.profile.defaultProvider && p.available);
    if (!currentProv) {
      const firstAvail = providers.find((p) => p.available);
      if (firstAvail) {
        store.state.profile.defaultProvider = firstAvail.id;
        store.state.profile.defaultModel = firstAvail.models[0]?.id || store.state.profile.defaultModel;
      }
    }
    return discoveryCache;
  }

  refreshDiscovery();

  function broadcast(event) {
    const payload = `data: ${JSON.stringify(event)}\n\n`;
    for (const res of sseClients) {
      try { res.write(payload); } catch { sseClients.delete(res); }
    }
  }

  function findSession(id) {
    return store.state.sessions.find((s) => s.id === id);
  }

  // Wire live agent events -> persistent store + SSE clients
  agents.on('event', (ev) => {
    const session = findSession(ev.sessionId);
    if (!session) return;

    if (ev.type === 'session_id') {
      session.cliSessionId = ev.cliSessionId;
      store.save();
    } else if (ev.type === 'delta') {
      let last = session.messages[session.messages.length - 1];
      if (!last || last.role !== 'assistant' || !last.streaming) {
        last = {
          id: `msg-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
          role: 'assistant',
          author: session.provider === 'codex' ? 'Codex' : session.provider === 'agy' ? 'Antigravity' : 'Claude',
          text: '',
          streaming: true,
          timestamp: new Date().toISOString(),
        };
        session.messages.push(last);
      }
      last.text += ev.text;
      session.updatedAt = new Date().toISOString();
    } else if (ev.type === 'tool_start') {
      const rec = {
        id: ev.toolId,
        toolName: ev.toolName,
        summary: ev.summary,
        status: 'running',
        startedAt: new Date().toISOString(),
      };
      session.toolEvents = [...(session.toolEvents || []).slice(-39), rec];
      session.updatedAt = new Date().toISOString();
    } else if (ev.type === 'tool_end') {
      const list = session.toolEvents || [];
      const found = list.find((t) => t.id === ev.toolId);
      if (found) {
        found.status = ev.ok ? 'done' : 'error';
        found.durationMs = ev.durationMs;
      }
      store.appendAudit({
        sessionId: session.id,
        provider: session.provider,
        tool: found?.toolName || 'tool',
        decision: ev.ok ? 'tool-ok' : 'tool-error',
        summary: found?.summary || 'Tool completed',
        cwd: session.cwd,
      });
    } else if (ev.type === 'approval_request') {
      session.status = 'needs-approval';
      store.state.approvals.unshift(ev.approval);
      store.appendAudit({
        sessionId: session.id,
        provider: session.provider,
        tool: ev.approval.toolName,
        decision: 'approval-requested',
        summary: ev.approval.summary,
        cwd: ev.approval.cwd,
        actionSha256: ev.approval.actionSha256,
      });
    } else if (ev.type === 'usage') {
      const prev = session.tokenUsage || { input: 0, cached: 0, output: 0, reasoning: 0, contextMax: 1_000_000 };
      session.tokenUsage = {
        input: Math.max(prev.input, ev.usage.inputTokens || 0),
        cached: Math.max(prev.cached || 0, ev.usage.cachedInputTokens || 0),
        output: (prev.output || 0) + (ev.usage.outputTokens || 0),
        reasoning: (prev.reasoning || 0) + (ev.usage.reasoningTokens || 0),
        contextMax: ev.usage.contextWindow || prev.contextMax || 1_000_000,
      };
      if (typeof ev.usage.costUsd === 'number') {
        session.costUsd = ev.usage.costUsd;
      }
      store.save();
    } else if (ev.type === 'error') {
      session.messages.push({
        id: `msg-err-${Date.now().toString(36)}`,
        role: 'system',
        author: 'Pong',
        text: ev.message,
        timestamp: new Date().toISOString(),
      });
      session.status = 'error';
      store.save();
    } else if (ev.type === 'turn_done') {
      const last = session.messages[session.messages.length - 1];
      if (last && last.streaming) last.streaming = false;
      if (session.status !== 'error') {
        session.status = ev.cancelled ? 'idle' : 'ready';
      }
      session.branch = readGitBranchQuick(session.cwd) || session.branch;
      session.updatedAt = new Date().toISOString();
      store.save();
    }

    broadcast(ev);
  });

  pty.on('data', (ev) => broadcast({ type: 'terminal_data', ...ev }));
  pty.on('exit', (ev) => broadcast({ type: 'terminal_exit', ...ev }));

  const server = http.createServer(async (req, res) => {
    const origin = req.headers.origin;
    if (!isOriginAllowed(origin)) {
      return sendJson(res, 403, { error: 'Origin rejected' });
    }

    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        ...(origin ? { 'access-control-allow-origin': origin, vary: 'Origin' } : {}),
        'access-control-allow-methods': 'GET, POST, PATCH, DELETE, OPTIONS',
        'access-control-allow-headers': 'content-type, x-pong-token',
      });
      return res.end();
    }

    const parsedUrl = new URL(req.url || '/', 'http://127.0.0.1');
    const pathname = parsedUrl.pathname;
    const reqToken = req.headers['x-pong-token'] || parsedUrl.searchParams.get('token');
    if (reqToken !== token) {
      return sendJson(res, 401, { error: 'Unauthorized' }, origin);
    }

    try {
      // SSE stream
      if (req.method === 'GET' && pathname === '/api/events') {
        res.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache, no-transform',
          connection: 'keep-alive',
          ...(origin ? { 'access-control-allow-origin': origin, vary: 'Origin' } : {}),
        });
        res.write(': connected\n\n');
        sseClients.add(res);
        const keepalive = setInterval(() => {
          try { res.write(': ping\n\n'); } catch { clearInterval(keepalive); sseClients.delete(res); }
        }, 20000);
        req.on('close', () => {
          clearInterval(keepalive);
          sseClients.delete(res);
        });
        return;
      }

      // Bootstrap full state + machine discovery
      if (req.method === 'GET' && pathname === '/api/bootstrap') {
        return sendJson(
          res,
          200,
          {
            state: store.state,
            discovery: discoveryCache,
            auditVerification: store.verifyAudit(),
            runningSessionIds: [...agents.activeRuns.keys()],
          },
          origin,
        );
      }

      if (req.method === 'POST' && pathname === '/api/discover') {
        const discovery = refreshDiscovery();
        return sendJson(res, 200, { discovery }, origin);
      }

      if (req.method === 'GET' && pathname === '/api/cli-sessions') {
        const resumableSessions = discoverResumableCliSessions(35);
        if (discoveryCache) discoveryCache.resumableSessions = resumableSessions;
        return sendJson(res, 200, { sessions: resumableSessions }, origin);
      }

      // Profile & Onboarding settings
      if (req.method === 'PATCH' && pathname === '/api/profile') {
        const body = await readJsonBody(req);
        store.state.profile = { ...store.state.profile, ...body };
        store.save();
        if (body.providerPaths) refreshDiscovery();
        broadcast({ type: 'state_sync' });
        return sendJson(res, 200, { profile: store.state.profile, discovery: discoveryCache }, origin);
      }

      // Projects CRUD & native folder picker
      if (req.method === 'POST' && pathname === '/api/projects/pick') {
        if (!pickFolder) {
          return sendJson(res, 400, { error: 'Native folder picker is only available inside Pong.app.' }, origin);
        }
        const chosen = await pickFolder();
        if (!chosen) return sendJson(res, 200, { cancelled: true }, origin);
        const resolved = path.resolve(chosen);
        const existing = store.state.projects.find((p) => p.path === resolved);
        const branch = readGitBranchQuick(resolved) || undefined;
        const proj = existing || {
          id: `proj-${Buffer.from(resolved).toString('base64url').slice(0, 16)}`,
          name: path.basename(resolved) || resolved,
          path: resolved,
          branch,
          isGitRepo: Boolean(branch),
          addedAt: new Date().toISOString(),
        };
        if (!existing) {
          store.state.projects.push(proj);
          store.save();
          refreshDiscovery();
          broadcast({ type: 'state_sync' });
        }
        return sendJson(res, 200, { project: proj }, origin);
      }

      if (req.method === 'POST' && pathname === '/api/projects') {
        const body = await readJsonBody(req);
        const rawPath = typeof body.path === 'string' ? body.path.trim().replace(/^~(?=\/|$)/, os.homedir()) : '';
        if (!rawPath) return sendJson(res, 400, { error: 'Project path is required.' }, origin);
        const resolved = path.resolve(rawPath);
        if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
          return sendJson(res, 400, { error: `Directory not found: ${resolved}` }, origin);
        }
        const existing = store.state.projects.find((p) => p.path === resolved);
        if (existing) return sendJson(res, 200, { project: existing }, origin);
        const branch = readGitBranchQuick(resolved) || undefined;
        const proj = {
          id: `proj-${Buffer.from(resolved).toString('base64url').slice(0, 16)}`,
          name: (typeof body.name === 'string' && body.name.trim()) || path.basename(resolved) || resolved,
          path: resolved,
          branch,
          isGitRepo: Boolean(branch),
          addedAt: new Date().toISOString(),
        };
        store.state.projects.push(proj);
        store.save();
        refreshDiscovery();
        broadcast({ type: 'state_sync' });
        return sendJson(res, 201, { project: proj }, origin);
      }

      const projDelMatch = /^\/api\/projects\/([^/]+)$/.exec(pathname);
      if (req.method === 'DELETE' && projDelMatch) {
        const id = decodeURIComponent(projDelMatch[1]);
        store.state.projects = store.state.projects.filter((p) => p.id !== id);
        store.save();
        broadcast({ type: 'state_sync' });
        return sendJson(res, 200, { removed: id }, origin);
      }

      // Sessions CRUD (create new real agent or import/resume local CLI session, with optional git worktree)
      if (req.method === 'POST' && pathname === '/api/sessions') {
        const body = await readJsonBody(req);
        const rawCwd = typeof body.cwd === 'string' && body.cwd.trim()
          ? body.cwd.trim().replace(/^~(?=\/|$)/, os.homedir())
          : store.state.projects[0]?.path || os.homedir();
        const resolvedBaseCwd = path.resolve(rawCwd);
        if (!fs.existsSync(resolvedBaseCwd) || !fs.statSync(resolvedBaseCwd).isDirectory()) {
          return sendJson(res, 400, { error: `Working directory not found: ${resolvedBaseCwd}` }, origin);
        }

        // Auto-pin project if not already pinned
        let project = store.state.projects.find((p) => p.path === resolvedBaseCwd);
        if (!project) {
          const baseBranch = readGitBranchQuick(resolvedBaseCwd) || undefined;
          project = {
            id: `proj-${Buffer.from(resolvedBaseCwd).toString('base64url').slice(0, 16)}`,
            name: path.basename(resolvedBaseCwd) || resolvedBaseCwd,
            path: resolvedBaseCwd,
            branch: baseBranch,
            isGitRepo: Boolean(baseBranch),
            addedAt: new Date().toISOString(),
          };
          store.state.projects.push(project);
        }

        let sessionCwd = resolvedBaseCwd;
        let worktreePath;
        let repoRoot;
        let branch = readGitBranchQuick(resolvedBaseCwd) || undefined;

        if (body.isolateWorktree && project.isGitRepo) {
          const wt = createGitWorktree(resolvedBaseCwd, body.branchName, store.dataDir);
          sessionCwd = wt.worktreePath;
          worktreePath = wt.worktreePath;
          repoRoot = wt.repoRoot;
          branch = wt.branch;
        }

        const provider = body.provider || store.state.profile.defaultProvider || 'claude';
        const provInfo = discoveryCache?.providers?.find((p) => p.id === provider);
        const model = body.model || provInfo?.models?.[0]?.id || store.state.profile.defaultModel;
        const contextMax = provInfo?.models?.find((m) => m.id === model)?.contextWindow || 1_000_000;
        const now = new Date().toISOString();

        const session = {
          id: `agent-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
          projectId: project.id,
          projectName: project.name,
          name: (typeof body.name === 'string' && body.name.trim()) || project.name,
          displayTitle: (typeof body.displayTitle === 'string' && body.displayTitle.trim()) || undefined,
          provider,
          cliSessionId: typeof body.cliSessionId === 'string' && body.cliSessionId.trim() ? body.cliSessionId.trim() : undefined,
          model,
          thinkingEffort: body.thinkingEffort || 'medium',
          permissionMode: body.permissionMode || store.state.profile.defaultPermissionMode || 'acceptEdits',
          cwd: sessionCwd,
          worktreePath,
          repoRoot,
          branch,
          backgroundIndex: typeof body.backgroundIndex === 'number' ? body.backgroundIndex : store.state.sessions.length % 80,
          status: 'ready',
          messages: body.initialPreview
            ? [{ id: `msg-import-${Date.now().toString(36)}`, role: 'system', author: 'Pong', text: `Resumed ${provider} session: ${body.initialPreview}`, timestamp: now }]
            : [],
          toolEvents: [],
          tokenUsage: { input: 0, cached: 0, output: 0, reasoning: 0, contextMax },
          createdAt: now,
          updatedAt: now,
        };

        store.state.sessions.unshift(session);
        store.appendAudit({
          sessionId: session.id,
          provider: session.provider,
          tool: 'session_create',
          decision: 'allowed',
          summary: `${worktreePath ? 'Created worktree agent' : 'Created agent'} ${session.name} in ${session.cwd}`,
          cwd: session.cwd,
        });
        broadcast({ type: 'state_sync' });
        return sendJson(res, 201, { session, project }, origin);
      }

      const sessMatch = /^\/api\/sessions\/([^/]+)(?:\/(prompt|cancel|compact|diff|files))?$/.exec(pathname);
      if (sessMatch) {
        const sessionId = decodeURIComponent(sessMatch[1]);
        const sub = sessMatch[2];
        const session = findSession(sessionId);
        if (!session) return sendJson(res, 404, { error: 'Session not found' }, origin);

        if (!sub && req.method === 'PATCH') {
          const body = await readJsonBody(req);
          for (const key of ['displayTitle', 'name', 'model', 'thinkingEffort', 'permissionMode', 'backgroundIndex']) {
            if (body[key] !== undefined) session[key] = body[key];
          }
          session.updatedAt = new Date().toISOString();
          store.save();
          broadcast({ type: 'state_sync' });
          return sendJson(res, 200, { session }, origin);
        }

        if (!sub && req.method === 'DELETE') {
          agents.cancelSession(session.id);
          if (session.worktreePath) {
            removeGitWorktree(session.repoRoot, session.worktreePath);
          }
          store.state.sessions = store.state.sessions.filter((s) => s.id !== session.id);
          store.state.approvals = store.state.approvals.filter((a) => a.sessionId !== session.id);
          store.save();
          broadcast({ type: 'state_sync' });
          return sendJson(res, 200, { deleted: session.id }, origin);
        }

        if (sub === 'prompt' && req.method === 'POST') {
          const body = await readJsonBody(req);
          const text = typeof body.text === 'string' ? body.text.trim() : '';
          if (!text) return sendJson(res, 400, { error: 'Prompt text is required.' }, origin);
          if (agents.isRunning(session.id)) {
            return sendJson(res, 409, { error: 'Session is already running a turn.' }, origin);
          }
          const userMsg = {
            id: `msg-u-${Date.now().toString(36)}`,
            role: 'user',
            author: store.state.profile.userName || 'You',
            text,
            timestamp: new Date().toISOString(),
          };
          session.messages.push(userMsg);
          session.status = 'running';
          session.updatedAt = userMsg.timestamp;
          store.save();
          broadcast({ type: 'state_sync' });

          agents.startTurn({
            session,
            prompt: text,
            providerPaths: store.state.profile.providerPaths || {},
          });
          return sendJson(res, 202, { started: true, message: userMsg }, origin);
        }

        if (sub === 'cancel' && req.method === 'POST') {
          const cancelled = agents.cancelSession(session.id);
          session.status = 'idle';
          store.save();
          broadcast({ type: 'state_sync' });
          return sendJson(res, 200, { cancelled }, origin);
        }

        if (sub === 'compact' && req.method === 'POST') {
          if (agents.isRunning(session.id)) {
            return sendJson(res, 409, { error: 'Wait for current turn to finish before compacting.' }, origin);
          }
          session.status = 'running';
          store.save();
          broadcast({ type: 'state_sync' });
          agents.startTurn({
            session,
            prompt: session.provider === 'claude' ? '/compact' : 'Summarize our work so far concisely to compact context.',
            providerPaths: store.state.profile.providerPaths || {},
          });
          return sendJson(res, 202, { compacting: true }, origin);
        }

        if (sub === 'diff' && req.method === 'GET') {
          return sendJson(res, 200, getGitDiff(session.cwd), origin);
        }

        if (sub === 'files' && req.method === 'GET') {
          const q = parsedUrl.searchParams.get('q') || '';
          return sendJson(res, 200, { files: listWorkspaceFiles(session.cwd, q, 30) }, origin);
        }
      }

      // Live mid-turn approval response
      const aprMatch = /^\/api\/approvals\/([^/]+)\/respond$/.exec(pathname);
      if (req.method === 'POST' && aprMatch) {
        const approvalId = decodeURIComponent(aprMatch[1]);
        const body = await readJsonBody(req);
        const decision = body.decision === 'allow' || body.decision === 'allow-session' ? body.decision : 'deny';
        const note = typeof body.note === 'string' ? body.note.trim() : undefined;
        const card = store.state.approvals.find((a) => a.id === approvalId);
        if (!card) return sendJson(res, 404, { error: 'Approval card not found' }, origin);

        const delivered = agents.respondToApproval(approvalId, decision, note);
        card.status = decision === 'deny' ? 'denied' : 'approved';
        card.resolvedAt = new Date().toISOString();
        if (note) card.responseNote = note;

        const session = findSession(card.sessionId);
        if (session && session.status === 'needs-approval') {
          session.status = agents.isRunning(session.id) ? 'running' : 'ready';
        }
        store.appendAudit({
          sessionId: card.sessionId,
          provider: card.provider,
          tool: card.toolName,
          decision: decision === 'deny' ? 'denied' : 'approved',
          summary: `${decision === 'deny' ? 'Denied' : 'Approved'}: ${card.summary}`,
          cwd: card.cwd,
          actionSha256: card.actionSha256,
          note,
        });
        broadcast({ type: 'state_sync' });
        return sendJson(res, 200, { approval: card, delivered }, origin);
      }

      // MCP management & live real probing
      if (req.method === 'POST' && pathname === '/api/mcp/test') {
        const body = await readJsonBody(req);
        const result = await probeMcpServer(body.server || body);
        return sendJson(res, 200, result, origin);
      }

      if (req.method === 'POST' && pathname === '/api/mcp') {
        const body = await readJsonBody(req);
        const name = typeof body.name === 'string' ? body.name.trim() : '';
        const endpointOrCommand = typeof body.endpointOrCommand === 'string' ? body.endpointOrCommand.trim() : '';
        const transport = body.transport === 'stdio' ? 'stdio' : 'http';
        if (!name || !endpointOrCommand) {
          return sendJson(res, 400, { error: 'Name and endpoint or command are required.' }, origin);
        }
        const serverRec = {
          id: `mcp-custom-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${Date.now().toString(36)}`,
          name,
          source: 'pong',
          transport,
          endpointOrCommand,
          enabled: true,
        };
        store.state.customMcpServers.push(serverRec);
        store.save();
        broadcast({ type: 'state_sync' });
        return sendJson(res, 201, { server: serverRec }, origin);
      }

      if (req.method === 'POST' && pathname === '/api/mcp/toggle') {
        const body = await readJsonBody(req);
        const id = String(body.id || '');
        const enabled = Boolean(body.enabled);
        const custom = store.state.customMcpServers.find((s) => s.id === id);
        if (custom) {
          custom.enabled = enabled;
        } else {
          const set = new Set(store.state.disabledMcpIds || []);
          if (enabled) set.delete(id);
          else set.add(id);
          store.state.disabledMcpIds = [...set];
        }
        store.save();
        broadcast({ type: 'state_sync' });
        return sendJson(res, 200, { ok: true }, origin);
      }

      const mcpDelMatch = /^\/api\/mcp\/([^/]+)$/.exec(pathname);
      if (req.method === 'DELETE' && mcpDelMatch) {
        const id = decodeURIComponent(mcpDelMatch[1]);
        store.state.customMcpServers = store.state.customMcpServers.filter((s) => s.id !== id);
        store.save();
        broadcast({ type: 'state_sync' });
        return sendJson(res, 200, { removed: id }, origin);
      }

      // Interactive PTY Terminal routes
      if (req.method === 'POST' && pathname === '/api/terminal/open') {
        const body = await readJsonBody(req);
        const term = pty.open({ cwd: body.cwd, cols: body.cols || 100, rows: body.rows || 28 });
        return sendJson(res, 201, term, origin);
      }

      const termMatch = /^\/api\/terminal\/([^/]+)(?:\/(write|resize))?$/.exec(pathname);
      if (termMatch) {
        const termId = decodeURIComponent(termMatch[1]);
        const action = termMatch[2];
        if (action === 'write' && req.method === 'POST') {
          const body = await readJsonBody(req);
          const ok = pty.write(termId, body.data || '');
          return sendJson(res, 200, { ok }, origin);
        }
        if (action === 'resize' && req.method === 'POST') {
          const body = await readJsonBody(req);
          const ok = pty.resize(termId, Number(body.cols) || 100, Number(body.rows) || 28);
          return sendJson(res, 200, { ok }, origin);
        }
        if (!action && req.method === 'DELETE') {
          const ok = pty.close(termId);
          return sendJson(res, 200, { ok }, origin);
        }
      }

      if (req.method === 'GET' && pathname === '/api/audit/verify') {
        return sendJson(res, 200, store.verifyAudit(), origin);
      }

      return sendJson(res, 404, { error: 'Not found' }, origin);
    } catch (err) {
      return sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) }, origin);
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port ?? 0, '127.0.0.1', resolve);
  });

  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const url = `http://127.0.0.1:${port}`;

  return {
    port,
    url,
    token,
    store,
    agents,
    pty,
    close: () =>
      new Promise((resolve) => {
        agents.shutdownAll();
        pty.closeAll();
        for (const c of sseClients) {
          try { c.end(); } catch {}
        }
        sseClients.clear();
        server.close(() => resolve());
      }),
  };
}

module.exports = { startPongDaemon };
