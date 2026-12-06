// Atomic disk state persistence (~/.pong/state.json) and real SHA-256 hash-chained audit trail.
// Respects PONG_DATA_DIR so unit tests and isolated smoke runs never touch real user data.
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { detectLocalUserProfile } = require('./pathResolver.cjs');

const GENESIS_HASH = '0'.repeat(64);

function canonicalAuditPayload(prevHash, entry) {
  return JSON.stringify({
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
  });
}

function sha256Hex(text) {
  return crypto.createHash('sha256').update(text).digest('hex');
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

class PongStateStore {
  constructor(dataDir) {
    this.dataDir = dataDir || process.env.PONG_DATA_DIR || path.join(os.homedir(), '.pong');
    this.stateFile = path.join(this.dataDir, 'state.json');
    this.state = this.load();
  }

  load() {
    try {
      if (fs.existsSync(this.stateFile)) {
        const parsed = JSON.parse(fs.readFileSync(this.stateFile, 'utf8'));
        if (parsed && typeof parsed === 'object' && parsed.version === 2) {
          const base = createInitialState();
          return {
            ...base,
            ...parsed,
            profile: { ...base.profile, ...(parsed.profile || {}) },
            projects: Array.isArray(parsed.projects) ? parsed.projects : [],
            sessions: Array.isArray(parsed.sessions) ? parsed.sessions : [],
            approvals: Array.isArray(parsed.approvals) ? parsed.approvals : [],
            auditTrail: Array.isArray(parsed.auditTrail) ? parsed.auditTrail : [],
            customMcpServers: Array.isArray(parsed.customMcpServers) ? parsed.customMcpServers : [],
            disabledMcpIds: Array.isArray(parsed.disabledMcpIds) ? parsed.disabledMcpIds : [],
          };
        }
      }
    } catch {
      // Corrupt or unreadable state starts clean
    }
    return createInitialState();
  }

  save() {
    fs.mkdirSync(this.dataDir, { recursive: true });
    const tmp = `${this.stateFile}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2), 'utf8');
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
    if (this.state.auditTrail.length > 500) {
      // Keep full chain verifiable from seq 1 by capping memory only if absurdly large; below 500 keep intact
    }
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
  GENESIS_HASH,
};
