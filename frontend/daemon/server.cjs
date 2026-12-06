// Pong local loopback daemon (pongd): pure Node HTTP + SSE server shared by both
// Electron Pong.app and localhost Vite dev, guarded by per-launch X-Pong-Token + Origin allowlist.
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { AgentProcessManager } = require('./agentAdapters.cjs');
const { LocalAnalyticsService, isUnsafeOrAncestorOfIcloud } = require('./analytics.cjs');
const { scanDeviceActivity } = require('./deviceScan.cjs');
const {
  discoverLocalMcpServers,
  discoverLocalProjects,
  discoverProviders,
  discoverResumableCliSessions,
  isUnsafeIcloudPath,
  probeMcpServer,
  readGitBranchQuick,
  redactCommandString,
  sanitizeEndpoint,
} = require('./discovery.cjs');
const { PtyManager } = require('./ptyManager.cjs');
const { PongStateStore, makeProjectId } = require('./stateStore.cjs');
const {
  createGitWorktreeAsync,
  getGitDiffAsync,
  isWorktreeDirty,
  listWorkspaceFiles,
  removeGitWorktree,
} = require('./workspaceOps.cjs');

const MAX_BODY_BYTES = 2 * 1024 * 1024;
const MAX_SSE_BACKLOG_BYTES = 512 * 1024;
const DEFAULT_ALLOWED_ORIGIN_RE = /^(pong:\/\/app|https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?)$/i;

const VALID_PROVIDERS = new Set(['claude', 'codex', 'agy']);
const VALID_PERMISSION_MODES = new Set(['ask', 'acceptEdits', 'plan', 'auto', 'bypass']);
const VALID_EFFORTS = new Set(['off', 'low', 'medium', 'high', 'max']);

function tokensEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function createHttpError(status, message, code) {
  const err = new Error(message);
  err.status = status;
  if (code) err.code = code;
  return err;
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(createHttpError(413, 'Request body too large.'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) return resolve({});
      let parsed;
      try {
        parsed = JSON.parse(raw);
      } catch {
        return reject(createHttpError(400, 'Invalid JSON body.'));
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return reject(createHttpError(400, 'Request body must be a JSON object.'));
      }
      resolve(parsed);
    });
    req.on('error', reject);
  });
}

function validatePermissionForProvider(provider, permissionMode) {
  if (!VALID_PERMISSION_MODES.has(permissionMode)) {
    throw createHttpError(400, `Unsupported permission mode: ${permissionMode}`);
  }
  if (provider === 'agy' && permissionMode === 'ask') {
    throw createHttpError(400, 'Antigravity CLI does not support interactive "Ask every tool" approvals. Choose Plan, Accept edits, Auto, or Full access.');
  }
}

function validateCliSessionId(raw) {
  if (raw === undefined || raw === null || raw === '') return undefined;
  if (typeof raw !== 'string') throw createHttpError(400, 'cliSessionId must be a string.');
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (trimmed.startsWith('-') || /[\r\n\0]/.test(trimmed)) {
    throw createHttpError(400, 'Invalid cliSessionId.');
  }
  return trimmed;
}

/**
 * Starts the local pongd server on 127.0.0.1.
 * Returns `{ port, url, token, close(), store, agents, pty }`.
 */
