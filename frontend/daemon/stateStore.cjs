// Atomic disk state persistence (~/.pong/state.json) and real SHA-256 hash-chained audit trail.
// Respects PONG_DATA_DIR so unit tests and isolated smoke runs never touch real user data.
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { detectLocalUserProfile } = require('./pathResolver.cjs');

const GENESIS_HASH = '0'.repeat(64);

function sha256Hex(text) {
  return crypto.createHash('sha256').update(text).digest('hex');
}

function makeProjectId(dirPath) {
  const resolved = path.resolve(String(dirPath || ''));
  let canonical = resolved;
  try {
    canonical = fs.realpathSync(resolved);
  } catch {
    // Keep lexical resolved path if directory is absent
  }
  return `proj-${sha256Hex(canonical).slice(0, 16)}`;
}

function canonicalAuditPayload(prevHash, entry) {
  return JSON.stringify({
    id: entry.id || null,
    prevHash,
    seq: entry.seq,
    timestamp: entry.timestamp,
    sessionId: entry.sessionId,
    provider: entry.provider,
    tool: entry.tool,
    decision: entry.decision,
    summary: entry.summary,
    cwd: entry.cwd,
    actionSha256: entry.actionSha256 || null,
    note: entry.note || null,
  });
}

function verifyAuditTrail(trail) {
  let prevHash = GENESIS_HASH;
  for (let i = 0; i < trail.length; i += 1) {
    const entry = trail[i];
    if (entry.seq !== i + 1) {
      return { valid: false, checkedCount: i, brokenAtSeq: entry.seq, reason: 'sequence gap' };
    }
    if (entry.prevHash !== prevHash) {
      return { valid: false, checkedCount: i, brokenAtSeq: entry.seq, reason: 'previous hash mismatch' };
    }
    const expected = sha256Hex(canonicalAuditPayload(prevHash, entry));
    if (entry.entryHash !== expected) {
      return { valid: false, checkedCount: i, brokenAtSeq: entry.seq, reason: 'entry hash mismatch' };
    }
    prevHash = entry.entryHash;
  }
  return { valid: true, checkedCount: trail.length };
}

function createInitialState(defaultProvider = 'claude', defaultModel = 'claude-opus-5-5') {
  const user = detectLocalUserProfile();
  return {
    version: 2,
    profile: {
      userName: user.userName,
      userEmail: user.userEmail,
      onboardingCompleted: false,
      defaultProvider,
      defaultModel,
      defaultPermissionMode: 'acceptEdits',
      providerPaths: {},
    },
    projects: [],
    sessions: [],
    approvals: [],
    auditTrail: [],
    customMcpServers: [],
    disabledMcpIds: [],
  };
}

