// Local tool-call risk classifier & SHA-256 action fingerprint generator.
// Local-machine engineering safety classifier and action fingerprinting.
const crypto = require('node:crypto');
const path = require('node:path');

const DESTRUCTIVE_CMD_RULES = [
  { kind: 'destructive-command', pattern: /\brm\s+-[^\n]*r[^\n]*f|\brm\s+-[^\n]*f[^\n]*r|\brm\s+-rf\b/i, label: 'Recursive force delete (rm -rf)' },
  { kind: 'privilege-escalation', pattern: /\bsudo\b|\bdoas\b/i, label: 'Requests elevated privileges (sudo)' },
  { kind: 'git-history-rewrite', pattern: /\bgit\s+push\s+[^\n]*(--force|-f\b|--force-with-lease)/i, label: 'Force-pushes git branch' },
  { kind: 'git-history-rewrite', pattern: /\bgit\s+reset\s+--hard\b|\bgit\s+clean\s+-[^\n]*f/i, label: 'Discards uncommitted local changes' },
  { kind: 'remote-script-exec', pattern: /\b(curl|wget)\b[^\n]*\|\s*(sh|bash|zsh|python)/i, label: 'Pipes remote script directly into shell' },
  { kind: 'destructive-command', pattern: /\b(mkfs|dd\s+if=|diskutil\s+erase|DROP\s+TABLE|DROP\s+DATABASE)\b/i, label: 'Destructive disk or database operation' },
  { kind: 'permission-change', pattern: /\bchmod\s+(-R\s+)?777\b/i, label: 'Broadens file permissions to world-writable' },
];

const SENSITIVE_PATH_PATTERNS = [
  /(^|[\\/])\.env(\.|$)/i,
  /(^|[\\/])\.ssh([\\/]|$)/i,
  /(^|[\\/])\.aws([\\/]|$)/i,
  /(^|[\\/])id_(rsa|ed25519|ecdsa)/i,
  /\.(pem|key|p12|keystore)$/i,
  /(^|[\\/])(secrets?|credentials?)\.(json|ya?ml|toml|env)$/i,
  /^\/(etc|System|Library)\//,
];

function isPathOutsideCwd(targetPath, cwd) {
  if (!targetPath || !cwd) return false;
  const resolvedCwd = path.resolve(cwd);
  const resolvedTarget = path.isAbsolute(targetPath)
    ? path.resolve(targetPath)
    : path.resolve(resolvedCwd, targetPath);
  return resolvedTarget !== resolvedCwd && !resolvedTarget.startsWith(`${resolvedCwd}${path.sep}`);
}

function collectPathsFromInput(input) {
  if (!input || typeof input !== 'object') return [];
  const paths = [];
  for (const key of ['file_path', 'filePath', 'path', 'target', 'destination', 'grantRoot']) {
    if (typeof input[key] === 'string' && input[key].trim()) paths.push(input[key].trim());
  }
  if (Array.isArray(input.changes)) {
    for (const ch of input.changes) {
      if (ch && typeof ch.path === 'string') paths.push(ch.path);
    }
  }
  return paths;
}

function extractCommandText(toolName, input) {
  if (!input) return '';
  if (typeof input === 'string') return input;
  if (typeof input.command === 'string') return input.command;
  if (Array.isArray(input.command)) return input.command.join(' ');
  if (typeof input.cmd === 'string') return input.cmd;
  if (toolName && /bash|shell|exec|command/i.test(toolName) && typeof input.script === 'string') return input.script;
  return '';
}

/**
 * Classifies risk flags for a local agent tool invocation (shell command, file write, MCP call).
 * Returns deduplicated `{ kind, label }` flags and a canonical SHA-256 fingerprint.
 */
function classifyToolAction({ toolName, input, cwd, summary }) {
  const risks = [];
  const seen = new Set();
  const addRisk = (kind, label) => {
    const key = `${kind}:${label}`;
    if (seen.has(key)) return;
    seen.add(key);
    risks.push({ kind, label });
  };

  const cmd = extractCommandText(toolName, input);
  if (cmd) {
    for (const rule of DESTRUCTIVE_CMD_RULES) {
      if (rule.pattern.test(cmd)) {
        addRisk(rule.kind, rule.label);
      }
    }
    for (const pat of SENSITIVE_PATH_PATTERNS) {
      if (pat.test(cmd)) {
        addRisk('sensitive-file', 'References credentials, keys, or system configuration');
        break;
      }
    }
  }

  const paths = collectPathsFromInput(input);
  for (const p of paths) {
    if (isPathOutsideCwd(p, cwd)) {
      addRisk('outside-workspace', `Targets path outside workspace: ${p}`);
    }
    for (const pat of SENSITIVE_PATH_PATTERNS) {
      if (pat.test(p)) {
        addRisk('sensitive-file', `Touches sensitive path: ${path.basename(p)}`);
        break;
      }
    }
  }

  const payload = JSON.stringify({
    toolName: toolName || 'tool',
    cwd: cwd || '',
    summary: summary || '',
    input: input ?? null,
  });
  const actionSha256 = crypto.createHash('sha256').update(payload).digest('hex');

  return { risks, actionSha256, command: cmd || undefined, paths };
}

module.exports = {
  classifyToolAction,
  extractCommandText,
  isPathOutsideCwd,
};
