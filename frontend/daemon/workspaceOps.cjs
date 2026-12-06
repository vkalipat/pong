// Real local git status, unified diff parser, worktree isolation, and workspace file listing.
const { execFile, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { resolveUserPath } = require('./pathResolver.cjs');

const IGNORE_DIRS = new Set(['.git', 'node_modules', 'dist', 'build', '.next', 'target', '.venv', '__pycache__', 'release']);

function gitEnv() {
  return { ...process.env, PATH: resolveUserPath(), GIT_TERMINAL_PROMPT: '0' };
}

function runGit(args, cwd, timeout = 5000) {
  return execFileSync('git', args, {
    cwd,
    env: gitEnv(),
    timeout,
    encoding: 'utf8',
    maxBuffer: 4 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function runGitAsync(args, cwd, timeout = 5000) {
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      args,
      {
        cwd,
        env: gitEnv(),
        timeout,
        encoding: 'utf8',
        maxBuffer: 4 * 1024 * 1024,
      },
      (err, stdout) => {
        if (err) reject(err);
        else resolve(stdout);
      },
    );
  });
}

function parseUnifiedDiff(diffText) {
  const files = [];
  let current = null;
  let inHunk = false;
  let oldLn = 0;
  let newLn = 0;

  for (const rawLine of diffText.split(/\r?\n/)) {
    if (rawLine.startsWith('diff --git ')) {
      const m = /^diff --git a\/(.+?) b\/(.+)$/.exec(rawLine);
      current = {
        path: m ? m[2] : rawLine.slice(11),
        additions: 0,
        deletions: 0,
        lines: [],
      };
      inHunk = false;
      files.push(current);
      continue;
    }
    if (!current) continue;
    if (rawLine.startsWith('@@ ')) {
      const hm = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(rawLine);
      oldLn = hm ? Number(hm[1]) : 1;
      newLn = hm ? Number(hm[2]) : 1;
      inHunk = true;
      if (current.lines.length < 240) {
        current.lines.push({ type: 'ctx', ln: 0, text: rawLine });
      }
      continue;
    }
    if (!inHunk) {
      if (rawLine.startsWith('Binary files') && current.lines.length < 240) {
        current.lines.push({ type: 'ctx', ln: 0, text: rawLine });
      }
      continue;
    }
    if (rawLine.startsWith('+')) {
      current.additions += 1;
      if (current.lines.length < 240) {
        current.lines.push({ type: 'add', ln: newLn, text: rawLine.slice(1) });
      }
      newLn += 1;
    } else if (rawLine.startsWith('-')) {
      current.deletions += 1;
      if (current.lines.length < 240) {
        current.lines.push({ type: 'del', ln: oldLn, text: rawLine.slice(1) });
      }
      oldLn += 1;
    } else if (rawLine.startsWith(' ')) {
      if (current.lines.length < 240) {
        current.lines.push({ type: 'ctx', ln: newLn, text: rawLine.slice(1) });
      }
      newLn += 1;
      oldLn += 1;
    }
  }
  return files;
}

function parseBranchHeader(header) {
  const rest = header.replace(/^##\s+/, '').trim();
  if (!rest) return 'HEAD';
  const noCommits = /^No commits yet on\s+(.+)$/i.exec(rest);
  if (noCommits) return noCommits[1].trim();
  const trackIdx = rest.indexOf('...');
  const rawBranch = trackIdx !== -1 ? rest.slice(0, trackIdx) : rest.split(/\s+/)[0];
  return rawBranch || 'HEAD';
}

function isContainedRealPath(targetPath, rootReal) {
  try {
    const lstat = fs.lstatSync(targetPath);
    if (lstat.isSymbolicLink()) return false;
    const real = fs.realpathSync(targetPath);
    return real === rootReal || real.startsWith(`${rootReal}${path.sep}`);
  } catch {
    return false;
  }
}

function buildGitDiffResult(cwd, topLevel, statusOut, diffText) {
  const entries = statusOut.split('\0').filter((s) => s.length > 0);
  const branch = entries[0]?.startsWith('## ') ? parseBranchHeader(entries[0]) : 'HEAD';
  const untracked = [];
  let dirtyCount = 0;

  let i = entries[0]?.startsWith('## ') ? 1 : 0;
  while (i < entries.length) {
    const entry = entries[i];
    dirtyCount += 1;
    const xy = entry.slice(0, 2);
    const filePath = entry.slice(3);
    if (xy === '??' && filePath) {
      untracked.push(filePath);
    }
    // Renames/copies in -z format emit an extra NUL-separated source path entry
    if (xy[0] === 'R' || xy[0] === 'C' || xy[1] === 'R' || xy[1] === 'C') {
      i += 2;
    } else {
      i += 1;
    }
  }

  const files = parseUnifiedDiff(diffText);
  const repoRoot = topLevel || cwd;
  let rootReal = path.resolve(repoRoot);
  try { rootReal = fs.realpathSync(rootReal); } catch {}

  // Include bounded previews for up to 8 untracked regular non-symlink text files strictly inside repoRoot
  for (const rel of untracked.slice(0, 8)) {
    const full = path.resolve(repoRoot, rel);
    try {
      if (!isContainedRealPath(full, rootReal)) continue;
      const st = fs.lstatSync(full);
      if (!st.isFile() || st.size > 64 * 1024) continue;
      const content = fs.readFileSync(full, 'utf8');
      if (content.includes('\0')) continue;
      const rawLines = content.split(/\r?\n/).slice(0, 80);
      files.push({
        path: `${rel} (untracked)`,
        additions: rawLines.length,
        deletions: 0,
        lines: rawLines.map((text, idx) => ({ type: 'add', ln: idx + 1, text })),
      });
    } catch {
      // Ignore unreadable/binary file
    }
  }

  return { isGitRepo: true, branch, dirtyCount, files };
}

/** Reads real git branch, dirty count, staged/unstaged diffs, and untracked file previews in `cwd`. */
function getGitDiff(cwd) {
  if (!cwd || !fs.existsSync(cwd)) {
    return { isGitRepo: false, branch: null, dirtyCount: 0, files: [] };
  }
  try {
    const topLevel = runGit(['rev-parse', '--show-toplevel'], cwd).trim();
    const statusOut = runGit(['status', '--porcelain=v1', '-b', '-z', '--untracked-files=all'], cwd);
    let diffText = '';
    try {
      diffText = runGit(['diff', 'HEAD', '--no-color'], cwd);
    } catch {
      try {
        diffText = runGit(['diff', '--no-color'], cwd) + '\n' + runGit(['diff', '--cached', '--no-color'], cwd);
      } catch {
        diffText = '';
      }
    }
    return buildGitDiffResult(cwd, topLevel, statusOut, diffText);
  } catch {
    return { isGitRepo: false, branch: null, dirtyCount: 0, files: [] };
  }
}

async function getGitDiffAsync(cwd) {
  if (!cwd || !fs.existsSync(cwd)) {
    return { isGitRepo: false, branch: null, dirtyCount: 0, files: [] };
  }
  try {
    const [topLevelRaw, statusOut] = await Promise.all([
      runGitAsync(['rev-parse', '--show-toplevel'], cwd),
      runGitAsync(['status', '--porcelain=v1', '-b', '-z', '--untracked-files=all'], cwd),
    ]);
    const topLevel = topLevelRaw.trim();
    let diffText = '';
    try {
      diffText = await runGitAsync(['diff', 'HEAD', '--no-color'], cwd);
    } catch {
      try {
        const [u, c] = await Promise.all([
          runGitAsync(['diff', '--no-color'], cwd),
          runGitAsync(['diff', '--cached', '--no-color'], cwd),
        ]);
        diffText = `${u}\n${c}`;
      } catch {
        diffText = '';
      }
    }
    return buildGitDiffResult(cwd, topLevel, statusOut, diffText);
  } catch {
    return { isGitRepo: false, branch: null, dirtyCount: 0, files: [] };
  }
}

function isWorktreeDirty(worktreePath) {
  if (!worktreePath || !fs.existsSync(worktreePath)) return false;
  try {
    const out = runGit(['status', '--porcelain=v1', '--untracked-files=all'], worktreePath, 4000);
    return out.trim().length > 0;
  } catch {
    return false;
  }
}

function isInsideManagedWorktrees(worktreePath, dataDir) {
  if (!worktreePath) return false;
  const root = path.resolve(dataDir || process.env.PONG_DATA_DIR || path.join(os.homedir(), '.pong'), 'worktrees');
  let rootReal = root;
  try { rootReal = fs.realpathSync(root); } catch {}
  const target = path.resolve(worktreePath);
  let targetReal = target;
  try { targetReal = fs.realpathSync(target); } catch {}
  return targetReal !== rootReal && targetReal.startsWith(`${rootReal}${path.sep}`);
}

/** Creates an isolated git worktree + new branch under `<dataDir>/worktrees/` so parallel agents never collide. */
function createGitWorktree(repoPath, rawBranchName, dataDir = path.join(os.homedir(), '.pong')) {
  const topLevel = runGit(['rev-parse', '--show-toplevel'], repoPath).trim();
  const repoSlug = path.basename(topLevel).replace(/[^a-zA-Z0-9._-]+/g, '-').slice(0, 32) || 'repo';
  const suffix = Math.random().toString(36).slice(2, 6);
  const safeBranch = (rawBranchName || `pong/${repoSlug}-${suffix}`)
    .trim()
    .replace(/[^a-zA-Z0-9/_.-]+/g, '-')
    .replace(/^-+|-+$/g, '') || `pong/${suffix}`;
  const worktreeRoot = path.join(dataDir, 'worktrees');
  fs.mkdirSync(worktreeRoot, { recursive: true, mode: 0o700 });
  const worktreeDir = path.join(worktreeRoot, `${repoSlug}-${Date.now().toString(36)}-${suffix}`);

  runGit(['worktree', 'add', '-b', safeBranch, worktreeDir], topLevel, 15000);
  return {
    worktreePath: worktreeDir,
    branch: safeBranch,
    repoRoot: topLevel,
  };
}

async function createGitWorktreeAsync(repoPath, rawBranchName, dataDir = path.join(os.homedir(), '.pong')) {
  const topLevel = (await runGitAsync(['rev-parse', '--show-toplevel'], repoPath)).trim();
  const repoSlug = path.basename(topLevel).replace(/[^a-zA-Z0-9._-]+/g, '-').slice(0, 32) || 'repo';
  const suffix = Math.random().toString(36).slice(2, 6);
  const safeBranch = (rawBranchName || `pong/${repoSlug}-${suffix}`)
    .trim()
    .replace(/[^a-zA-Z0-9/_.-]+/g, '-')
    .replace(/^-+|-+$/g, '') || `pong/${suffix}`;
  const worktreeRoot = path.join(dataDir, 'worktrees');
  fs.mkdirSync(worktreeRoot, { recursive: true, mode: 0o700 });
  const worktreeDir = path.join(worktreeRoot, `${repoSlug}-${Date.now().toString(36)}-${suffix}`);

  await runGitAsync(['worktree', 'add', '-b', safeBranch, worktreeDir], topLevel, 15000);
  return {
    worktreePath: worktreeDir,
    branch: safeBranch,
    repoRoot: topLevel,
  };
}

/**
 * Removes a Pong-managed git worktree safely:
 * - Refuses any path outside `<dataDir>/worktrees/`.
 * - Refuses dirty worktrees unless `force: true` is explicitly passed.
 */
function removeGitWorktree(repoRoot, worktreePath, { dataDir, force = false } = {}) {
  if (!worktreePath) return { removed: false };
  if (!isInsideManagedWorktrees(worktreePath, dataDir)) {
    const err = new Error('Refusing to remove worktree outside Pong-managed worktrees directory.');
    err.code = 'UNSAFE_WORKTREE_PATH';
    throw err;
  }
  if (!fs.existsSync(worktreePath)) {
    if (repoRoot) {
      try { runGit(['worktree', 'prune'], repoRoot, 5000); } catch {}
    }
    return { removed: true };
  }
  if (!force && isWorktreeDirty(worktreePath)) {
    const err = new Error('Worktree has uncommitted changes. Pass force=true to discard them.');
    err.code = 'DIRTY_WORKTREE';
    throw err;
  }
  try {
    const args = force ? ['worktree', 'remove', '--force', worktreePath] : ['worktree', 'remove', worktreePath];
    runGit(args, repoRoot || path.dirname(worktreePath), 10000);
    return { removed: true };
  } catch (gitErr) {
    if (!force) throw gitErr;
    if (!isInsideManagedWorktrees(worktreePath, dataDir)) throw gitErr;
    fs.rmSync(worktreePath, { recursive: true, force: true });
    if (repoRoot) {
      try { runGit(['worktree', 'prune'], repoRoot, 5000); } catch {}
    }
    return { removed: true };
  }
}

/** Lists bounded workspace files for real attachment pickers (skipping build/vendor folders & symlinks). */
function listWorkspaceFiles(cwd, query = '', limit = 30) {
  if (!cwd || !fs.existsSync(cwd)) return [];
  const q = (query || '').trim().toLowerCase();
  const out = [];

  const walk = (dir, relBase, depth) => {
    if (out.length >= limit || depth > 4) return;
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (out.length >= limit) break;
      if (e.isSymbolicLink()) continue;
      if (e.name.startsWith('.') && e.name !== '.env.example' && e.name !== '.mcp.json') continue;
      if (IGNORE_DIRS.has(e.name)) continue;
      const rel = relBase ? `${relBase}/${e.name}` : e.name;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        walk(full, rel, depth + 1);
      } else if (e.isFile()) {
        if (!q || rel.toLowerCase().includes(q)) {
          try {
            const st = fs.lstatSync(full);
            if (!st.isFile()) continue;
            out.push({ path: rel, absPath: full, size: st.size });
          } catch {}
        }
      }
    }
  };
  walk(cwd, '', 0);
  return out;
}

module.exports = {
  getGitDiff,
  getGitDiffAsync,
  parseUnifiedDiff,
  isWorktreeDirty,
  isInsideManagedWorktrees,
  createGitWorktree,
  createGitWorktreeAsync,
  removeGitWorktree,
  listWorkspaceFiles,
};