async function startPongDaemon(options = {}) {
  const token = options.token || crypto.randomBytes(24).toString('hex');
  const store = new PongStateStore(options.dataDir);
  if (!options.skipLock) {
    const lock = store.acquireLock(0);
    if (!lock.acquired) {
      throw new Error(`Another Pong daemon (PID ${lock.owner?.pid}) is already using ${store.dataDir}.`);
    }
  }

  const allowedOriginSet = Array.isArray(options.allowedOrigins) && options.allowedOrigins.length > 0
    ? new Set(options.allowedOrigins.map((o) => String(o).toLowerCase()))
    : null;

  function isOriginAllowed(origin) {
    if (!origin) return true;
    if (allowedOriginSet) return allowedOriginSet.has(origin.toLowerCase());
    return DEFAULT_ALLOWED_ORIGIN_RE.test(origin);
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

  const agents = new AgentProcessManager();
  const analytics = new LocalAnalyticsService({ homeDir: options.homeDir });
  const pty = new PtyManager();
  const pickFolder = options.pickFolder || null;
  const skipAutoDiscovery = Boolean(options.skipAutoDiscovery);
  /** @type {Set<{ res: import('node:http').ServerResponse, clientId: string }>} */
  const sseClients = new Set();

  let discoveryCache = null;

  function refreshDiscovery({ includeResumable = false } = {}) {
    const pinnedPaths = store.state.projects.map((p) => p.path);
    const providers = skipAutoDiscovery ? [] : discoverProviders(store.state.profile.providerPaths || {});
    const discoveredProjects = skipAutoDiscovery ? [] : discoverLocalProjects(pinnedPaths);
    const allProjectPaths = [...new Set([...pinnedPaths, ...discoveredProjects.map((p) => p.path)])];
    const discoveredMcpServers = skipAutoDiscovery ? [] : discoverLocalMcpServers(allProjectPaths);
    const resumableSessions = !skipAutoDiscovery && includeResumable
      ? discoverResumableCliSessions(35)
      : (discoveryCache?.resumableSessions || []);
    discoveryCache = {
      providers,
      discoveredProjects,
      discoveredMcpServers,
      resumableSessions,
      hasNativePty: pty.hasNativePty(),
      homeDir: options.homeDir || os.homedir(),
    };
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

  // Startup discovery intentionally skips scanning other CLI transcripts until the user opens Resume.
  refreshDiscovery({ includeResumable: false });

  function safeSave() {
    try {
      store.save();
    } catch (err) {
      // Surface persistence failure without crashing the daemon event loop
      console.error('[pongd] Failed to save state:', err instanceof Error ? err.message : err);
    }
  }

  function broadcast(event) {
    const payload = `data: ${JSON.stringify(event)}\n\n`;
    for (const client of [...sseClients]) {
      const { res } = client;
      if (res.writableEnded || res.destroyed || res.writableLength > MAX_SSE_BACKLOG_BYTES) {
        sseClients.delete(client);
        try { res.end(); } catch {}
        continue;
      }
      try {
        res.write(payload);
      } catch {
        sseClients.delete(client);
      }
    }
  }

  function findSession(id) {
    return store.state.sessions.find((s) => s.id === id);
  }

  function hasPendingApprovalsForSession(sessionId) {
    return store.state.approvals.some((a) => a.sessionId === sessionId && a.status === 'pending');
  }

  // Wire live agent events -> persistent store + SSE clients
  agents.on('event', (ev) => {
    const session = findSession(ev.sessionId);
    if (!session) return;

    if (ev.type === 'session_id') {
      if (session.cliSessionId !== ev.cliSessionId) {
        session.cliSessionId = ev.cliSessionId;
        safeSave();
      }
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
      const list = session.toolEvents || [];
      const existingIdx = list.findIndex((t) => t.id === ev.toolId);
      if (existingIdx !== -1) {
        list[existingIdx] = {
          ...list[existingIdx],
          toolName: ev.toolName || list[existingIdx].toolName,
          summary: ev.summary || list[existingIdx].summary,
        };
      } else {
        const rec = {
          id: ev.toolId,
          toolName: ev.toolName,
          summary: ev.summary,
          status: 'running',
          startedAt: new Date().toISOString(),
        };
        session.toolEvents = [...list.slice(-39), rec];
      }
      session.updatedAt = new Date().toISOString();
    } else if (ev.type === 'tool_end') {
      const list = session.toolEvents || [];
      const found = list.find((t) => t.id === ev.toolId);
      if (found) {
        found.status = ev.ok ? 'done' : 'error';
        found.durationMs = ev.durationMs;
      }
      try {
        store.appendAudit({
          sessionId: session.id,
          provider: session.provider,
          tool: found?.toolName || 'tool',
          decision: ev.ok ? 'tool-ok' : 'tool-error',
          summary: found?.summary || 'Tool completed',
          cwd: session.cwd,
        });
      } catch (err) {
        console.error('[pongd] Audit write failed:', err);
      }
    } else if (ev.type === 'approval_request') {
      session.status = 'needs-approval';
      store.state.approvals.unshift(ev.approval);
      try {
        store.appendAudit({
          sessionId: session.id,
          provider: session.provider,
          tool: ev.approval.toolName,
          decision: 'approval-requested',
          summary: ev.approval.summary,
          cwd: ev.approval.cwd,
          actionSha256: ev.approval.actionSha256,
        });
      } catch (err) {
        console.error('[pongd] Audit write failed:', err);
      }
    } else if (ev.type === 'approval_auto_allowed') {
      try {
        store.appendAudit({
          sessionId: session.id,
          provider: session.provider,
          tool: ev.toolName,
          decision: 'auto-allowed',
          summary: `Session-allowed safe tool: ${ev.summary}`,
          cwd: ev.cwd,
          actionSha256: ev.actionSha256,
        });
      } catch (err) {
        console.error('[pongd] Audit write failed:', err);
      }
    } else if (ev.type === 'approval_resolved') {
      const card = store.state.approvals.find((a) => a.id === ev.approvalId);
      if (card && card.status === 'pending') {
        card.status = 'denied';
        card.resolvedAt = new Date().toISOString();
        card.responseNote =
          ev.reason === 'timeout'
            ? 'Approval request timed out.'
            : ev.reason === 'withdrawn'
              ? 'Withdrawn by CLI.'
              : ev.reason === 'cancelled'
                ? 'Cancelled before approval.'
                : 'Expired when turn ended.';
        try {
          store.appendAudit({
            sessionId: card.sessionId,
            provider: card.provider,
            tool: card.toolName,
            decision: 'expired',
            summary: `Expired (${ev.reason}): ${card.summary}`,
            cwd: card.cwd,
            actionSha256: card.actionSha256,
            note: card.responseNote,
          });
        } catch (err) {
          console.error('[pongd] Audit write failed:', err);
        }
      }
      if (session.status === 'needs-approval' && !hasPendingApprovalsForSession(session.id)) {
        session.status = agents.isRunning(session.id) ? 'running' : 'ready';
      }
      safeSave();
      broadcast({ type: 'state_sync' });
      return;
    } else if (ev.type === 'usage') {
      const prev = session.tokenUsage || { input: 0, cached: 0, output: 0, reasoning: 0, contextMax: 1_000_000 };
      const u = ev.usage || {};
      const nextInput = u.inputTokens !== undefined ? Math.max(0, Number(u.inputTokens) || 0) : prev.input;
      const nextCached = u.cachedInputTokens !== undefined ? Math.max(0, Number(u.cachedInputTokens) || 0) : prev.cached;
      let nextOutput = prev.output || 0;
      let nextReasoning = prev.reasoning || 0;
      if (u.isTotalSnapshot) {
        nextOutput = Math.max(0, Number(u.outputTokens) || 0);
        nextReasoning = Math.max(0, Number(u.reasoningTokens) || 0);
      } else if (!u.contextOnly) {
        nextOutput += Math.max(0, Number(u.outputTokens) || 0);
        nextReasoning += Math.max(0, Number(u.reasoningTokens) || 0);
      }
      session.tokenUsage = {
        input: u.compacted ? Math.min(nextInput, Math.round(prev.input * 0.45)) : nextInput,
        cached: u.compacted ? Math.min(nextCached, Math.round(prev.cached * 0.45)) : nextCached,
        output: nextOutput,
        reasoning: nextReasoning,
        contextMax: u.contextWindow || prev.contextMax || 1_000_000,
      };
      if (typeof u.costUsd === 'number') {
        session.costUsd = u.costUsd;
      }
      safeSave();
    } else if (ev.type === 'error') {
      // Finalize any open streaming assistant message BEFORE appending the system error
      for (const m of session.messages) {
        if (m.streaming) m.streaming = false;
      }
      session.messages.push({
        id: `msg-err-${Date.now().toString(36)}`,
        role: 'system',
        author: 'Pong',
        text: ev.message,
        timestamp: new Date().toISOString(),
      });
      session.status = 'error';
      safeSave();
    } else if (ev.type === 'turn_done') {
      for (const m of session.messages) {
        if (m.streaming) m.streaming = false;
      }
      if (ev.compacted && session.tokenUsage) {
        session.tokenUsage = {
          ...session.tokenUsage,
          input: Math.round((session.tokenUsage.input || 0) * 0.35),
          cached: Math.round((session.tokenUsage.cached || 0) * 0.35),
        };
      }
      if (session.status !== 'error') {
        session.status = ev.cancelled ? 'idle' : 'ready';
      }
      session.branch = readGitBranchQuick(session.cwd) || session.branch;
      session.updatedAt = new Date().toISOString();
      analytics.invalidate();
      safeSave();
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
        'access-control-allow-headers': 'content-type, x-pong-token, x-pong-client-id',
      });
      return res.end();
    }

    let parsedUrl;
    try {
      parsedUrl = new URL(req.url || '/', 'http://127.0.0.1');
    } catch {
      return sendJson(res, 400, { error: 'Malformed request URL.' }, origin);
    }
    const pathname = parsedUrl.pathname;

    // Query-string token is accepted ONLY for EventSource (GET /api/events); REST requires X-Pong-Token header.
    const isSseRoute = req.method === 'GET' && pathname === '/api/events';
    const headerToken = typeof req.headers['x-pong-token'] === 'string' ? req.headers['x-pong-token'] : '';
    const queryToken = isSseRoute ? (parsedUrl.searchParams.get('token') || '') : '';
    const reqToken = headerToken || queryToken;
    if (!tokensEqual(reqToken, token)) {
      return sendJson(res, 401, { error: 'Unauthorized' }, origin);
    }

    try {
      // SSE stream
      if (isSseRoute) {
        const clientId = parsedUrl.searchParams.get('clientId') || `sse-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
        res.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache, no-transform',
          connection: 'keep-alive',
          ...(origin ? { 'access-control-allow-origin': origin, vary: 'Origin' } : {}),
        });
        res.write(': connected\n\n');
        const client = { res, clientId };
        sseClients.add(client);
        const keepalive = setInterval(() => {
          if (res.writableEnded || res.destroyed) {
            clearInterval(keepalive);
            sseClients.delete(client);
            return;
          }
          try { res.write(': ping\n\n'); } catch { clearInterval(keepalive); sseClients.delete(client); }
        }, 20000);
        req.on('close', () => {
          clearInterval(keepalive);
          sseClients.delete(client);
          // Reclaim any PTY shells owned by this renderer tab if it crashed or reloaded
          const stillHasOwner = [...sseClients].some((c) => c.clientId === clientId);
          if (!stillHasOwner) {
            pty.closeByOwner(clientId);
          }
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
            ...(store.corruptBackupPath ? { corruptBackupPath: store.corruptBackupPath } : {}),
          },
          origin,
        );
      }

      if (req.method === 'POST' && pathname === '/api/discover') {
        const discovery = refreshDiscovery({ includeResumable: false });
        analytics.invalidate();
        return sendJson(res, 200, { discovery }, origin);
      }

      if (req.method === 'GET' && pathname === '/api/analytics') {
        const force = parsedUrl.searchParams.get('refresh') === 'true';
        const data = await analytics.compute({ state: store.state, discovery: discoveryCache, force });
        return sendJson(res, 200, data, origin);
      }

      if (req.method === 'GET' && pathname === '/api/device/scan') {
        const scan = await scanDeviceActivity({
          state: store.state,
          discovery: discoveryCache,
          ownPids: agents.getActivePids(),
          ownPort: typeof server.address() === 'object' && server.address() ? server.address().port : 0,
          homeDir: options.homeDir || os.homedir(),
          skipProcessScan: skipAutoDiscovery,
        });
        if (discoveryCache && scan.recentSessions.length > 0) {
          discoveryCache.resumableSessions = scan.recentSessions.map((s) => ({
            provider: s.provider,
            cliSessionId: s.cliSessionId,
            cwd: s.cwd,
            projectName: s.projectName,
            title: s.title,
            preview: s.preview,
            updatedAt: s.updatedAt,
          }));
        }
        return sendJson(res, 200, scan, origin);
      }

      if (req.method === 'POST' && pathname === '/api/device/fold') {
        const body = await readJsonBody(req);
        const rawRepoPaths = Array.isArray(body.repoPaths) ? body.repoPaths : [];
        const rawSessions = Array.isArray(body.sessions) ? body.sessions : [];
        const homeDir = options.homeDir || os.homedir();
        const canonicalPath = (p) => {
          const abs = path.resolve(String(p || '').trim().replace(/^~(?=\/|$)/, homeDir));
          try {
            return fs.realpathSync.native ? fs.realpathSync.native(abs) : fs.realpathSync(abs);
          } catch {
            return abs;
          }
        };
        const pathKey = (p) => (process.platform === 'darwin' || process.platform === 'win32' ? p.toLowerCase() : p);

        const existingProjKeys = new Set(store.state.projects.map((p) => pathKey(canonicalPath(p.path))));
        const existingCliKeys = new Set(
          store.state.sessions.filter((s) => s.cliSessionId).map((s) => `${s.provider}:${s.cliSessionId}`),
        );
        const existingCwdProvKeys = new Set(
          store.state.sessions.map((s) => `${s.provider}:${pathKey(canonicalPath(s.cwd))}`),
        );
        const existingExternalPids = new Set(
          store.state.sessions.map((s) => s.externalPid).filter((p) => typeof p === 'number'),
        );

        let foldedRepos = 0;
        let skippedRepos = 0;
        let foldedSessions = 0;
        let skippedSessions = 0;
        let firstSessionId = null;
        const touchedProjectPaths = new Set();

        const ensureProject = (dirPath) => {
          const real = canonicalPath(dirPath);
          if (isUnsafeOrAncestorOfIcloud(real, homeDir)) return null;
          if (!fs.existsSync(real) || !fs.statSync(real).isDirectory()) return null;
          const k = pathKey(real);
          const found = store.state.projects.find((p) => pathKey(canonicalPath(p.path)) === k);
          if (found) {
            touchedProjectPaths.add(found.path);
            return { project: found, added: false };
          }
          const branch = readGitBranchQuick(real, homeDir) || undefined;
          const proj = {
            id: makeProjectId(real),
            name: path.basename(real) || real,
            path: real,
            branch,
            isGitRepo: Boolean(branch),
            addedAt: new Date().toISOString(),
          };
          store.state.projects.push(proj);
          existingProjKeys.add(k);
          touchedProjectPaths.add(proj.path);
          return { project: proj, added: true };
        };

        for (const rawPath of rawRepoPaths.slice(0, 40)) {
          if (typeof rawPath !== 'string' || !rawPath.trim()) continue;
          const resProj = ensureProject(rawPath);
          if (!resProj) continue;
          if (resProj.added) foldedRepos += 1;
          else skippedRepos += 1;
        }

        const usedBgIndices = new Set(store.state.sessions.map((s) => s.backgroundIndex));
        let nextBg = 1;
        const pickNextBg = () => {
          for (let tries = 0; tries < 80; tries += 1) {
            const idx = ((nextBg - 1 + tries) % 80) + 1;
            if (!usedBgIndices.has(idx)) {
              usedBgIndices.add(idx);
              nextBg = (idx % 80) + 1;
              return idx;
            }
          }
          return (store.state.sessions.length % 80) + 1;
        };

        for (const item of rawSessions.slice(0, 25)) {
          if (!item || typeof item !== 'object') continue;
          const provider = VALID_PROVIDERS.has(item.provider) ? item.provider : store.state.profile.defaultProvider || 'claude';
          const rawCwd = typeof item.cwd === 'string' ? item.cwd.trim() : '';
          if (!rawCwd) continue;
          const realCwd = canonicalPath(rawCwd);
          if (isUnsafeOrAncestorOfIcloud(realCwd, homeDir)) continue;
          if (!fs.existsSync(realCwd) || !fs.statSync(realCwd).isDirectory()) continue;

          let cliSessionId;
          try {
            cliSessionId = validateCliSessionId(item.cliSessionId);
          } catch {
            continue;
          }

          const externalPid =
            typeof item.livePid === 'number' && Number.isInteger(item.livePid) && item.livePid > 1
              ? item.livePid
              : undefined;

          const cwdKey = pathKey(realCwd);
          if (cliSessionId && existingCliKeys.has(`${provider}:${cliSessionId}`)) {
            skippedSessions += 1;
            continue;
          }
          if (!cliSessionId && externalPid && existingExternalPids.has(externalPid)) {
            skippedSessions += 1;
            continue;
          }
          if (!cliSessionId && !externalPid && existingCwdProvKeys.has(`${provider}:${cwdKey}`)) {
            skippedSessions += 1;
            continue;
          }

          const ownerPath = typeof item.repoRoot === 'string' && item.repoRoot.trim() ? item.repoRoot : realCwd;
          const projRes = ensureProject(ownerPath);
          if (!projRes) continue;
          if (projRes.added) foldedRepos += 1;

          const provInfo = discoveryCache?.providers?.find((p) => p.id === provider);
          const model =
            (store.state.profile.defaultProvider === provider && store.state.profile.defaultModel) ||
            provInfo?.models?.[0]?.id ||
            store.state.profile.defaultModel;
          const contextMax = provInfo?.models?.find((m) => m.id === model)?.contextWindow || 1_000_000;
          // Never silently loosen "ask" to "acceptEdits" for agy; fold read-only as "plan" instead
          const permMode =
            provider === 'agy' && store.state.profile.defaultPermissionMode === 'ask'
              ? 'plan'
              : (store.state.profile.defaultPermissionMode || 'acceptEdits');
          const branch = readGitBranchQuick(realCwd, homeDir) || projRes.project.branch || undefined;
          const now = new Date().toISOString();
          const title = (typeof item.title === 'string' && item.title.trim()) || projRes.project.name;
          const rawPreview = typeof item.preview === 'string' ? item.preview.trim() : '';
          const preview = rawPreview ? redactCommandString(rawPreview) : '';

          const session = {
            id: `agent-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
            projectId: projRes.project.id,
            projectName: projRes.project.name,
            name: title,
            displayTitle: title,
            provider,
            cliSessionId,
            ...(externalPid ? { externalPid } : {}),
            model,
            thinkingEffort: 'medium',
            permissionMode: permMode,
            cwd: realCwd,
            branch,
            backgroundIndex: pickNextBg(),
            status: 'ready',
            messages: [
              {
                id: `msg-fold-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
                role: 'system',
                author: 'Pong',
                text: cliSessionId
                  ? `Folded ${provider} thread (${cliSessionId.slice(0, 10)}) from this device${preview ? `: ${preview}` : '.'}`
                  : `Folded running ${provider} workspace from this device${preview ? `: ${preview}` : '.'}`,
                timestamp: now,
              },
            ],
            toolEvents: [],
            tokenUsage: { input: 0, cached: 0, output: 0, reasoning: 0, contextMax },
            createdAt: now,
            updatedAt: now,
          };

          store.state.sessions.unshift(session);
          if (cliSessionId) existingCliKeys.add(`${provider}:${cliSessionId}`);
          if (externalPid) existingExternalPids.add(externalPid);
          existingCwdProvKeys.add(`${provider}:${cwdKey}`);
          foldedSessions += 1;
          if (!firstSessionId) firstSessionId = session.id;
        }

        if (foldedRepos > 0 || foldedSessions > 0) {
          store.appendAudit({
            sessionId: firstSessionId || 'device-fold',
            provider: store.state.profile.defaultProvider || 'claude',
            tool: 'device_fold',
            decision: 'allowed',
            summary: `Folded ${foldedRepos} repos and ${foldedSessions} sessions from local device`,
            cwd: store.state.projects[0]?.path || homeDir,
          });
          refreshDiscovery({ includeResumable: false });
          analytics.invalidate();
          broadcast({ type: 'state_sync' });
        }

        return sendJson(
          res,
          200,
          {
            foldedRepos,
            foldedSessions,
            skippedRepos,
            skippedSessions,
            firstSessionId,
            foldedProjectPaths: [...touchedProjectPaths],
          },
          origin,
        );
      }

      if (req.method === 'GET' && pathname === '/api/cli-sessions') {
        const resumableSessions = discoverResumableCliSessions(35);
        if (discoveryCache) discoveryCache.resumableSessions = resumableSessions;
        return sendJson(res, 200, { sessions: resumableSessions }, origin);
      }

      // Profile & Onboarding settings
      if (req.method === 'PATCH' && pathname === '/api/profile') {
        const body = await readJsonBody(req);
        const nextProfile = { ...store.state.profile };
        if (typeof body.userName === 'string') nextProfile.userName = body.userName;
        if (typeof body.userEmail === 'string') nextProfile.userEmail = body.userEmail;
        if (typeof body.onboardingCompleted === 'boolean') nextProfile.onboardingCompleted = body.onboardingCompleted;
        if (body.defaultProvider !== undefined) {
          if (!VALID_PROVIDERS.has(body.defaultProvider)) {
            return sendJson(res, 400, { error: `Invalid provider: ${body.defaultProvider}` }, origin);
          }
          nextProfile.defaultProvider = body.defaultProvider;
        }
        if (typeof body.defaultModel === 'string' && body.defaultModel.trim()) {
          nextProfile.defaultModel = body.defaultModel.trim();
        }
        if (body.defaultPermissionMode !== undefined) {
          validatePermissionForProvider(nextProfile.defaultProvider, body.defaultPermissionMode);
          nextProfile.defaultPermissionMode = body.defaultPermissionMode;
        }
        if (body.providerPaths && typeof body.providerPaths === 'object' && !Array.isArray(body.providerPaths)) {
          const cleanPaths = {};
          for (const k of ['claude', 'codex', 'agy']) {
            if (typeof body.providerPaths[k] === 'string' && body.providerPaths[k].trim()) {
              cleanPaths[k] = body.providerPaths[k].trim();
            }
          }
          nextProfile.providerPaths = cleanPaths;
        }
        store.state.profile = nextProfile;
        store.save();
        if (body.providerPaths) refreshDiscovery({ includeResumable: false });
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
        const projId = makeProjectId(resolved);
        const existing = store.state.projects.find((p) => p.id === projId || p.path === resolved);
        const branch = readGitBranchQuick(resolved) || undefined;
        const proj = existing || {
          id: projId,
          name: path.basename(resolved) || resolved,
          path: resolved,
          branch,
          isGitRepo: Boolean(branch),
          addedAt: new Date().toISOString(),
        };
        if (!existing) {
          store.state.projects.push(proj);
          store.save();
          refreshDiscovery({ includeResumable: false });
          analytics.invalidate();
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
        const projId = makeProjectId(resolved);
        const existing = store.state.projects.find((p) => p.id === projId || p.path === resolved);
        if (existing) return sendJson(res, 200, { project: existing }, origin);
        const branch = readGitBranchQuick(resolved) || undefined;
        const proj = {
          id: projId,
          name: (typeof body.name === 'string' && body.name.trim()) || path.basename(resolved) || resolved,
          path: resolved,
          branch,
          isGitRepo: Boolean(branch),
          addedAt: new Date().toISOString(),
        };
        store.state.projects.push(proj);
        store.save();
        refreshDiscovery({ includeResumable: false });
        analytics.invalidate();
        broadcast({ type: 'state_sync' });
        return sendJson(res, 201, { project: proj }, origin);
      }

      const projDelMatch = /^\/api\/projects\/([^/]+)$/.exec(pathname);
      if (req.method === 'DELETE' && projDelMatch) {
        const id = decodeURIComponent(projDelMatch[1]);
        store.state.projects = store.state.projects.filter((p) => p.id !== id);
        store.save();
        refreshDiscovery({ includeResumable: false });
        analytics.invalidate();
        broadcast({ type: 'state_sync' });
        return sendJson(res, 200, { removed: id }, origin);
      }

      // Sessions CRUD (create new real agent or import/resume local CLI session, with optional git worktree)
      if (req.method === 'POST' && pathname === '/api/sessions') {
        const body = await readJsonBody(req);
        const provider = body.provider || store.state.profile.defaultProvider || 'claude';
        if (!VALID_PROVIDERS.has(provider)) {
          return sendJson(res, 400, { error: `Unsupported provider: ${provider}` }, origin);
        }
        const defaultPermForProvider =
          provider === 'agy' && store.state.profile.defaultPermissionMode === 'ask'
            ? 'acceptEdits'
            : (store.state.profile.defaultPermissionMode || 'acceptEdits');
        const permissionMode = body.permissionMode || defaultPermForProvider;
        validatePermissionForProvider(provider, permissionMode);

        const thinkingEffort = body.thinkingEffort || 'medium';
        if (!VALID_EFFORTS.has(thinkingEffort)) {
          return sendJson(res, 400, { error: `Invalid thinkingEffort: ${thinkingEffort}` }, origin);
        }
        const cliSessionId = validateCliSessionId(body.cliSessionId);

        const rawCwd = typeof body.cwd === 'string' && body.cwd.trim()
          ? body.cwd.trim().replace(/^~(?=\/|$)/, os.homedir())
          : store.state.projects[0]?.path || os.homedir();
        const resolvedBaseCwd = path.resolve(rawCwd);
        if (!fs.existsSync(resolvedBaseCwd) || !fs.statSync(resolvedBaseCwd).isDirectory()) {
          return sendJson(res, 400, { error: `Working directory not found: ${resolvedBaseCwd}` }, origin);
        }

        // Deduplicate resumed CLI thread if already open in Pong
        if (cliSessionId) {
          const existingThread = store.state.sessions.find((s) => s.provider === provider && s.cliSessionId === cliSessionId);
          if (existingThread) {
            return sendJson(res, 200, { session: existingThread, existing: true }, origin);
          }
        }

        let sessionCwd = resolvedBaseCwd;
        let worktreePath;
        let repoRoot;
        let branch = readGitBranchQuick(resolvedBaseCwd) || undefined;

        if (body.isolateWorktree) {
          try {
            const wt = await createGitWorktreeAsync(resolvedBaseCwd, body.branchName, store.dataDir);
            sessionCwd = wt.worktreePath;
            worktreePath = wt.worktreePath;
            repoRoot = wt.repoRoot;
            branch = wt.branch;
          } catch (wtErr) {
            return sendJson(
              res,
              400,
              { error: `Git worktree isolation requires a valid git repository: ${wtErr instanceof Error ? wtErr.message : String(wtErr)}` },
              origin,
            );
          }
        }

        const ownerProjectPath = repoRoot || resolvedBaseCwd;
        const projId = makeProjectId(ownerProjectPath);
        let project = store.state.projects.find((p) => p.id === projId || p.path === ownerProjectPath);
        if (!project) {
          const baseBranch = readGitBranchQuick(ownerProjectPath) || branch || undefined;
          project = {
            id: projId,
            name: path.basename(ownerProjectPath) || ownerProjectPath,
            path: ownerProjectPath,
            branch: baseBranch,
            isGitRepo: Boolean(baseBranch),
            addedAt: new Date().toISOString(),
          };
          store.state.projects.push(project);
        }

        const provInfo = discoveryCache?.providers?.find((p) => p.id === provider);
        const savedModel = store.state.profile.defaultModel;
        const savedModelMatches = savedModel && provInfo?.models?.some((m) => m.id === savedModel);
        const model =
          (typeof body.model === 'string' && body.model.trim()) ||
          (savedModelMatches ? savedModel : provInfo?.models?.[0]?.id) ||
          savedModel;
        const contextMax = provInfo?.models?.find((m) => m.id === model)?.contextWindow || 1_000_000;
        const now = new Date().toISOString();

        const session = {
          id: `agent-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
          projectId: project.id,
          projectName: project.name,
          name: (typeof body.name === 'string' && body.name.trim()) || project.name,
          displayTitle: (typeof body.displayTitle === 'string' && body.displayTitle.trim()) || undefined,
          provider,
          cliSessionId,
          model,
          thinkingEffort,
          permissionMode,
          cwd: sessionCwd,
          worktreePath,
          repoRoot,
          branch,
          backgroundIndex: typeof body.backgroundIndex === 'number' ? body.backgroundIndex : (store.state.sessions.length % 80) + 1,
          status: 'ready',
          messages: body.initialPreview
            ? [{ id: `msg-import-${Date.now().toString(36)}`, role: 'system', author: 'Pong', text: `Attached to ${provider} thread (${cliSessionId?.slice(0, 10) || 'local'}): ${body.initialPreview}`, timestamp: now }]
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
        analytics.invalidate();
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
          if (body.permissionMode !== undefined) {
            validatePermissionForProvider(session.provider, body.permissionMode);
            session.permissionMode = body.permissionMode;
          }
          if (body.thinkingEffort !== undefined) {
            if (!VALID_EFFORTS.has(body.thinkingEffort)) {
              return sendJson(res, 400, { error: `Invalid thinkingEffort: ${body.thinkingEffort}` }, origin);
            }
            session.thinkingEffort = body.thinkingEffort;
          }
          if (typeof body.displayTitle === 'string') session.displayTitle = body.displayTitle;
          if (typeof body.name === 'string' && body.name.trim()) session.name = body.name.trim();
          if (typeof body.model === 'string' && body.model.trim()) session.model = body.model.trim();
          if (typeof body.backgroundIndex === 'number' && Number.isFinite(body.backgroundIndex)) {
            session.backgroundIndex = body.backgroundIndex;
          }
          session.updatedAt = new Date().toISOString();
          store.save();
          broadcast({ type: 'state_sync' });
          return sendJson(res, 200, { session }, origin);
        }

        if (!sub && req.method === 'DELETE') {
          const force = parsedUrl.searchParams.get('force') === 'true';
          if (session.worktreePath) {
            // Check dirty worktree BEFORE cancelling any running turn so declining discard leaves the agent running
            if (!force && isWorktreeDirty(session.worktreePath)) {
              return sendJson(
                res,
                409,
                { error: 'Worktree has uncommitted changes. Pass force=true to discard them.', code: 'DIRTY_WORKTREE' },
                origin,
              );
            }
            agents.cancelSession(session.id);
            try {
              removeGitWorktree(session.repoRoot, session.worktreePath, { dataDir: store.dataDir, force });
            } catch (wtErr) {
              if (wtErr?.code === 'DIRTY_WORKTREE') {
                return sendJson(res, 409, { error: wtErr.message, code: 'DIRTY_WORKTREE' }, origin);
              }
              return sendJson(res, 400, { error: wtErr instanceof Error ? wtErr.message : String(wtErr) }, origin);
            }
          } else {
            agents.cancelSession(session.id);
          }
          agents.clearSessionAllowances(session.id);
          store.state.sessions = store.state.sessions.filter((s) => s.id !== session.id);
          store.state.approvals = store.state.approvals.filter((a) => a.sessionId !== session.id);
          store.save();
          analytics.invalidate();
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
          // Guard against two processes simultaneously mutating the same live external CLI thread
          if (typeof session.externalPid === 'number' && session.cliSessionId) {
            let stillAlive = false;
            try {
              process.kill(session.externalPid, 0);
              stillAlive = true;
            } catch (sigErr) {
              stillAlive = sigErr?.code === 'EPERM';
            }
            if (stillAlive) {
              return sendJson(
                res,
                409,
                {
                  error: `External ${session.provider} process (PID ${session.externalPid}) is still running this thread. Exit it first or launch a fresh agent in ${session.projectName}.`,
                },
                origin,
              );
            }
            delete session.externalPid;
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

          try {
            agents.startTurn({
              session,
              prompt: text,
              providerPaths: store.state.profile.providerPaths || {},
            });
          } catch (startErr) {
            const errMsg = startErr instanceof Error ? startErr.message : String(startErr);
            session.status = 'error';
            session.messages.push({
              id: `msg-err-${Date.now().toString(36)}`,
              role: 'system',
              author: 'Pong',
              text: errMsg,
              timestamp: new Date().toISOString(),
            });
            store.save();
            broadcast({ type: 'state_sync' });
            return sendJson(res, 400, { error: errMsg }, origin);
          }

          broadcast({ type: 'state_sync' });
          return sendJson(res, 202, { started: true, message: userMsg }, origin);
        }

        if (sub === 'cancel' && req.method === 'POST') {
          const cancelled = agents.cancelSession(session.id);
          if (cancelled) {
            session.status = 'idle';
            store.save();
            broadcast({ type: 'state_sync' });
          }
          return sendJson(res, 200, { cancelled }, origin);
        }

        if (sub === 'compact' && req.method === 'POST') {
          if (agents.isRunning(session.id)) {
            return sendJson(res, 409, { error: 'Wait for current turn to finish before compacting.' }, origin);
          }
          const prevStatus = session.status;
          session.status = 'running';
          store.save();
          try {
            agents.startCompact({
              session,
              providerPaths: store.state.profile.providerPaths || {},
            });
          } catch (cmpErr) {
            const errMsg = cmpErr instanceof Error ? cmpErr.message : String(cmpErr);
            session.status = prevStatus === 'running' ? 'ready' : prevStatus;
            store.save();
            broadcast({ type: 'state_sync' });
            return sendJson(res, 400, { error: errMsg }, origin);
          }
          broadcast({ type: 'state_sync' });
          return sendJson(res, 202, { compacting: true }, origin);
        }

        if (sub === 'diff' && req.method === 'GET') {
          const diff = await getGitDiffAsync(session.cwd);
          return sendJson(res, 200, diff, origin);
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

        if (card.status !== 'pending') {
          return sendJson(res, 409, { error: `Approval card is already ${card.status}.`, approval: card }, origin);
        }

        const delivered = agents.respondToApproval(approvalId, decision, note);
        if (!delivered) {
          card.status = 'denied';
          card.resolvedAt = new Date().toISOString();
          card.responseNote = 'Approval expired before response could be delivered.';
          store.appendAudit({
            sessionId: card.sessionId,
            provider: card.provider,
            tool: card.toolName,
            decision: 'expired',
            summary: `Expired before response: ${card.summary}`,
            cwd: card.cwd,
            actionSha256: card.actionSha256,
            note: card.responseNote,
          });
          broadcast({ type: 'state_sync' });
          return sendJson(res, 409, { error: 'Approval request is no longer active on the CLI process.', approval: card, delivered: false }, origin);
        }

        card.status = decision === 'deny' ? 'denied' : 'approved';
        card.resolvedAt = new Date().toISOString();
        if (note) card.responseNote = note;

        const session = findSession(card.sessionId);
        if (session && session.status === 'needs-approval' && !hasPendingApprovalsForSession(session.id)) {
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
        return sendJson(res, 200, { approval: card, delivered: true }, origin);
      }

      // MCP inventory & live real probing (all persisted metadata redacted at API boundary)
      if (req.method === 'POST' && pathname === '/api/mcp/test') {
        const body = await readJsonBody(req);
        const result = await probeMcpServer(body.server || body);
        return sendJson(res, 200, result, origin);
      }

      if (req.method === 'POST' && pathname === '/api/mcp') {
        const body = await readJsonBody(req);
        const name = typeof body.name === 'string' ? body.name.trim() : '';
        const rawEndpoint = typeof body.endpointOrCommand === 'string' ? body.endpointOrCommand.trim() : '';
        const transport = body.transport === 'stdio' ? 'stdio' : 'http';
        if (!name || !rawEndpoint) {
          return sendJson(res, 400, { error: 'Name and endpoint or command are required.' }, origin);
        }
        let endpointOrCommand;
        if (transport === 'http') {
          if (!/^https?:\/\//i.test(rawEndpoint)) {
            return sendJson(res, 400, { error: 'HTTP MCP endpoint must start with http:// or https://' }, origin);
          }
          try {
            new URL(rawEndpoint);
          } catch {
            return sendJson(res, 400, { error: 'Invalid HTTP MCP URL.' }, origin);
          }
          endpointOrCommand = sanitizeEndpoint(rawEndpoint);
        } else {
          endpointOrCommand = redactCommandString(rawEndpoint);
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
        const ownerId =
          (typeof req.headers['x-pong-client-id'] === 'string' && req.headers['x-pong-client-id']) ||
          (typeof body.clientId === 'string' ? body.clientId : undefined);
        try {
          const term = pty.open({ cwd: body.cwd, cols: body.cols || 100, rows: body.rows || 28, ownerId });
          return sendJson(res, 201, term, origin);
        } catch (ptyErr) {
          return sendJson(res, 400, { error: ptyErr instanceof Error ? ptyErr.message : String(ptyErr) }, origin);
        }
      }

      const termMatch = /^\/api\/terminal\/([^/]+)(?:\/(write|resize))?$/.exec(pathname);
      if (termMatch) {
        const termId = decodeURIComponent(termMatch[1]);
        const action = termMatch[2];
        if (action === 'write' && req.method === 'POST') {
          const body = await readJsonBody(req);
          const ok = pty.write(termId, typeof body.data === 'string' ? body.data : '');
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
        return sendJson(
          res,
          200,
          {
            ...store.verifyAudit(),
            auditTrail: store.state.auditTrail,
          },
          origin,
        );
      }

      return sendJson(res, 404, { error: 'Not found' }, origin);
    } catch (err) {
      const status = typeof err?.status === 'number' ? err.status : 500;
      return sendJson(res, status, { error: err instanceof Error ? err.message : String(err) }, origin);
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port ?? 0, '127.0.0.1', resolve);
  });

  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const url = `http://127.0.0.1:${port}`;
  store.updateLockPort(port);

  return {
    port,
    url,
    token,
    store,
    agents,
    pty,
    close: async () => {
      analytics.shutdown();
      await agents.shutdownAllAsync(1800);
      pty.closeAll();
      for (const c of sseClients) {
        try { c.res.end(); } catch {}
      }
      sseClients.clear();
      store.releaseLock();
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

module.exports = { startPongDaemon };
