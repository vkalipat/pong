// Safe, secret-stripping discovery of local agent CLIs, models, MCP servers, git projects,
// and opt-in resumable local CLI sessions. Never scans iCloud-synced ~/Documents or ~/Desktop.
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { resolveBinary, resolveUserPath } = require('./pathResolver.cjs');
const { makeProjectId } = require('./stateStore.cjs');

const CLAUDE_DEFAULT_MODELS = [
  { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', contextWindow: 1_000_000 },
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', contextWindow: 1_000_000 },
  { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5', contextWindow: 200_000 },
  { id: 'claude-fable-5-2', label: 'Claude Fable 5.2', contextWindow: 1_000_000 },
];

const CODEX_DEFAULT_MODELS = [
  { id: 'gpt-5.4', label: 'GPT-5.4', contextWindow: 400_000 },
  { id: 'gpt-5.3-codex', label: 'GPT-5.3 Codex', contextWindow: 400_000 },
  { id: 'o4-mini', label: 'o4-mini', contextWindow: 200_000 },
];

const AGY_DEFAULT_MODELS = [
  { id: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High)', contextWindow: 1_000_000 },
  { id: 'gemini-4-neon-xhigh', label: 'Gemini 4 Neon (XHigh)', contextWindow: 1_000_000 },
  { id: 'gemini-4-carbon-high', label: 'Gemini 4 Carbon (High)', contextWindow: 1_000_000 },
  { id: 'gemini-4-hydrogen-high', label: 'Gemini 4 Hydrogen (High)', contextWindow: 1_000_000 },
  { id: 'claude-opus-5-5-high', label: 'Claude Opus 5.5 (High)', contextWindow: 1_000_000 },
];

const SAFE_DEV_ROOTS = ['Projects', 'projects', 'Code', 'code', 'Developer', 'dev', 'src', 'workspace', 'workspaces'];

function readJsonSafe(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function readHeadChunk(filePath, maxBytes = 65536) {
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    const buf = Buffer.allocUnsafe(maxBytes);
    const read = fs.readSync(fd, buf, 0, maxBytes, 0);
    return buf.subarray(0, read).toString('utf8');
  } catch {
    return '';
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch {}
    }
  }
}

function runQuickVersion(bin, args = ['--version']) {
  try {
    const out = execFileSync(bin, args, {
      env: { ...process.env, PATH: resolveUserPath() },
      timeout: 2500,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
    return out.split(/\r?\n/)[0]?.trim() || '';
  } catch {
    return '';
  }
}

function discoverCodexModels(homeDir) {
  const cache = readJsonSafe(path.join(homeDir, '.codex', 'models_cache.json'));
  const list = Array.isArray(cache?.models) ? cache.models : Array.isArray(cache) ? cache : [];
  const models = [];
  const seen = new Set();
  for (const m of list) {
    const id = typeof m === 'string' ? m : (m?.slug || m?.id || m?.model);
    if (!id || typeof id !== 'string' || seen.has(id)) continue;
    if (m && typeof m === 'object' && (m.visibility === 'hidden' || m.visibility === 'hide')) continue;
    seen.add(id);
    models.push({
      id,
      label: (typeof m === 'object' && (m.display_name || m.name)) || id,
      contextWindow: (typeof m === 'object' && Number(m.context_window)) || 400_000,
    });
  }
  return models.length > 0 ? models.slice(0, 14) : CODEX_DEFAULT_MODELS;
}

function discoverAgyModels(agyBin) {
  if (!agyBin) return AGY_DEFAULT_MODELS;
  try {
    const out = execFileSync(agyBin, ['models'], {
      env: { ...process.env, PATH: resolveUserPath() },
      timeout: 3000,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const models = [];
    const seen = new Set();
    for (const line of out.split(/\r?\n/)) {
      const parts = line.trim().split('\t');
      if (parts.length >= 2 && parts[0] && !parts[0].includes(' ')) {
        const id = parts[0].trim();
        const label = parts[1].trim();
        if (!seen.has(id)) {
          seen.add(id);
          models.push({ id, label, contextWindow: 1_000_000 });
        }
      }
    }
    return models.length > 0 ? models.slice(0, 18) : AGY_DEFAULT_MODELS;
  } catch {
    return AGY_DEFAULT_MODELS;
  }
}

/** Discovers installed local agent CLIs, versions, binary paths, and model catalogs. */
function discoverProviders(overrides = {}, homeDir = os.homedir()) {
  const claudeBin = resolveBinary('claude', overrides.claude);
  const codexBin = resolveBinary('codex', overrides.codex);
  const agyBin = resolveBinary('agy', overrides.agy);

  return [
    {
      id: 'claude',
      label: 'Claude Code',
      available: Boolean(claudeBin),
      binaryPath: claudeBin || undefined,
      version: claudeBin ? runQuickVersion(claudeBin) : undefined,
      supportsInteractiveApprovals: true,
      models: CLAUDE_DEFAULT_MODELS,
    },
    {
      id: 'codex',
      label: 'Codex',
      available: Boolean(codexBin),
      binaryPath: codexBin || undefined,
      version: codexBin ? runQuickVersion(codexBin) : undefined,
      supportsInteractiveApprovals: true,
      models: discoverCodexModels(homeDir),
    },
    {
      id: 'agy',
      label: 'Antigravity',
      available: Boolean(agyBin),
      binaryPath: agyBin || undefined,
      version: agyBin ? runQuickVersion(agyBin) : undefined,
      supportsInteractiveApprovals: false,
      models: discoverAgyModels(agyBin),
    },
  ];
}

const SECRET_FLAG_RE = /^--?(?:api[-_]?key|token|access[-_]?token|auth[-_]?token|secret|password|passwd|bearer|credential|key)$/i;
const SECRET_KV_RE = /^(--?[a-z0-9_-]*(?:key|token|secret|pass(?:word)?|auth)[a-z0-9_-]*|[A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|AUTH)[A-Z0-9_]*)=(.+)$/i;
const SECRET_VALUE_RE = /^(?:sk-[a-zA-Z0-9_-]{12,}|gh[pousr]_[a-zA-Z0-9]{12,}|xox[baprs]-[a-zA-Z0-9-]+|eyJ[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+|AIza[0-9A-Za-z_-]{20,})$/;

/** Strips userinfo, query, fragment, and token-like path segments from URLs before surfacing to UI or state. */
function sanitizeEndpoint(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) {
    try {
      const u = new URL(trimmed);
      u.username = '';
      u.password = '';
      u.search = '';
      u.hash = '';
      u.pathname = u.pathname
        .split('/')
        .map((seg) => (SECRET_VALUE_RE.test(seg) || /^[a-f0-9]{32,}$/i.test(seg) ? '[redacted]' : seg))
        .join('/');
      return u.toString();
    } catch {
      return trimmed
        .replace(/^([a-z][a-z0-9+.-]*:\/\/)[^@/\s]+@/i, '$1')
        .split(/[?#]/)[0] || trimmed;
    }
  }
  return trimmed;
}

/** Redacts secret-bearing CLI arguments (flags, KEY=VAL, embedded URL credentials, token values). */
function redactCommandArgs(cmd, args = []) {
  const out = [];
  if (cmd) out.push(sanitizeEndpoint(cmd));
  let redactNext = false;
  for (const rawArg of args) {
    if (typeof rawArg !== 'string') continue;
    if (redactNext) {
      out.push('[redacted]');
      redactNext = false;
      continue;
    }
    if (SECRET_FLAG_RE.test(rawArg)) {
      out.push(rawArg);
      redactNext = true;
      continue;
    }
    const kv = SECRET_KV_RE.exec(rawArg);
    if (kv) {
      out.push(`${kv[1]}=[redacted]`);
      continue;
    }
    if (SECRET_VALUE_RE.test(rawArg)) {
      out.push('[redacted]');
      continue;
    }
    out.push(sanitizeEndpoint(rawArg));
  }
  return out.filter(Boolean).join(' ').trim();
}

function redactCommandString(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) return sanitizeEndpoint(trimmed);
  const parts = trimmed.split(/\s+/);
  return redactCommandArgs(parts[0], parts.slice(1));
}

function parseJsonMcpServers(obj, source) {
  if (!obj || typeof obj !== 'object') return [];
  const root = obj.mcpServers && typeof obj.mcpServers === 'object' ? obj.mcpServers : null;
  if (!root) return [];
  const servers = [];
  for (const [name, entry] of Object.entries(root)) {
    if (!entry || typeof entry !== 'object') continue;
    const isHttp = typeof entry.url === 'string' && entry.url.trim().length > 0;
    const cmd = typeof entry.command === 'string' ? entry.command.trim() : '';
    const args = Array.isArray(entry.args) ? entry.args.filter((a) => typeof a === 'string') : [];
    const endpointOrCommand = isHttp
      ? sanitizeEndpoint(entry.url)
      : redactCommandArgs(cmd, args);
    if (!endpointOrCommand) continue;
    const bin = !isHttp && cmd ? resolveBinary(cmd) : null;
    servers.push({
      id: `mcp-${source.replace(/[^a-z0-9]/gi, '-')}-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
      name,
      source,
      transport: isHttp ? 'http' : 'stdio',
      endpointOrCommand,
      enabled: entry.disabled !== true,
      commandAvailable: isHttp ? undefined : Boolean(bin),
    });
  }
  return servers;
}

function stripTomlComment(rawLine) {
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  for (let i = 0; i < rawLine.length; i += 1) {
    const ch = rawLine[i];
    if (escaped) { escaped = false; continue; }
    if (inDouble && ch === '\\') { escaped = true; continue; }
    if (!inDouble && ch === "'") { inSingle = !inSingle; continue; }
    if (!inSingle && ch === '"') { inDouble = !inDouble; continue; }
    if (!inSingle && !inDouble && ch === '#') {
      return rawLine.slice(0, i);
    }
  }
  return rawLine;
}

/** Minimal safe TOML parser for `[mcp_servers.<name>]` blocks in ~/.codex/config.toml (drops env/headers). */
function parseCodexTomlMcps(text, source = 'codex') {
  const servers = [];
  const sections = new Map();
  let current = null;
  let collectingArgs = false;
  let argsBuffer = '';

  const flushArgs = () => {
    if (!current || !collectingArgs) return;
    current.args = [...argsBuffer.matchAll(/["']([^"']*)["']/g)].map((m) => m[1]);
    collectingArgs = false;
    argsBuffer = '';
  };

  for (const rawLine of text.split(/\r?\n/)) {
    const line = stripTomlComment(rawLine).trim();
    if (!line) continue;
    if (collectingArgs) {
      argsBuffer += ' ' + line;
      if (line.includes(']')) flushArgs();
      continue;
    }
    const secMatch = /^\[mcp_servers\.([^\].]+)\]$/.exec(line);
    if (secMatch) {
      const name = secMatch[1].replace(/^["']|["']$/g, '').trim();
      current = { name, command: '', args: [], url: '', enabled: true };
      sections.set(name, current);
      continue;
    }
    if (/^\[/.test(line)) {
      current = null;
      continue;
    }
    if (!current) continue;
    const kv = /^([a-zA-Z0-9_-]+)\s*=\s*(.+)$/.exec(line);
    if (!kv) continue;
    const [, key, rawVal] = kv;
    if (key === 'command' || key === 'url') {
      const str = /^["'](.*)["']$/.exec(rawVal.trim());
      if (str) current[key] = str[1];
    } else if (key === 'enabled') {
      current.enabled = rawVal.trim() !== 'false';
    } else if (key === 'args') {
      if (rawVal.includes('[') && !rawVal.includes(']')) {
        collectingArgs = true;
        argsBuffer = rawVal;
      } else {
        current.args = [...rawVal.matchAll(/["']([^"']*)["']/g)].map((m) => m[1]);
      }
    }
  }
  flushArgs();

  for (const s of sections.values()) {
    const isHttp = Boolean(s.url);
    const endpointOrCommand = isHttp ? sanitizeEndpoint(s.url) : redactCommandArgs(s.command, s.args);
    if (!endpointOrCommand) continue;
    const bin = !isHttp && s.command ? resolveBinary(s.command) : null;
    servers.push({
      id: `mcp-${source}-${s.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
      name: s.name,
      source,
      transport: isHttp ? 'http' : 'stdio',
      endpointOrCommand,
      enabled: s.enabled,
      commandAvailable: isHttp ? undefined : Boolean(bin),
    });
  }
  return servers;
}

/** Discovers local MCP server definitions from Claude, Codex, Claude Desktop, and project `.mcp.json` files. */
function discoverLocalMcpServers(projectPaths = [], homeDir = os.homedir()) {
  const found = [];
  const seenNames = new Set();
  const pushUnique = (list) => {
    for (const s of list) {
      const key = `${s.name.toLowerCase()}|${s.endpointOrCommand}`;
      if (seenNames.has(key)) continue;
      seenNames.add(key);
      found.push(s);
    }
  };

  const jsonConfigs = [
    { path: path.join(homeDir, '.claude.json'), source: 'claude' },
    { path: path.join(homeDir, '.claude', 'settings.json'), source: 'claude-settings' },
    { path: path.join(homeDir, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json'), source: 'claude-desktop' },
    { path: path.join(homeDir, '.cursor', 'mcp.json'), source: 'cursor' },
  ];
  for (const cfg of jsonConfigs) {
    const parsed = readJsonSafe(cfg.path);
    if (parsed) pushUnique(parseJsonMcpServers(parsed, cfg.source));
  }

  try {
    const tomlPath = path.join(homeDir, '.codex', 'config.toml');
    if (fs.existsSync(tomlPath)) {
      pushUnique(parseCodexTomlMcps(fs.readFileSync(tomlPath, 'utf8'), 'codex'));
    }
  } catch {
    // Ignore
  }

  for (const dir of projectPaths) {
    if (isUnsafeIcloudPath(dir, homeDir)) continue;
    const projMcp = path.join(dir, '.mcp.json');
    const parsed = readJsonSafe(projMcp);
    if (parsed) pushUnique(parseJsonMcpServers(parsed, path.basename(dir)));
  }

  return found;
}

function canonicalLower(p) {
  let current = path.resolve(String(p || ''));
  const tail = [];
  while (current && current !== path.dirname(current)) {
    try {
      const real = fs.realpathSync(current);
      const joined = tail.length > 0 ? path.join(real, ...tail.reverse()) : real;
      return process.platform === 'darwin' ? joined.toLowerCase() : joined;
    } catch {
      tail.push(path.basename(current));
      current = path.dirname(current);
    }
  }
  const fallback = path.resolve(String(p || ''));
  return process.platform === 'darwin' ? fallback.toLowerCase() : fallback;
}

function isUnsafeIcloudPath(targetPath, homeDir = os.homedir()) {
  if (!targetPath) return false;
  const resolved = canonicalLower(targetPath);
  for (const blocked of ['Documents', 'Desktop']) {
    const dir = canonicalLower(path.join(homeDir, blocked));
    if (resolved === dir || resolved.startsWith(`${dir}${path.sep}`)) return true;
  }
  return false;
}

function readGitBranchQuick(dirPath, homeDir = os.homedir()) {
  try {
    if (isUnsafeIcloudPath(dirPath, homeDir)) return null;
    const gitEntry = path.join(dirPath, '.git');
    if (!fs.existsSync(gitEntry)) return null;
    const st = fs.statSync(gitEntry);
    let gitDir = gitEntry;
    if (st.isFile()) {
      const content = fs.readFileSync(gitEntry, 'utf8').trim();
      const match = /^gitdir:\s*(.+)$/i.exec(content);
      if (match) gitDir = path.resolve(dirPath, match[1].trim());
    }
    if (isUnsafeIcloudPath(gitDir, homeDir)) return null;
    const head = fs.readFileSync(path.join(gitDir, 'HEAD'), 'utf8').trim();
    const refMatch = /^ref:\s*refs\/heads\/(.+)$/.exec(head);
    return refMatch ? refMatch[1] : head.slice(0, 8);
  } catch {
    return null;
  }
}

/** Safely discovers local git repositories (never touching iCloud ~/Documents or ~/Desktop). */
function discoverLocalProjects(extraPaths = [], homeDir = os.homedir()) {
  const projects = [];
  const seen = new Set();

  const tryAdd = (dirPath, source) => {
    if (!dirPath || typeof dirPath !== 'string') return;
    const resolved = path.resolve(dirPath);
    if (seen.has(resolved) || isUnsafeIcloudPath(resolved, homeDir)) return;
    try {
      if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) return;
      const branch = readGitBranchQuick(resolved);
      if (!branch && source === 'scan') return;
      seen.add(resolved);
      projects.push({
        id: makeProjectId(resolved),
        name: path.basename(resolved) || resolved,
        path: resolved,
        branch: branch || undefined,
        isGitRepo: Boolean(branch),
        source,
      });
    } catch {
      // Ignore unreadable directory
    }
  };

  for (const p of extraPaths) tryAdd(p, 'pinned');

  // Shallow scan of standard local dev roots (depth 1 and 2)
  for (const rootName of SAFE_DEV_ROOTS) {
    const rootDir = path.join(homeDir, rootName);
    if (!fs.existsSync(rootDir)) continue;
    try {
      const entries = fs.readdirSync(rootDir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
        const level1 = path.join(rootDir, entry.name);
        if (readGitBranchQuick(level1)) {
          tryAdd(level1, 'scan');
        } else {
          try {
            const subEntries = fs.readdirSync(level1, { withFileTypes: true });
            for (const sub of subEntries) {
              if (!sub.isDirectory() || sub.name.startsWith('.')) continue;
              const level2 = path.join(level1, sub.name);
              if (readGitBranchQuick(level2)) tryAdd(level2, 'scan');
            }
          } catch {
            // Ignore unreadable subfolder
          }
        }
        if (projects.length >= 60) break;
      }
    } catch {
      // Ignore unreadable root
    }
  }

  return projects;
}

/**
 * Indexes recent local CLI sessions from ~/.claude/projects and ~/.codex/sessions via bounded reads.
 * Returns opt-in resumable metadata without loading multi-megabyte transcripts into memory.
 */
function discoverResumableCliSessions(limit = 25, homeDir = os.homedir()) {
  const candidates = [];

  // 1. Claude Code sessions (~/.claude/projects/*/*.jsonl)
  const claudeRoot = path.join(homeDir, '.claude', 'projects');
  if (fs.existsSync(claudeRoot)) {
    try {
      for (const projDir of fs.readdirSync(claudeRoot, { withFileTypes: true })) {
        if (!projDir.isDirectory()) continue;
        const fullProj = path.join(claudeRoot, projDir.name);
        let files = [];
        try {
          files = fs.readdirSync(fullProj).filter((f) => f.endsWith('.jsonl'));
        } catch {
          continue;
        }
        for (const f of files) {
          const fullFile = path.join(fullProj, f);
          try {
            const st = fs.statSync(fullFile);
            if (st.size < 20) continue;
            candidates.push({ provider: 'claude', file: fullFile, mtimeMs: st.mtimeMs, id: f.replace(/\.jsonl$/, '') });
          } catch {}
        }
      }
    } catch {}
  }

  // 2. Codex sessions (~/.codex/sessions/YYYY/MM/DD/*.jsonl)
  const codexRoot = path.join(homeDir, '.codex', 'sessions');
  if (fs.existsSync(codexRoot)) {
    const walkCodex = (dir, depth) => {
      if (depth > 4) return;
      let entries = [];
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) {
          walkCodex(full, depth + 1);
        } else if (e.isFile() && e.name.endsWith('.jsonl')) {
          try {
            const st = fs.statSync(full);
            if (st.size >= 20) candidates.push({ provider: 'codex', file: full, mtimeMs: st.mtimeMs, id: e.name.replace(/\.jsonl$/, '') });
          } catch {}
        }
      }
    };
    walkCodex(codexRoot, 0);
  }

  // Only inspect the most recent N files
  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const recent = candidates.slice(0, limit * 2);
  const sessions = [];

  for (const item of recent) {
    if (sessions.length >= limit) break;
    const head = readHeadChunk(item.file, 32768);
    if (!head) continue;
    let cwd = '';
    let cliSessionId = item.id;
    let preview = '';
    for (const line of head.split(/\r?\n/)) {
      if (!line.trim()) continue;
      let obj;
      try { obj = JSON.parse(line); } catch { continue; }
      if (item.provider === 'claude') {
        if (!cwd && typeof obj.cwd === 'string') cwd = obj.cwd;
        if (typeof obj.sessionId === 'string') cliSessionId = obj.sessionId;
        if (!preview && obj.type === 'user' && obj.message) {
          const content = obj.message.content;
          if (typeof content === 'string') preview = content.trim();
          else if (Array.isArray(content)) {
            const txt = content.find((c) => c && c.type === 'text' && typeof c.text === 'string');
            if (txt) preview = txt.text.trim();
          }
        }
      } else if (item.provider === 'codex') {
        if (obj.type === 'session_meta' && obj.payload) {
          if (typeof obj.payload.cwd === 'string') cwd = obj.payload.cwd;
          if (typeof obj.payload.id === 'string') cliSessionId = obj.payload.id;
        }
        if (!preview && obj.type === 'event_msg' && obj.payload?.type === 'user_message' && typeof obj.payload.message === 'string') {
          preview = obj.payload.message.trim();
        }
        if (!preview && obj.type === 'response_item' && obj.payload?.role === 'user' && Array.isArray(obj.payload.content)) {
          const txt = obj.payload.content.find((c) => c && typeof c.text === 'string' && !c.text.startsWith('<'));
          if (txt) preview = txt.text.trim();
        }
      }
      if (cwd && preview) break;
    }

    if (!cwd || isUnsafeIcloudPath(cwd, homeDir) || !fs.existsSync(cwd)) continue;
    const cleanPreview = preview.replace(/\s+/g, ' ').slice(0, 110);
    sessions.push({
      provider: item.provider,
      cliSessionId,
      cwd,
      projectName: path.basename(cwd) || cwd,
      title: cleanPreview ? cleanPreview.slice(0, 48) : `${path.basename(cwd)} (${item.provider})`,
      preview: cleanPreview || `Resume ${item.provider} session in ${path.basename(cwd)}`,
      updatedAt: new Date(item.mtimeMs).toISOString(),
    });
  }

  return sessions;
}

/** Live real health check for a local stdio or HTTP MCP server. */
async function probeMcpServer(server) {
  if (!server || !server.endpointOrCommand) {
    return { status: 'err', label: 'Invalid', detail: 'Missing endpoint or command.' };
  }
  if (server.transport === 'stdio') {
    const binName = server.endpointOrCommand.trim().split(/\s+/)[0];
    const resolved = binName ? resolveBinary(binName) : null;
    if (resolved) {
      return { status: 'ok', label: 'Ready', detail: `Binary found at ${resolved}` };
    }
    return { status: 'err', label: 'Missing binary', detail: `"${binName}" not found on PATH.` };
  }
  const url = server.endpointOrCommand.trim();
  if (!/^https?:\/\//i.test(url)) {
    return { status: 'err', label: 'Invalid URL', detail: 'HTTP MCP endpoint must start with http:// or https://' };
  }
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), 3000);
  try {
    const res = await fetch(url, { method: 'HEAD', signal: ac.signal });
    if (res.status < 500) {
      return { status: 'ok', label: `Reachable (${res.status})`, detail: `Endpoint responded with HTTP ${res.status}.` };
    }
    return { status: 'warn', label: `HTTP ${res.status}`, detail: 'Server responded with a 5xx error.' };
  } catch (err) {
    return { status: 'err', label: 'Unreachable', detail: err instanceof Error ? err.message : 'Connection failed' };
  } finally {
    clearTimeout(t);
  }
}

module.exports = {
  CLAUDE_DEFAULT_MODELS,
  CODEX_DEFAULT_MODELS,
  AGY_DEFAULT_MODELS,
  discoverProviders,
  discoverLocalMcpServers,
  discoverLocalProjects,
  discoverResumableCliSessions,
  probeMcpServer,
  parseCodexTomlMcps,
  sanitizeEndpoint,
  redactCommandArgs,
  redactCommandString,
  readGitBranchQuick,
  isUnsafeIcloudPath,
};
