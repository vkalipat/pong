// Read-only, secret-free, iCloud-safe device scanner that auto-detects live running agent CLIs
// (claude, codex, agy), recent resumable CLI sessions, active repositories, and local dev servers
// so Pong can fold everything running on the user's Mac into one organized workspace.
const { execFile } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { isUnsafeOrAncestorOfIcloud, resolveGitLayout } = require('./analytics.cjs');
const { discoverResumableCliSessions, isUnsafeIcloudPath, readGitBranchQuick } = require('./discovery.cjs');

const AGENT_BIN_NAMES = new Set(['claude', 'codex', 'agy']);
const NODE_RUNTIMES = new Set(['node', 'bun', 'deno', 'tsx']);
const DEV_SERVER_COMMANDS = new Set([
  'node',
  'vite',
  'bun',
  'deno',
  'python',
  'python3',
  'uvicorn',
  'gunicorn',
  'ruby',
  'rails',
  'go',
  'cargo',
  'php',
  'next-server',
  'esbuild',
  'tsx',
]);

function execTextAsync(bin, args, timeout = 2500) {
  return new Promise((resolve) => {
    execFile(
      bin,
      args,
      { timeout, encoding: 'utf8', maxBuffer: 2 * 1024 * 1024 },
      (err, stdout) => {
        if (err && !stdout) resolve('');
        else resolve(stdout || '');
      },
    );
  });
}

function normalizePathKey(p) {
  const clean = path.resolve(String(p || '')).replace(/\/+$/, '');
  return process.platform === 'darwin' || process.platform === 'win32' ? clean.toLowerCase() : clean;
}

function canonicalRealpathSync(p) {
  const abs = path.resolve(String(p || ''));
  try {
    return fs.realpathSync.native ? fs.realpathSync.native(abs) : fs.realpathSync(abs);
  } catch {
    return abs;
  }
}

/**
 * Parses `ps -eo pid=,ppid=,args=` output for real running `claude`, `codex`, or `agy` CLI processes.
 * Never returns raw command-line arguments (zero prompt or secret leakage).
 */