function isPidAlive(pid) {
  if (!pid || typeof pid !== 'number' || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

class PongStateStore {
  constructor(dataDir) {
    this.dataDir = dataDir || process.env.PONG_DATA_DIR || path.join(os.homedir(), '.pong');
    this.stateFile = path.join(this.dataDir, 'state.json');
    this.lockFile = path.join(this.dataDir, 'daemon.lock');
    this.corruptBackupPath = null;
    this.lockOwned = false;
    this.state = this.load();
  }

  acquireLock(port = 0) {
    fs.mkdirSync(this.dataDir, { recursive: true, mode: 0o700 });
    try {
      if (fs.existsSync(this.lockFile)) {
        const existing = JSON.parse(fs.readFileSync(this.lockFile, 'utf8'));
        if (existing && existing.pid !== process.pid && isPidAlive(existing.pid)) {
          return { acquired: false, owner: existing };
        }
      }
    } catch {
      // Stale or corrupt lockfile; reclaim
    }
    const payload = JSON.stringify({ pid: process.pid, port, startedAt: new Date().toISOString() });
    const tmp = `${this.lockFile}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, payload, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, this.lockFile);
    this.lockOwned = true;
    return { acquired: true };
  }

  updateLockPort(port) {
    if (!this.lockOwned) return;
    try {
      const payload = JSON.stringify({ pid: process.pid, port, startedAt: new Date().toISOString() });
      const tmp = `${this.lockFile}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, payload, { encoding: 'utf8', mode: 0o600 });
      fs.renameSync(tmp, this.lockFile);
    } catch {
      // Non-fatal
    }
  }

  releaseLock() {
    if (!this.lockOwned) return;
    this.lockOwned = false;
    try {
      const current = JSON.parse(fs.readFileSync(this.lockFile, 'utf8'));
      if (current?.pid === process.pid) {
        fs.unlinkSync(this.lockFile);
      }
    } catch {
      // Already removed
    }
  }

  backupCorruptState() {
    try {
      if (!fs.existsSync(this.stateFile)) return;
      const backup = `${this.stateFile}.corrupt-${Date.now()}`;
      fs.renameSync(this.stateFile, backup);
      this.corruptBackupPath = backup;
    } catch {
      // Best-effort backup
    }
  }

  normalizeLoadedState(raw) {
    const base = createInitialState();
    const state = {
      ...base,
      ...raw,
      profile: { ...base.profile, ...(raw.profile || {}) },
      projects: Array.isArray(raw.projects) ? raw.projects : [],
      sessions: Array.isArray(raw.sessions) ? raw.sessions : [],
      approvals: Array.isArray(raw.approvals) ? raw.approvals : [],
      auditTrail: Array.isArray(raw.auditTrail) ? raw.auditTrail : [],
      customMcpServers: Array.isArray(raw.customMcpServers) ? raw.customMcpServers : [],
      disabledMcpIds: Array.isArray(raw.disabledMcpIds) ? raw.disabledMcpIds : [],
    };

    // Repair project IDs using full canonical path hashes so sibling repos never collide
    const seenProj = new Set();
    const repairedProjects = [];
    for (const p of state.projects) {
      if (!p || typeof p.path !== 'string') continue;
      const id = makeProjectId(p.path);
      if (seenProj.has(id)) continue;
      seenProj.add(id);
      repairedProjects.push({ ...p, id });
    }
    state.projects = repairedProjects;

    // Normalize crashed/stale runtime markers on daemon restart
    const nowIso = new Date().toISOString();
    state.sessions = state.sessions.map((s) => {
      const targetPath = s.repoRoot || s.cwd || '';
      const projectId = targetPath ? makeProjectId(targetPath) : s.projectId;
      const status = s.status === 'running' || s.status === 'needs-approval' ? 'idle' : s.status;
      const messages = Array.isArray(s.messages)
        ? s.messages.map((m) => (m && m.streaming ? { ...m, streaming: false } : m))
        : [];
      const toolEvents = Array.isArray(s.toolEvents)
        ? s.toolEvents.map((t) => (t && t.status === 'running' ? { ...t, status: 'error' } : t))
        : [];
      return { ...s, projectId, status, messages, toolEvents };
    });

    state.approvals = state.approvals.map((a) =>
      a && a.status === 'pending'
        ? { ...a, status: 'denied', resolvedAt: nowIso, responseNote: 'Expired on daemon restart.' }
        : a,
    );

    return state;
  }

  load() {
    if (!fs.existsSync(this.stateFile)) {
      return createInitialState();
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(this.stateFile, 'utf8'));
      if (parsed && typeof parsed === 'object' && parsed.version === 2) {
        return this.normalizeLoadedState(parsed);
      }
      this.backupCorruptState();
    } catch {
      this.backupCorruptState();
    }
    return createInitialState();
  }

  save() {
    fs.mkdirSync(this.dataDir, { recursive: true, mode: 0o700 });
    const tmp = `${this.stateFile}.${process.pid}.${Date.now()}.tmp`;
    const payload = JSON.stringify(this.state, null, 2);
    const fd = fs.openSync(tmp, 'w', 0o600);
    try {
      fs.writeFileSync(fd, payload, 'utf8');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, this.stateFile);
  }

  appendAudit({ sessionId, provider, tool, decision, summary, cwd, actionSha256, note }) {
    const prev = this.state.auditTrail[this.state.auditTrail.length - 1];
    const prevHash = prev ? prev.entryHash : GENESIS_HASH;
    const seq = this.state.auditTrail.length + 1;
    const timestamp = new Date().toISOString();
    const base = {
      id: `audit-${seq}-${Date.now().toString(36)}`,
      seq,
      timestamp,
      sessionId,
      provider,
      tool,
      decision,
      summary,
      cwd,
      ...(actionSha256 ? { actionSha256 } : {}),
      ...(note ? { note } : {}),
      prevHash,
    };
    const entryHash = sha256Hex(canonicalAuditPayload(prevHash, base));
    const full = { ...base, entryHash };
    this.state.auditTrail.push(full);
    this.save();
    return full;
  }

  verifyAudit() {
    return verifyAuditTrail(this.state.auditTrail);
  }
}

module.exports = {
  PongStateStore,
  verifyAuditTrail,
  createInitialState,
  makeProjectId,
  GENESIS_HASH,
};
