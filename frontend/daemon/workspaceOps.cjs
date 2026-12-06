// Real local git status, unified diff parser, worktree isolation, and workspace file listing.
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { resolveUserPath } = require('./pathResolver.cjs');

const IGNORE_DIRS = new Set(['.git', 'node_modules', 'dist', 'build', '.next', 'target', '.venv', '__pycache__', 'release']);

function runGit(args, cwd, timeout = 5000) {
  return execFileSync('git', args, {
    cwd,
    env: { ...process.env, PATH: resolveUserPath(), GIT_TERMINAL_PROMPT: '0' },
    timeout,
    encoding: 'utf8',
    maxBuffer: 4 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function parseUnifiedDiff(diffText) {
  const files = [];
  let current = null;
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
      files.push(current);
      continue;
    }
    if (!current) continue;
    if (rawLine.startsWith('@@ ')) {
      const hm = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(rawLine);
      oldLn = hm ? Number(hm[1]) : 1;
      newLn = hm ? Number(hm[2]) : 1;
      current.lines.push({ type: 'ctx', ln: 0, text: rawLine });
      continue;
    }
    if (
      rawLine.startsWith('index ') ||
      rawLine.startsWith('--- ') ||
      rawLine.startsWith('+++ ') ||
      rawLine.startsWith('new file mode') ||
      rawLine.startsWith('deleted file mode') ||
      rawLine.startsWith('Binary files')
    ) {
      if (rawLine.startsWith('Binary files')) {
        current.lines.push({ type: 'ctx', ln: 0, text: rawLine });
      }
      continue;
    }
    if (current.lines.length >= 240) continue;
    if (rawLine.startsWith('+')) {
      current.additions += 1;
      current.lines.push({ type: 'add', ln: newLn++, text: rawLine.slice(1) });
    } else if (rawLine.startsWith('-')) {
      current.deletions += 1;
      current.lines.push({ type: 'del', ln: oldLn++, text: rawLine.slice(1) });
    } else if (rawLine.startsWith(' ')) {
      current.lines.push({ type: 'ctx', ln: newLn++, text: rawLine.slice(1) });
      oldLn += 1;
    }
  }
  return files;
}

/** Reads real git branch, dirty count, staged/unstaged diffs, and untracked file previews in `cwd`. */
function getGitDiff(cwd) {
  if (!cwd || !fs.existsSync(cwd)) {
    return { isGitRepo: false, branch: null, dirtyCount: 0, files: [] };
  }
  try {
    const statusOut = runGit(['status', '--porcelain=v1', '-b'], cwd);
    const statusLines = statusOut.split(/\r?\n/).filter(Boolean);
    const branchLine = statusLines[0] || '';
    const branchMatch = /^##\s+([^\.\s]+)/.exec(branchLine);
    const branch = branchMatch ? branchMatch[1] : 'HEAD';
    const untracked = [];
    let dirtyCount = 0;

    for (const line of statusLines.slice(1)) {
      dirtyCount += 1;
      if (line.startsWith('?? ')) {
        untracked.push(line.slice(3).trim());
      }
    }

    let diffText = '';
    try {
      diffText = runGit(['diff', 'HEAD', '--no-color'], cwd);
    } catch {
      // Repo may have no commits yet; fall back to unstaged + cached
      try {
        diffText = runGit(['diff', '--no-color'], cwd) + '\n' + runGit(['diff', '--cached', '--no-color'], cwd);
      } catch {
        diffText = '';
      }
    }

    const files = parseUnifiedDiff(diffText);

    // Include bounded previews for up to 8 untracked text files
    for (const rel of untracked.slice(0, 8)) {
      const full = path.join(cwd, rel);
      try {
        const st = fs.statSync(full);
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
  } catch {
    return { isGitRepo: false, branch: null, dirtyCount: 0, files: [] };
  }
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
  fs.mkdirSync(worktreeRoot, { recursive: true });
  const worktreeDir = path.join(worktreeRoot, `${repoSlug}-${Date.now().toString(36)}-${suffix}`);

  runGit(['worktree', 'add', '-b', safeBranch, worktreeDir], topLevel, 15000);
  return {
    worktreePath: worktreeDir,
    branch: safeBranch,
    repoRoot: topLevel,
  };
}

/** Removes a Pong-managed git worktree cleanly (ignoring already-removed directories). */
function removeGitWorktree(repoRoot, worktreePath) {
  if (!worktreePath) return;
  try {
    runGit(['worktree', 'remove', '--force', worktreePath], repoRoot || path.dirname(worktreePath), 10000);
  } catch {
    try {
      fs.rmSync(worktreePath, { recursive: true, force: true });
    } catch {}
  }
}

/** Lists bounded workspace files for real attachment pickers (skipping build/vendor folders). */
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
      if (e.name.startsWith('.') && e.name !== '.env.example' && e.name !== '.mcp.json') continue;
      if (IGNORE_DIRS.has(e.name)) continue;
      const rel = relBase ? `${relBase}/${e.name}` : e.name;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        walk(full, rel, depth + 1);
      } else if (e.isFile()) {
        if (!q || rel.toLowerCase().includes(q)) {
          try {
            const st = fs.statSync(full);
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
  parseUnifiedDiff,
  createGitWorktree,
  removeGitWorktree,
  listWorkspaceFiles,
};