function parsePsAgentProcesses(psOutput, excludePids = new Set()) {
  const results = [];
  const seenPids = new Set();

  for (const rawLine of String(psOutput || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = /^(\d+)\s+(\d+)\s+(.+)$/.exec(line);
    if (!match) continue;
    const pid = Number(match[1]);
    const ppid = Number(match[2]);
    const argsStr = match[3].trim();
    if (!Number.isFinite(pid) || excludePids.has(pid) || seenPids.has(pid)) continue;
    if (excludePids.has(ppid)) continue;

    // Tokenize first two arguments without retaining any prompt or secret flags
    const tokens = argsStr.split(/\s+/);
    const exeToken = tokens[0] || '';
    const exeBase = path.basename(exeToken).toLowerCase();

    // Skip temp-directory test helpers and interactive shells
    if (exeToken.includes('/var/folders/') || exeToken.startsWith('/tmp/') || exeToken.startsWith('/private/tmp/')) {
      continue;
    }

    let provider = null;
    if (AGENT_BIN_NAMES.has(exeBase)) {
      // Ignore background helper subcommands that are not interactive user agent sessions
      const second = (tokens[1] || '').toLowerCase();
      if (second === '--version' || second === '-v' || second === 'models' || second === 'help') continue;
      provider = exeBase;
    } else if (NODE_RUNTIMES.has(exeBase)) {
      const scriptToken = tokens[1] || '';
      const scriptBase = path.basename(scriptToken).toLowerCase();
      if (AGENT_BIN_NAMES.has(scriptBase)) {
        provider = scriptBase;
      } else if (/claude-code/i.test(scriptToken)) {
        provider = 'claude';
      } else if (/@openai\/codex/i.test(scriptToken)) {
        provider = 'codex';
      }
    }

    if (!provider) continue;
    seenPids.add(pid);
    results.push({ pid, ppid, provider });
  }
  // Collapse wrapper parent processes whose child is already detected for the same provider (e.g. node wrapper -> native codex)
  const childProviderByParent = new Map();
  for (const r of results) {
    childProviderByParent.set(r.ppid, r.provider);
  }
  return results.filter((r) => childProviderByParent.get(r.pid) !== r.provider);
}

/** Parses `lsof -a -d cwd -Fn -p <pids>` into Map<pid, cwd>. */
function parseLsofCwds(lsofOutput) {
  const map = new Map();
  let curPid = null;
  for (const line of String(lsofOutput || '').split(/\r?\n/)) {
    if (!line) continue;
    if (line.startsWith('p')) {
      const pid = Number(line.slice(1));
      curPid = Number.isFinite(pid) ? pid : null;
    } else if (line.startsWith('n') && curPid !== null) {
      const cwd = line.slice(1).trim();
      if (cwd && cwd.startsWith('/')) {
        map.set(curPid, cwd);
      }
    }
  }
  return map;
}

/** Parses `lsof -nP -iTCP -sTCP:LISTEN -Fpcn` into local dev server entries. */
function parseListeningServers(lsofOutput, excludePids = new Set(), excludePort = 0) {
  const servers = [];
  const seen = new Set();
  let curPid = null;
  let curCmd = '';

  for (const line of String(lsofOutput || '').split(/\r?\n/)) {
    if (!line) continue;
    const tag = line[0];
    const val = line.slice(1).trim();
    if (tag === 'p') {
      const pid = Number(val);
      curPid = Number.isFinite(pid) ? pid : null;
      curCmd = '';
    } else if (tag === 'c') {
      curCmd = val;
    } else if (tag === 'n' && curPid !== null && curCmd) {
      if (excludePids.has(curPid)) continue;
      const cmdLower = curCmd.toLowerCase();
      if (!DEV_SERVER_COMMANDS.has(cmdLower)) continue;
      const portMatch = /:(\d+)$/.exec(val);
      if (!portMatch) continue;
      const port = Number(portMatch[1]);
      if (!Number.isFinite(port) || port < 1024 || port === excludePort) continue;
      // Ignore common CDP debugging range (9222-9240)
      if (port >= 9222 && port <= 9240) continue;
      const key = `${curPid}:${port}`;
      if (seen.has(key)) continue;
      seen.add(key);
      servers.push({
        pid: curPid,
        command: curCmd,
        port,
        url: `http://127.0.0.1:${port}`,
      });
    }
  }
  return servers;
}

/**
 * Scans the current machine (read-only) for live running agent processes, recent resumable CLI
 * threads, active git repositories, and local listening dev servers.
 */
async function scanDeviceActivity({
  state,
  discovery,
  ownPids = new Set(),
  ownPort = 0,
  homeDir = os.homedir(),
  skipProcessScan = false,
  mockScan,
} = {}) {
  const excludePids = new Set([process.pid, ...ownPids]);
  const [psOut, listenOut] = mockScan
    ? [mockScan.psOut || '', mockScan.listenOut || '']
    : skipProcessScan
      ? ['', '']
      : await Promise.all([
          execTextAsync('ps', ['-eo', 'pid=,ppid=,args='], 2000),
          execTextAsync('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '-Fpcn'], 2500),
        ]);

  const rawAgents = parsePsAgentProcesses(psOut, excludePids);
  const rawServers = parseListeningServers(listenOut, excludePids, ownPort);

  const pidsToResolve = [
    ...new Set([...rawAgents.map((a) => a.pid), ...rawServers.map((s) => s.pid)]),
  ].slice(0, 60);

  const cwdOut = mockScan
    ? mockScan.cwdOut || ''
    : pidsToResolve.length > 0
      ? await execTextAsync('lsof', ['-a', '-d', 'cwd', '-Fn', '-p', pidsToResolve.join(',')], 2500)
      : '';
  const cwdByPid = parseLsofCwds(cwdOut);

  const recentCli = mockScan
    ? mockScan.recentCli || []
    : skipProcessScan
      ? []
      : discoverResumableCliSessions(35, homeDir);

  // Track what is already folded into Pong state using canonical cwd (matches POST /api/device/fold)
  const existingProjectKeys = new Set(
    (state?.projects || []).map((p) => normalizePathKey(canonicalRealpathSync(p.path))),
  );
  const existingCliKeys = new Set(
    (state?.sessions || [])
      .filter((s) => s.cliSessionId)
      .map((s) => `${s.provider}:${s.cliSessionId}`),
  );
  const existingCwdProviderKeys = new Set(
    (state?.sessions || []).map((s) => `${s.provider}:${normalizePathKey(canonicalRealpathSync(s.cwd))}`),
  );
  const existingExternalPids = new Set(
    (state?.sessions || []).map((s) => s.externalPid).filter((p) => typeof p === 'number'),
  );

  // Helper to resolve canonical repo metadata safely (skipping iCloud and home ancestors)
  const layoutCache = new Map();
  const getLayout = async (dirPath) => {
    const key = normalizePathKey(dirPath);
    if (layoutCache.has(key)) return layoutCache.get(key);
    const layout = await resolveGitLayout(dirPath, homeDir);
    layoutCache.set(key, layout);
    return layout;
  };

  // Pre-resolve live agents so we know when multiple live processes share the same (provider, repo)
  const resolvedLive = [];
  const liveGroupCounts = new Map();
  for (const proc of rawAgents) {
    const rawCwd = cwdByPid.get(proc.pid);
    if (!rawCwd || isUnsafeOrAncestorOfIcloud(rawCwd, homeDir) || !fs.existsSync(rawCwd)) continue;
    const realCwd = canonicalRealpathSync(rawCwd);
    const cwdKey = normalizePathKey(realCwd);
    const layout = await getLayout(realCwd);
    const repoRoot = layout?.repoRoot;
    const repoKey = repoRoot ? normalizePathKey(repoRoot) : cwdKey;
    const groupKey = `${proc.provider}:${repoKey}`;
    liveGroupCounts.set(groupKey, (liveGroupCounts.get(groupKey) || 0) + 1);
    resolvedLive.push({ proc, realCwd, cwdKey, repoRoot, repoKey, groupKey });
  }

  // Match live running agents unambiguously: only bind a cliSessionId when one live process owns that group
  const runningAgents = [];
  const claimedCliKeys = new Set();
  const livePidBySessionKey = new Map();
  const liveAgentCountByRepo = new Map();
  const livePortsByRepo = new Map();

  for (const item of resolvedLive) {
    const { proc, realCwd, cwdKey, repoRoot, repoKey, groupKey } = item;
    const projectName = path.basename(repoRoot || realCwd) || realCwd;
    const branch = repoRoot ? readGitBranchQuick(repoRoot, homeDir) || undefined : undefined;

    let matched = null;
    if ((liveGroupCounts.get(groupKey) || 0) === 1) {
      matched =
        recentCli.find((s) => {
          const cliKey = `${s.provider}:${s.cliSessionId}`;
          if (s.provider !== proc.provider || claimedCliKeys.has(cliKey)) return false;
          const sKey = normalizePathKey(canonicalRealpathSync(s.cwd));
          return sKey === cwdKey || (repoRoot && sKey === repoKey);
        }) || null;
      if (matched) {
        const cliKey = `${matched.provider}:${matched.cliSessionId}`;
        claimedCliKeys.add(cliKey);
        livePidBySessionKey.set(cliKey, proc.pid);
      }
    }

    const alreadyFolded = matched
      ? existingCliKeys.has(`${matched.provider}:${matched.cliSessionId}`)
      : existingExternalPids.has(proc.pid) ||
        ((liveGroupCounts.get(groupKey) || 0) === 1 && existingCwdProviderKeys.has(`${proc.provider}:${cwdKey}`));

    liveAgentCountByRepo.set(repoKey, (liveAgentCountByRepo.get(repoKey) || 0) + 1);

    runningAgents.push({
      pid: proc.pid,
      provider: proc.provider,
      cwd: realCwd,
      repoRoot,
      projectName,
      branch,
      cliSessionId: matched?.cliSessionId,
      title: matched?.title || `${projectName} (${proc.provider})`,
      preview: matched?.preview || `Live ${proc.provider} process (PID ${proc.pid}) in ${projectName}`,
      alreadyFolded,
    });
  }

  // Enrich live dev servers with CWD and owning repo
  const devServers = [];
  for (const srv of rawServers) {
    const rawCwd = cwdByPid.get(srv.pid);
    let cwd;
    let repoRoot;
    let projectName;
    if (rawCwd && !isUnsafeOrAncestorOfIcloud(rawCwd, homeDir) && fs.existsSync(rawCwd)) {
      cwd = canonicalRealpathSync(rawCwd);
      const layout = await getLayout(cwd);
      repoRoot = layout?.repoRoot;
      projectName = path.basename(repoRoot || cwd);
      if (repoRoot) {
        const rk = normalizePathKey(repoRoot);
        const set = livePortsByRepo.get(rk) || new Set();
        set.add(srv.port);
        livePortsByRepo.set(rk, set);
      }
    }
    devServers.push({
      pid: srv.pid,
      command: srv.command,
      port: srv.port,
      url: srv.url,
      cwd,
      repoRoot,
      projectName,
    });
  }

  // Enrich recent resumable CLI sessions with repo metadata, live status, and folded flag
  const recentSessions = [];
  for (const cli of recentCli) {
    if (!cli.cwd || isUnsafeOrAncestorOfIcloud(cli.cwd, homeDir) || !fs.existsSync(cli.cwd)) continue;
    const realCwd = canonicalRealpathSync(cli.cwd);
    const layout = await getLayout(realCwd);
    const repoRoot = layout?.repoRoot;
    const livePid = livePidBySessionKey.get(`${cli.provider}:${cli.cliSessionId}`);
    recentSessions.push({
      provider: cli.provider,
      cliSessionId: cli.cliSessionId,
      cwd: realCwd,
      repoRoot,
      projectName: path.basename(repoRoot || realCwd) || cli.projectName,
      branch: repoRoot ? readGitBranchQuick(repoRoot, homeDir) || undefined : undefined,
      title: cli.title,
      preview: cli.preview,
      updatedAt: cli.updatedAt,
      isLive: Boolean(livePid),
      livePid,
      alreadyFolded: existingCliKeys.has(`${cli.provider}:${cli.cliSessionId}`),
    });
  }

  // Aggregate unique repositories ordered by live activity first
  const repoMap = new Map();
  const upsertRepo = (dirPath, source, isGitRepo = true) => {
    if (!dirPath || isUnsafeOrAncestorOfIcloud(dirPath, homeDir)) return;
    const real = canonicalRealpathSync(dirPath);
    const k = normalizePathKey(real);
    const existing = repoMap.get(k);
    if (existing) return;
    const branch = readGitBranchQuick(real, homeDir) || undefined;
    repoMap.set(k, {
      path: real,
      name: path.basename(real) || real,
      branch,
      isGitRepo: Boolean(branch) || isGitRepo,
      source,
      liveAgentsCount: liveAgentCountByRepo.get(k) || 0,
      livePorts: [...(livePortsByRepo.get(k) || [])].sort((a, b) => a - b),
      alreadyFolded: existingProjectKeys.has(k),
    });
  };

  for (const a of runningAgents) upsertRepo(a.repoRoot || a.cwd, 'live-agent', Boolean(a.repoRoot));
  for (const d of devServers) {
    if (d.repoRoot) upsertRepo(d.repoRoot, 'dev-server', true);
  }
  for (const s of recentSessions) upsertRepo(s.repoRoot || s.cwd, 'cli-session', Boolean(s.repoRoot));
  for (const p of discovery?.discoveredProjects || []) upsertRepo(p.path, 'local-scan', p.isGitRepo);

  const repositories = [...repoMap.values()].slice(0, 24);
  const providersAvailable = (discovery?.providers || []).filter((p) => p.available).length;
  const mcpServers = (discovery?.discoveredMcpServers || []).length + (state?.customMcpServers || []).length;

  return {
    scannedAt: new Date().toISOString(),
    runningAgents,
    recentSessions,
    repositories,
    devServers,
    summary: {
      liveAgents: runningAgents.length,
      recentSessions: recentSessions.length,
      repositories: repositories.length,
      devServers: devServers.length,
      providersAvailable,
      mcpServers,
    },
  };
}

module.exports = {
  scanDeviceActivity,
  parsePsAgentProcesses,
  parseLsofCwds,
  parseListeningServers,
};
