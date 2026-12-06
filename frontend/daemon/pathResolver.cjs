// Login-shell PATH resolver and local user identity detection for Finder-launched .app bundles.
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const EXTRA_BIN_DIRS = [
  '.local/bin',
  '.npm-global/bin',
  '.bun/bin',
  '.cargo/bin',
  '.volta/bin',
  '.asdf/shims',
  '.mise/shims',
  '.gemini/antigravity-cli/bin',
];

let cachedPath = null;

function dedupePathEntries(entries) {
  const seen = new Set();
  const out = [];
  for (const raw of entries) {
    const clean = (raw || '').trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

function collectFallbackDirs(homeDir) {
  const dirs = [];
  for (const rel of EXTRA_BIN_DIRS) {
    const full = path.join(homeDir, rel);
    if (fs.existsSync(full)) dirs.push(full);
  }
  // Probe nvm Node versions if installed
  const nvmDir = path.join(homeDir, '.nvm', 'versions', 'node');
  try {
    if (fs.existsSync(nvmDir)) {
      const versions = fs.readdirSync(nvmDir).sort().reverse();
      for (const v of versions.slice(0, 3)) {
        const bin = path.join(nvmDir, v, 'bin');
        if (fs.existsSync(bin)) dirs.push(bin);
      }
    }
  } catch {
    // Ignore unreadable nvm dir
  }
  for (const sys of ['/opt/homebrew/bin', '/opt/homebrew/sbin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin']) {
    if (fs.existsSync(sys)) dirs.push(sys);
  }
  return dirs;
}

/** Resolves the user's real shell PATH once, falling back cleanly if the shell hangs or fails. */
function resolveUserPath(forceRefresh = false) {
  if (cachedPath && !forceRefresh) return cachedPath;
  const home = os.homedir();
  const shell = process.env.SHELL || '/bin/zsh';
  let loginPath = '';
  if (process.platform === 'darwin' || process.platform === 'linux') {
    try {
      const out = execFileSync(shell, ['-lic', 'printf "__PONG_PATH__%s__PONG_END__" "$PATH"'], {
        timeout: 2200,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      const match = /__PONG_PATH__([\s\S]*?)__PONG_END__/.exec(out);
      if (match && match[1]) loginPath = match[1].trim();
    } catch {
      // Fallback below
    }
  }
  const parts = dedupePathEntries([
    ...loginPath.split(path.delimiter),
    ...(process.env.PATH || '').split(path.delimiter),
    ...collectFallbackDirs(home),
  ]);
  cachedPath = parts.join(path.delimiter);
  return cachedPath;
}

/** Finds an executable binary by name (or validates an explicit override path strictly). */
function resolveBinary(nameOrPath, customPath) {
  if (customPath && typeof customPath === 'string' && customPath.trim()) {
    const explicit = path.resolve(customPath.trim().replace(/^~(?=\/|$)/, os.homedir()));
    try {
      fs.accessSync(explicit, fs.constants.X_OK);
      if (fs.statSync(explicit).isFile()) return explicit;
    } catch {
      return null;
    }
    return null;
  }
  const candidates = [];
  if (nameOrPath.includes(path.sep)) {
    candidates.push(nameOrPath.replace(/^~(?=\/|$)/, os.homedir()));
  } else {
    for (const dir of resolveUserPath().split(path.delimiter)) {
      if (dir) candidates.push(path.join(dir, nameOrPath));
    }
  }
  for (const candidate of candidates) {
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      const st = fs.statSync(candidate);
      if (st.isFile()) return candidate;
    } catch {
      // Next candidate
    }
  }
  return null;
}

/** Reads the local user's display name and email from global git config or OS account. */
function detectLocalUserProfile() {
  const env = { ...process.env, PATH: resolveUserPath() };
  let userName = '';
  let userEmail = '';
  try {
    userName = execFileSync('git', ['config', '--global', '--get', 'user.name'], {
      env,
      timeout: 1200,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    // Fallback below
  }
  try {
    userEmail = execFileSync('git', ['config', '--global', '--get', 'user.email'], {
      env,
      timeout: 1200,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    // Optional
  }
  if (!userName) {
    try {
      userName = os.userInfo().username || 'User';
    } catch {
      userName = 'User';
    }
  }
  return { userName, userEmail };
}

module.exports = {
  resolveUserPath,
  resolveBinary,
  detectLocalUserProfile,
};
